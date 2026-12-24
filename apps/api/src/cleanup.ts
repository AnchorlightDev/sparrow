// Deleting a message hides it at once. It is kept for a while, so staff can still
// deal with a report about it, and then removed for good.
import { and, eq, inArray, isNull, lt, notExists } from "drizzle-orm";
import { db, messages, reports } from "@sparrow/db";

// The Privacy Policy says this number too.
export const KEEP_DELETED_DAYS = 30;

export async function clearDeletedMessages(): Promise<number> {
  const old = lt(messages.deletedAt, new Date(Date.now() - KEEP_DELETED_DAYS * 24 * 60 * 60 * 1000));
  return db.transaction(async (tx) => {
    // Reports made before they kept their own copy of the words.
    const bare = await tx.select({ id: reports.id, content: messages.content }).from(reports).innerJoin(messages, eq(reports.messageId, messages.id)).where(and(old, isNull(reports.snapshot)));
    for (const r of bare) await tx.update(reports).set({ snapshot: r.content }).where(eq(reports.id, r.id));
    const waiting = tx.select({ id: reports.id }).from(reports).where(and(eq(reports.messageId, messages.id), eq(reports.status, "open")));
    // A batch at a time, so a long backlog never holds everyone else up.
    const batch = tx.select({ id: messages.id }).from(messages).where(and(old, notExists(waiting))).limit(5000);
    return (await tx.delete(messages).where(inArray(messages.id, batch)).returning({ id: messages.id })).length;
  });
}
