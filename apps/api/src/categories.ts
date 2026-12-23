// Channel categories. Each nest keeps an ordered list of names, so a category
// can exist before it has channels. A channel only stores the name it is under.
import type { FastifyInstance } from "fastify";
import { and, asc, eq, isNotNull } from "drizzle-orm";
import { db, channels, publish, workspaces } from "@sparrow/db";
import { hasPerm, MAX_CATEGORIES, MAX_CATEGORY_NAME, type Viewer } from "@sparrow/shared";
import { accessOf, audit, body, cleanText, query, requirePermission } from "./access.js";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const isSystem = (name: string) => same(name, "System"); // holds the built-in channels

function parse(stored: string): string[] {
  try { const v: unknown = JSON.parse(stored); return Array.isArray(v) ? v.filter((n): n is string => typeof n === "string") : []; } catch { return []; }
}

// Names in use but missing from the list come last, A to Z. Nests made before the list existed start out that way.
function ordered(stored: string[], used: (string | null)[]): string[] {
  const extra = [...new Set(used.filter((n): n is string => !!n && !isSystem(n) && !stored.includes(n)))];
  return [...stored, ...extra.sort((a, b) => a.localeCompare(b))];
}

// Never names a category this person can only know about from channels hidden from them.
export async function categoriesFor(who: Viewer, workspaceId: string, all: { id: string; category: string | null }[], visible: { id: string }[]): Promise<string[]> {
  const [w] = await db.select({ categories: workspaces.categories }).from(workspaces).where(eq(workspaces.id, workspaceId));
  const seen = new Set(visible.map((c) => c.id));
  const manager = hasPerm(who.perms, "manage_channels");
  return ordered(parse(w?.categories ?? "[]"), all.map((c) => c.category)).filter((name) => {
    const inside = all.filter((c) => c.category === name);
    return inside.some((c) => seen.has(c.id)) || (manager && !inside.length);
  });
}

// Change the list while holding the nest's row, so two people editing at once cannot undo each other.
async function edit<T>(workspaceId: string, work: (names: string[], tx: Tx) => Promise<{ names?: string[]; result: T }>): Promise<T> {
  return db.transaction(async (tx) => {
    const [w] = await tx.select({ categories: workspaces.categories }).from(workspaces).where(eq(workspaces.id, workspaceId)).for("update");
    const used = await tx.select({ category: channels.category }).from(channels).where(and(eq(channels.workspaceId, workspaceId), isNotNull(channels.category))).orderBy(asc(channels.category));
    const { names, result } = await work(ordered(parse(w?.categories ?? "[]"), used.map((c) => c.category)), tx);
    if (names) await tx.update(workspaces).set({ categories: JSON.stringify(names) }).where(eq(workspaces.id, workspaceId));
    return result;
  });
}

type Outcome = { code: number; error: string } | { name: string };
const missing: Outcome = { code: 404, error: "no such category" };

// The category to file a channel under, added to the list if it is new. "System" is reserved, so it means none.
export async function useCategory(workspaceId: string, value: unknown): Promise<{ category: string | null } | { error: string }> {
  const wanted = cleanText(value, MAX_CATEGORY_NAME);
  if (!wanted || isSystem(wanted)) return { category: null };
  return edit<{ category: string } | { error: string }>(workspaceId, async (names) => {
    const known = names.find((n) => same(n, wanted));
    if (known) return { names, result: { category: known } };
    if (names.length >= MAX_CATEGORIES) return { result: { error: `a nest can have up to ${MAX_CATEGORIES} categories` } };
    return { names: [...names, wanted], result: { category: wanted } };
  });
}

export function registerCategories(app: FastifyInstance): void {
  const manage = { preHandler: requirePermission("manage_channels") };

  app.post("/categories", manage, async (req, reply) => {
    const name = cleanText(body(req).name, MAX_CATEGORY_NAME);
    if (!name) return reply.code(400).send({ error: "category name required" });
    const { workspaceId } = accessOf(req);
    const out = await edit<Outcome>(workspaceId, async (names) => {
      if (isSystem(name) || names.some((n) => same(n, name))) return { result: { code: 409, error: "that category already exists" } };
      if (names.length >= MAX_CATEGORIES) return { result: { code: 400, error: `a nest can have up to ${MAX_CATEGORIES} categories` } };
      return { names: [...names, name], result: { name } };
    });
    if ("error" in out) return reply.code(out.code).send({ error: out.error });
    await audit(req, "category.create", name);
    await publish({ type: "channels", nestId: workspaceId });
    return out;
  });

  // { name, to } renames. { name, before } moves it in front of another one, or to the end when before is null.
  app.patch("/categories", manage, async (req, reply) => {
    const b = body(req);
    const { workspaceId } = accessOf(req);
    const to = "to" in b ? cleanText(b.to, MAX_CATEGORY_NAME) : undefined;
    if (to === null) return reply.code(400).send({ error: "category name required" });
    const out = await edit<Outcome>(workspaceId, async (names, tx) => {
      const from = names.find((n) => n === b.name);
      if (!from) return { result: missing };
      let next = names;
      if ("before" in b) {
        next = names.filter((n) => n !== from);
        const at = b.before === null ? next.length : next.indexOf(String(b.before));
        if (at < 0) return { result: missing };
        next.splice(at, 0, from);
      }
      if (to && to !== from) {
        if (isSystem(to) || names.some((n) => n !== from && same(n, to))) return { result: { code: 409, error: "that category already exists" } };
        next = next.map((n) => (n === from ? to : n));
        await tx.update(channels).set({ category: to }).where(and(eq(channels.workspaceId, workspaceId), eq(channels.category, from)));
      }
      return { names: next, result: { name: to ?? from } };
    });
    if ("error" in out) return reply.code(out.code).send({ error: out.error });
    await audit(req, "category.update", out.name, to && to !== b.name ? `was ${String(b.name)}` : "order");
    await publish({ type: "channels", nestId: workspaceId });
    return out;
  });

  // Only the heading goes. Its channels stay, outside any category.
  app.delete("/categories", manage, async (req, reply) => {
    const { workspaceId } = accessOf(req);
    const out = await edit<Outcome>(workspaceId, async (names, tx) => {
      const name = names.find((n) => n === query(req).name);
      if (!name) return { result: missing };
      await tx.update(channels).set({ category: null }).where(and(eq(channels.workspaceId, workspaceId), eq(channels.category, name)));
      return { names: names.filter((n) => n !== name), result: { name } };
    });
    if ("error" in out) return reply.code(out.code).send({ error: out.error });
    await audit(req, "category.delete", out.name);
    await publish({ type: "channels", nestId: workspaceId });
    return { ok: true };
  });
}
