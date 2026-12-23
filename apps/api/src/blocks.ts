// People someone has blocked. It belongs to the account, so it holds on every
// device. The blocked person is never told.
import type { FastifyInstance } from "fastify";
import { and, asc, count, eq } from "drizzle-orm";
import { blocks, db, users } from "@sparrow/db";
import { UUID, requireAuth, userId } from "./access.js";

const MAX_BLOCKS = 500;

export function registerBlocks(app: FastifyInstance): void {
  const signedIn = { preHandler: requireAuth };

  app.get("/me/blocks", signedIn, async (req) => ({
    people: await db.select({ id: users.id, displayName: users.displayName, username: users.username }).from(blocks)
      .innerJoin(users, eq(blocks.blockedId, users.id)).where(eq(blocks.userId, userId(req))).orderBy(asc(blocks.createdAt))
  }));

  app.put<{ Params: { id: string } }>("/me/blocks/:id", signedIn, async (req, reply) => {
    const me = userId(req), id = req.params.id;
    if (id === me) return reply.code(400).send({ error: "you cannot block yourself" });
    const [person] = UUID.test(id) ? await db.select({ id: users.id }).from(users).where(eq(users.id, id)) : [];
    if (!person) return reply.code(404).send({ error: "that person is not on Sparrow any more" });
    const [have] = await db.select({ n: count() }).from(blocks).where(eq(blocks.userId, me));
    if (have!.n >= MAX_BLOCKS) return reply.code(409).send({ error: `you can block up to ${MAX_BLOCKS} people` });
    await db.insert(blocks).values({ userId: me, blockedId: person.id }).onConflictDoNothing();
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>("/me/blocks/:id", signedIn, async (req) => {
    if (UUID.test(req.params.id)) await db.delete(blocks).where(and(eq(blocks.userId, userId(req)), eq(blocks.blockedId, req.params.id)));
    return { ok: true };
  });
}
