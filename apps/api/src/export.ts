// "Download my data": what Sparrow keeps about one person, as one file. Messages
// they deleted are in it, because the text is still in the database. It never holds
// passwords, codes or keys, what other people wrote, or who reported them.
import type { FastifyInstance } from "fastify";
import { and, asc, eq, gt } from "drizzle-orm";
import {
  db, attachments, blocks, calendarLinks, joinRequests, channelNotify, channels, eventReplies, events, knownDevices, memberships, messageReactions, messages,
  pollVotes, polls, reports, sessions, users, warnings, workspaces
} from "@sparrow/db";
import { stickerLabel } from "@sparrow/shared";
import { fileUrl } from "@sparrow/shared/token";
import { requireAuth, userId } from "./access.js";
import { env } from "./env.js";
import { limiter } from "./limits.js";

const downloads = limiter(5, 60 * 60 * 1000);

export async function exportFor(me: string, base: string) {
  const link = (id: string) => base + fileUrl(id, env.TOKEN_SECRET);
  const [user] = await db.select().from(users).where(eq(users.id, me));
  const nests = await db.select({ nest: workspaces.name, role: memberships.role, joinedAt: memberships.joinedAt, rulesAcceptedAt: memberships.rulesAcceptedAt, mutedUntil: memberships.mutedUntil, banned: memberships.banned, notifications: memberships.notify })
    .from(memberships).innerJoin(workspaces, eq(memberships.workspaceId, workspaces.id)).where(eq(memberships.userId, me)).orderBy(asc(memberships.joinedAt));
  const sent = await db.select({ id: messages.id, nest: workspaces.name, channel: channels.name, sentAt: messages.createdAt, editedAt: messages.editedAt, deletedAt: messages.deletedAt, text: messages.content, sticker: messages.stickerName })
    .from(messages).innerJoin(channels, eq(messages.channelId, channels.id)).innerJoin(workspaces, eq(channels.workspaceId, workspaces.id))
    .where(and(eq(messages.authorId, me), eq(messages.system, false))).orderBy(asc(messages.createdAt));
  const files = await db.select({ id: attachments.id, messageId: attachments.messageId, kind: attachments.kind, name: attachments.filename, type: attachments.mime, bytes: attachments.size, uploadedAt: attachments.createdAt, gone: messages.deletedAt })
    .from(attachments).leftJoin(messages, eq(attachments.messageId, messages.id)).where(eq(attachments.uploaderId, me)).orderBy(asc(attachments.createdAt));
  const reactions = await db.select({ emoji: messageReactions.emoji, nest: workspaces.name, channel: channels.name, at: messageReactions.createdAt })
    .from(messageReactions).innerJoin(messages, eq(messageReactions.messageId, messages.id)).innerJoin(channels, eq(messages.channelId, channels.id)).innerJoin(workspaces, eq(channels.workspaceId, workspaces.id))
    .where(eq(messageReactions.userId, me)).orderBy(asc(messageReactions.createdAt));
  const votes = await db.select({ option: pollVotes.option, options: polls.options, at: pollVotes.createdAt })
    .from(pollVotes).innerJoin(polls, eq(pollVotes.messageId, polls.messageId)).where(eq(pollVotes.userId, me)).orderBy(asc(pollVotes.createdAt));
  const replies = await db.select({ event: events.title, startsAt: events.startsAt, answer: eventReplies.answer, at: eventReplies.createdAt })
    .from(eventReplies).innerJoin(events, eq(eventReplies.eventId, events.id)).where(eq(eventReplies.userId, me)).orderBy(asc(eventReplies.createdAt));
  const made = await db.select({ reason: reports.reason, status: reports.status, at: reports.createdAt }).from(reports).where(eq(reports.reporterId, me)).orderBy(asc(reports.createdAt));
  const warned = await db.select({ reason: warnings.reason, nest: workspaces.name, at: warnings.createdAt, acknowledgedAt: warnings.acknowledgedAt })
    .from(warnings).leftJoin(workspaces, eq(warnings.workspaceId, workspaces.id)).where(eq(warnings.userId, me)).orderBy(asc(warnings.createdAt));
  const signIns = await db.select({ device: sessions.device, signedInAt: sessions.createdAt, lastUsedAt: sessions.lastSeenAt }).from(sessions).where(and(eq(sessions.userId, me), gt(sessions.expiresAt, new Date()))).orderBy(asc(sessions.createdAt));
  const devices = await db.select({ lastUsedAt: knownDevices.lastUsedAt }).from(knownDevices).where(eq(knownDevices.userId, me));
  const quiet = await db.select({ channel: channels.name, level: channelNotify.level }).from(channelNotify).innerJoin(channels, eq(channelNotify.channelId, channels.id)).where(eq(channelNotify.userId, me));

  const blocked = await db.select({ name: users.displayName, username: users.username, at: blocks.createdAt }).from(blocks).innerJoin(users, eq(blocks.blockedId, users.id)).where(eq(blocks.userId, me)).orderBy(asc(blocks.createdAt));
  const asked = await db.select({ nest: workspaces.name, note: joinRequests.note, at: joinRequests.createdAt, declinedAt: joinRequests.declinedAt }).from(joinRequests).innerJoin(workspaces, eq(joinRequests.workspaceId, workspaces.id)).where(eq(joinRequests.userId, me)).orderBy(asc(joinRequests.createdAt));
  const followed = await db.select({ nest: workspaces.name, madeAt: calendarLinks.createdAt, lastUsedAt: calendarLinks.lastUsedAt }).from(calendarLinks).innerJoin(workspaces, eq(calendarLinks.workspaceId, workspaces.id)).where(eq(calendarLinks.userId, me)).orderBy(asc(calendarLinks.createdAt));
  const u = user!, mine = files.filter((f) => !f.gone), byMessage = new Map<string, string[]>();
  for (const f of mine) if (f.messageId) byMessage.set(f.messageId, [...(byMessage.get(f.messageId) ?? []), f.name]);
  return {
    about: "What Sparrow keeps about you. Links to files work for at least a day, so save the ones you want. Deleted messages are hidden from everyone but still kept, so they are here with the time they were deleted. Reports other people made about you, and the staff log, are not included.",
    madeAt: new Date(),
    account: {
      email: u.email, emailConfirmed: u.emailVerified, username: u.username, displayName: u.displayName, aboutYou: u.bio, timeZone: u.timezone || null,
      status: u.status, customStatus: u.customStatus, joinedAt: u.createdAt, usernameChangedAt: u.usernameChangedAt,
      twoFactor: !u.mfaEnabled ? "off" : u.mfaSecret ? "app" : "email", role: u.appRole, mutedUntil: u.mutedUntil,
      songbird: { givenUntil: u.premiumUntil, paidUntil: u.paidUntil, payment: u.paidStatus, stripeCustomer: u.stripeCustomerId }
    },
    nests, channelNotifications: quiet,
    messages: sent.map(({ id, sticker, ...s }) => ({ ...s, text: s.text || stickerLabel(sticker), files: byMessage.get(id) ?? [] })),
    files: mine.map(({ id, messageId: _m, gone: _g, ...f }) => ({ ...f, link: link(id) })),
    reactions, pollVotes: votes.map((v) => ({ choice: v.options[v.option] ?? null, at: v.at })), eventReplies: replies,
    reportsYouMade: made, requestsToJoin: asked, peopleYouBlocked: blocked, warnings: warned, calendarLinks: followed, signIns, rememberedDevices: devices
  };
}

export function registerExport(app: FastifyInstance): void {
  app.get("/me/export", { preHandler: requireAuth }, async (req, reply) => {
    if (!downloads.allow(userId(req))) return reply.code(429).send({ error: "you have downloaded this a few times already. Try again in an hour" });
    return exportFor(userId(req), env.API_URL);
  });
}
