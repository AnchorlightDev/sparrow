// Apps post into a nest without being a person. For now each one is an incoming
// webhook: a secret link for one channel that anything able to call a web address can use.
export const MAX_APPS = 10; // in one nest
export const MAX_APP_NAME = 40;
export const MAX_CARD_TITLE = 200;
export const HOOK_POSTS_A_MINUTE = 30;

// The app that wrote a message. Shown with an "App" label, so nobody takes it for a person.
export interface MessageApp { id: string; name: string; pictureUrl: string | null; mentions: boolean; } // mentions: may notify people
// A heading an app can put above its message.
export interface MessageCard { title: string; link: string | null; colour: string | null; }
export interface NestApp {
  id: string; name: string; pictureUrl: string | null;
  channel: { id: string; name: string } | null; // null when it was deleted, or the reader cannot see it
  addedBy: string | null; createdAt: string; lastUsedAt: string | null;
  mentions: boolean; // may notify people with @name and @everyone
  switchedOff: boolean; // by the Aviary
}
export interface AppPost { content: string; card: MessageCard | null; }

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const short = (v: string, max: number) => (v.length > max ? `${v.slice(0, max - 3).trimEnd()}...` : v);

// Only links a browser opens as a web page, so a message can never run anything.
export function webLink(v: unknown): string | null {
  const given = text(v);
  if (!given || given.length > 1000) return null;
  try { const url = new URL(given); return url.protocol === "https:" || url.protocol === "http:" ? url.href : null; } catch { return null; }
}

// What something posted, or the reason it cannot be used. "content" and "text" are what
// some other chat apps call the message, so tools made for them often work as they are.
export function readAppPost(body: unknown): AppPost | string {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "send JSON with a message in it";
  const b = body as Record<string, unknown>, content = text(b.message) || text(b.content) || text(b.text), title = text(b.title);
  if (!content && !title) return "send a message or a title";
  if (title.length > MAX_CARD_TITLE) return `a title can be up to ${MAX_CARD_TITLE} characters`;
  const link = webLink(b.link);
  if (b.link && !link) return "the link needs to start with https:// or http://";
  const colour = text(b.colour) || text(b.color);
  if (colour && !/^#[0-9a-f]{6}$/i.test(colour)) return "the colour needs to look like #B5CF72";
  if (!title && (link || colour)) return "a link or colour needs a title to go with";
  return { content, card: title ? { title, link, colour: colour || null } : null };
}

// ---------- GitHub ----------
type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" ? v as Json : {});
const GREEN = "#2DA44E", RED = "#CF222E", PURPLE = "#8250DF", GREY = "#6E7781";

// What GitHub's own webhooks send, as a message. Null for the many events nobody needs to read about.
export function readGithub(event: string, payload: unknown): AppPost | null {
  const p = obj(payload), repo = text(obj(p.repository).full_name), who = text(obj(p.sender).login) || "Someone", action = text(p.action);
  const post = (title: string, link: unknown, colour: string, content = ""): AppPost => ({ content: short(content, 1000), card: { title: short(repo ? `${repo}: ${title}` : title, MAX_CARD_TITLE), link: webLink(link), colour } });
  if (event === "ping") return post("GitHub is connected", obj(p.repository).html_url, GREEN, "New releases, changes, issues and pull requests will show here.");
  if (event === "push") {
    const commits = Array.isArray(p.commits) ? p.commits.map(obj) : [], branch = text(p.ref).replace(/^refs\/heads\//, "");
    if (!commits.length || !text(p.ref).startsWith("refs/heads/")) return null;
    const lines = commits.slice(0, 5).map((c) => `- ${short(text(c.message).split("\n")[0]!, 100)} (${text(obj(c.author).name) || who})`);
    if (commits.length > 5) lines.push(`and ${commits.length - 5} more`);
    return post(`${commits.length} ${commits.length === 1 ? "change" : "changes"} pushed to ${branch}`, p.compare, GREY, lines.join("\n"));
  }
  if (event === "release" && action === "published") {
    const r = obj(p.release);
    return post(`${text(r.name) || text(r.tag_name)} released`, r.html_url, GREEN, text(r.body));
  }
  if (event === "pull_request" || event === "issues") {
    const it = obj(event === "issues" ? p.issue : p.pull_request), kind = event === "issues" ? "Issue" : "Pull request";
    if (!["opened", "closed", "reopened"].includes(action)) return null;
    const done = action === "closed" && it.merged === true ? "merged" : action;
    return post(`${kind} ${done} by ${who}: ${text(it.title)}`, it.html_url, done === "merged" ? PURPLE : done === "closed" ? RED : GREEN, action === "opened" ? text(it.body) : "");
  }
  if (event === "workflow_run" && action === "completed") {
    const run = obj(p.workflow_run);
    if (!["failure", "timed_out"].includes(text(run.conclusion))) return null; // a run that worked is not news
    return post(`${text(run.name) || "A workflow"} failed on ${text(run.head_branch)}`, run.html_url, RED);
  }
  return null;
}
