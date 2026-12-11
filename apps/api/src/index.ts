import Fastify from "fastify";
import type { FastifyReply, FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import { eq, and } from "drizzle-orm";
import { db, users, workspaces, channels } from "@sparrow/db";
import { signToken, verifyToken, type TokenPayload } from "@sparrow/shared/token";
import type { User } from "@sparrow/shared";
import { env } from "./env.js";
import { hashPassword, verifyPassword } from "./auth.js";

const app = Fastify({ logger: true });
await app.register(cors, { origin: true });

const WEEK = 7 * 24 * 60 * 60 * 1000;

function issue(user: { id: string; displayName: string }): string {
  return signToken({ userId: user.id, displayName: user.displayName, exp: Date.now() + WEEK }, env.TOKEN_SECRET);
}

function publicUser(u: { id: string; email: string; displayName: string }): User {
  return { id: u.id, email: u.email, displayName: u.displayName };
}

async function requireAuth(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const header = req.headers.authorization;
  const token = header?.startsWith("Bearer ") ? header.slice(7) : null;
  const payload = token ? verifyToken(token, env.TOKEN_SECRET) : null;
  if (!payload) {
    await reply.code(401).send({ error: "unauthorized" });
    return;
  }
  (req as FastifyRequest & { user: TokenPayload }).user = payload;
}

app.get("/health", async () => ({ ok: true, service: "api" }));

app.post("/auth/register", async (req, reply) => {
  const { email, displayName, password } = (req.body ?? {}) as Record<string, string>;
  if (!email || !displayName || !password) return reply.code(400).send({ error: "email, displayName and password are required" });
  const existing = await db.select().from(users).where(eq(users.email, email));
  if (existing.length) return reply.code(409).send({ error: "that email is already registered" });
  const [user] = await db.insert(users).values({ email, displayName, passwordHash: hashPassword(password) }).returning();
  return { token: issue(user!), user: publicUser(user!) };
});

app.post("/auth/login", async (req, reply) => {
  const { email, password } = (req.body ?? {}) as Record<string, string>;
  if (!email || !password) return reply.code(400).send({ error: "email and password are required" });
  const [user] = await db.select().from(users).where(eq(users.email, email));
  if (!user || !verifyPassword(password, user.passwordHash)) return reply.code(401).send({ error: "invalid email or password" });
  return { token: issue(user), user: publicUser(user) };
});

app.get("/me", { preHandler: requireAuth }, async (req) => {
  const { user } = req as FastifyRequest & { user: TokenPayload };
  return { userId: user.userId, displayName: user.displayName };
});

app.get("/channels", { preHandler: requireAuth }, async () => {
  const rows = await db.select({ id: channels.id, name: channels.name, kind: channels.kind }).from(channels);
  return { channels: rows };
});

app.post("/channels", { preHandler: requireAuth }, async (req, reply) => {
  const { name } = (req.body ?? {}) as Record<string, string>;
  const clean = (name ?? "").trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!clean) return reply.code(400).send({ error: "channel name required" });
  const [ws] = await db.select().from(workspaces).where(eq(workspaces.slug, "main"));
  if (!ws) return reply.code(500).send({ error: "no workspace" });
  const existing = await db.select().from(channels).where(and(eq(channels.workspaceId, ws.id), eq(channels.name, clean)));
  if (existing.length) return reply.code(409).send({ error: "that channel already exists" });
  const [chan] = await db.insert(channels).values({ workspaceId: ws.id, name: clean }).returning();
  return { channel: { id: chan!.id, name: chan!.name, kind: chan!.kind } };
});

// Ensure a default workspace and #general channel exist so the client has
// somewhere to post. Idempotent.
async function bootstrap() {
  await db.insert(workspaces).values({ name: "Sparrow", slug: "main" }).onConflictDoNothing();
  const [ws] = await db.select().from(workspaces).where(eq(workspaces.slug, "main"));
  if (!ws) throw new Error("failed to create default workspace");
  const existing = await db.select().from(channels).where(and(eq(channels.workspaceId, ws.id), eq(channels.name, "general")));
  if (!existing.length) {
    await db.insert(channels).values({ workspaceId: ws.id, name: "general" });
  }
}

try {
  await bootstrap();
  await app.listen({ port: env.API_PORT, host: "0.0.0.0" });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
