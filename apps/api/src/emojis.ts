// Emojis and stickers that members upload. Anyone in the nest can use them.
import type { FastifyInstance } from "fastify";
import { and, asc, eq, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { db, accessTo, attachments, blockedWords, nestEmojis, publish, users, workspaces } from "@sparrow/db";
import { EMOJI_MAX_BYTES, FREE_EMOJIS, NEST_EMOJIS, PREMIUM_EMOJIS, containsBlockedWord, hasPerm, isAviaryStaff, isEmojiName, stickerLabel, type EmojiKind, type NestEmoji } from "@sparrow/shared";
import { fileUrl } from "@sparrow/shared/token";
import { UUID, accessOf, audit, auditAviary, body, enterNest, isPremium, params, requireAviary, requireMember, requireVerified, userId } from "./access.js";
import { env } from "./env.js";
import { removeFiles } from "./community.js";

type Row = typeof nestEmojis.$inferSelect;
const label = (e: Pick<Row, "kind" | "name">) => (e.kind === "emoji" ? `:${e.name}:` : stickerLabel(e.name));

async function list(me: string, where: SQL | undefined) {
  const rows = await db.select({ id: nestEmojis.id, kind: nestEmojis.kind, name: nestEmojis.name, fileId: nestEmojis.fileId, by: nestEmojis.createdBy, addedBy: users.displayName, nestName: workspaces.name })
    .from(nestEmojis).innerJoin(workspaces, eq(nestEmojis.workspaceId, workspaces.id)).leftJoin(users, eq(nestEmojis.createdBy, users.id)).where(where).orderBy(asc(nestEmojis.name));
  return rows.map(({ fileId, by, ...e }) => ({ ...e, kind: e.kind as EmojiKind, url: fileUrl(fileId, env.TOKEN_SECRET), mine: by === me }));
}
export async function listEmojis(nestId: string, me: string): Promise<NestEmoji[]> {
  return (await list(me, eq(nestEmojis.workspaceId, nestId))).map(({ nestName: _, ...e }) => e);
}

// How many of each kind one person can have. If their Premium ends, what they
// added stays and only adding stops.
const limitFor = (u: typeof users.$inferSelect | undefined) => (u && (isPremium(u) || isAviaryStaff(u.appRole)) ? PREMIUM_EMOJIS : FREE_EMOJIS);

async function remove(row: Row): Promise<void> {
  await db.delete(nestEmojis).where(eq(nestEmojis.id, row.id));
  await removeFiles([row.fileId]);
  await publish({ type: "emojis", nestId: row.workspaceId });
}
async function find(id: string | undefined): Promise<Row | null> {
  const [row] = id && UUID.test(id) ? await db.select().from(nestEmojis).where(eq(nestEmojis.id, id)) : [];
  return row ?? null;
}

export function registerEmojis(app: FastifyInstance): void {
  app.get("/emojis", { preHandler: [requireVerified, requireMember] }, async (req) => {
    const nestId = accessOf(req).workspaceId, me = userId(req);
    const [items, elsewhere, [u]] = await Promise.all([
      listEmojis(nestId, me),
      // Theirs in other nests count too, even ones they have left, so they can always see and remove them.
      list(me, and(eq(nestEmojis.createdBy, me), ne(nestEmojis.workspaceId, nestId))),
      db.select().from(users).where(eq(users.id, me))
    ]);
    return { items, elsewhere, limit: limitFor(u) };
  });

  app.post("/emojis", { preHandler: [requireVerified, requireMember] }, async (req, reply) => {
    const nestId = accessOf(req).workspaceId, me = userId(req);
    const b = body(req), kind = b.kind, name = String(b.name ?? "").trim().toLowerCase(), fileId = String(b.attachmentId ?? "");
    if (kind !== "emoji" && kind !== "sticker") return reply.code(400).send({ error: "choose an emoji or a sticker" });
    if (!isEmojiName(name)) return reply.code(400).send({ error: "names are 2 to 32 letters, numbers or underscores, with at least one letter" });
    const words = await db.select({ word: blockedWords.word }).from(blockedWords).where(or(isNull(blockedWords.workspaceId), eq(blockedWords.workspaceId, nestId)));
    if (containsBlockedWord(name.replace(/_/g, " "), words.map((w) => w.word))) return reply.code(400).send({ error: "that name contains a word that is not allowed here" });
    const problem = await db.transaction(async (tx): Promise<{ code: number; error: string } | null> => {
      // Held while counting, so adding several at once cannot go over the limit.
      const [u] = await tx.select().from(users).where(eq(users.id, me)).for("update");
      if ([u?.mutedUntil, accessOf(req).mutedUntil].some((t) => !!t && t.getTime() > Date.now())) return { code: 403, error: "you are currently muted" };
      const count = async (where: SQL) => Number((await tx.select({ n: sql<number>`count(*)::int` }).from(nestEmojis).where(and(where, eq(nestEmojis.kind, kind))))[0]?.n ?? 0);
      const limit = limitFor(u);
      if (await count(eq(nestEmojis.createdBy, me)) >= limit) return { code: 403, error: limit < PREMIUM_EMOJIS ? `you have used your ${limit} free ${kind}s. Adding more needs Premium` : `you can add up to ${limit} ${kind}s` };
      if (await count(eq(nestEmojis.workspaceId, nestId)) >= NEST_EMOJIS) return { code: 403, error: `this nest already has ${NEST_EMOJIS} ${kind}s, which is the most it can hold` };
      const mine = and(eq(attachments.id, fileId), eq(attachments.uploaderId, me), eq(attachments.kind, "file"), isNull(attachments.messageId));
      const [file] = UUID.test(fileId) ? await tx.select().from(attachments).where(mine) : [];
      if (!file || !file.mime.startsWith("image/")) return { code: 400, error: "choose a PNG, JPEG, GIF or WebP image" };
      if (file.size > EMOJI_MAX_BYTES[kind]) return { code: 400, error: `${kind}s can be up to ${EMOJI_MAX_BYTES[kind] / 1024} KB` };
      const added = await tx.insert(nestEmojis).values({ workspaceId: nestId, kind, name, fileId, createdBy: me }).onConflictDoNothing().returning({ id: nestEmojis.id });
      if (!added.length) return { code: 409, error: `there is already ${kind === "emoji" ? "an emoji" : "a sticker"} with that name` };
      await tx.update(attachments).set({ kind }).where(mine);
      return null;
    });
    if (problem) return reply.code(problem.code).send({ error: problem.error });
    await publish({ type: "emojis", nestId });
    return { ok: true };
  });

  // Your own wherever it is, or anyone's in a nest where you may manage them.
  app.delete("/emojis/:id", { preHandler: requireVerified }, async (req, reply) => {
    const row = await find(params(req).id);
    const access = row && await accessTo(userId(req), row.workspaceId);
    const own = row?.createdBy === userId(req);
    if (!row || (!own && !access?.active)) return reply.code(404).send({ error: "that is no longer there" });
    if (!own && !hasPerm(access!.perms, "manage_emojis")) return reply.code(403).send({ error: "you do not have permission to do that" });
    await remove(row);
    if (!own) { await enterNest(req, row.workspaceId); await audit(req, "emoji.remove", label(row)); }
    return { ok: true };
  });

  app.delete("/aviary/emojis/:id", { preHandler: requireAviary("warden") }, async (req, reply) => {
    const row = await find(params(req).id);
    if (!row) return reply.code(404).send({ error: "that is no longer there" });
    await remove(row);
    await auditAviary(req, "emoji.remove", row.workspaceId, label(row));
    return { ok: true };
  });
}
