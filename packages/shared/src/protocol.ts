import type { MessageApp, MessageCard } from "./apps";
import type { Poll, PollDraft } from "./poll";

// The realtime protocol shared by the gateway and every client.
// Keep this the single source of truth so the services cannot drift apart.

export interface ReactionCount {
  emoji: string;
  count: number;
  userIds: string[];
}

export interface Attachment {
  id: string;
  filename: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  url: string; // signed path on the API
  hidden: boolean; // the sender wants it covered until someone chooses to see it
}

export interface ReplyPreview {
  id: string;
  authorId: string;
  authorName: string;
  content: string; // shortened
  deleted: boolean;
}

export interface MessageSticker { id: string; name: string; url: string | null; } // no url once it was removed

export interface ThreadSummary { id: string; name: string; count: number; }

export interface ChatMessage {
  id: string;
  channelId: string;
  authorId: string; // a person, or the app when "app" is set
  authorName: string;
  app?: MessageApp | null;
  card?: MessageCard | null;
  content: string;
  createdAt: string; // ISO 8601
  editedAt?: string | null;
  reactions?: ReactionCount[];
  pinned?: boolean;
  system?: boolean;
  replyTo?: ReplyPreview | null;
  attachments?: Attachment[];
  sticker?: MessageSticker | null;
  poll?: Poll | null;
  thread?: ThreadSummary | null;
  pingsAll?: boolean; // an @everyone or @here that really notified people
}

export type PresenceStatus = "online" | "idle" | "dnd" | "invisible";
export const PRESENCE_STATUSES: PresenceStatus[] = ["online", "idle", "dnd", "invisible"];

export const MAX_NEST_NAME = 30;
export const MAX_INVITE_MESSAGE = 300;
export const MAX_DISPLAY_NAME = 50;
export const MAX_ROLE_NAME = 40;
export const MAX_RULES = 10_000;
export const MAX_BLOCKED_WORD = 60;
export const MAX_CHANNEL_NAME = 60;
export const MAX_CATEGORY_NAME = 40;
export const MAX_CATEGORIES = 50;

// Channel names are lower case words joined by hyphens. Empty when nothing usable is left.
export const cleanChannelName = (v: unknown): string => String(v ?? "").trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, MAX_CHANNEL_NAME);
export const MAX_ATTACHMENTS = 10;
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

// Messages sent from a client up to the gateway.
export type ClientMessage =
  | { type: "auth"; token: string }
  | { type: "channel.join"; channelId: string }
  | { type: "channel.ack"; channelId: string; messageId: string }
  | { type: "message.send"; channelId: string; content: string; nonce?: string; replyToId?: string; replyPing?: boolean; attachmentIds?: string[]; hiddenIds?: string[]; stickerId?: string; poll?: PollDraft }
  | { type: "poll.vote"; channelId: string; messageId: string; options: number[] } // all of your choices, [] to take them back
  | { type: "poll.end"; channelId: string; messageId: string }
  | { type: "message.edit"; channelId: string; messageId: string; content: string }
  | { type: "message.react"; channelId: string; messageId: string; emoji: string }
  | { type: "message.pin"; channelId: string; messageId: string; pinned: boolean }
  | { type: "message.delete"; channelId: string; messageId: string }
  | { type: "typing"; channelId: string }
  | { type: "presence.set"; status: PresenceStatus; customStatus: string | null }
  | { type: "presence.idle"; idle: boolean }
  | { type: "presence.focus"; focused: boolean } // whether Sparrow is in front of them on this device
  | { type: "presence.ping" };

// Messages sent from the gateway down to clients.
export type ServerMessage =
  | { type: "auth.ok"; userId: string; displayName: string; status: PresenceStatus; customStatus: string | null }
  | { type: "auth.error"; reason: string }
  | { type: "history"; channelId: string; messages: ChatMessage[]; hasMore: boolean; lastReadAt: string | null }
  | { type: "message.new"; message: ChatMessage; nonce?: string; notify?: boolean } // notify: they asked to be told about it
  | { type: "message.edited"; channelId: string; messageId: string; content: string; editedAt: string }
  | { type: "message.reactions"; channelId: string; messageId: string; reactions: ReactionCount[] }
  | { type: "message.poll"; channelId: string; messageId: string; poll: Poll }
  | { type: "message.pinned"; channelId: string; messageId: string; pinned: boolean }
  | { type: "message.deleted"; channelId: string; messageId: string }
  | { type: "message.thread"; channelId: string; messageId: string; thread: ThreadSummary }
  | { type: "channel.activity"; nestId: string; channelId: string; mention: boolean; notify?: boolean; system?: boolean; authorId: string; authorName: string; preview: string; messageId: string; at: string }
  | { type: "channel.acked"; channelId: string }
  | { type: "channels.changed" }
  | { type: "nests.changed" } // joined, left, removed, renamed or closed
  | { type: "roster.changed" }
  | { type: "emojis.changed" }
  | { type: "events.changed" }
  | { type: "event.soon"; nestId: string; eventId: string; title: string; startsAt: string }
  | { type: "report.new"; nestId: string; nestName: string } // only to people who can deal with it
  | { type: "request.new"; nestId: string; nestName: string } // someone wants to join, only to people who can let them in
  | { type: "request.approved"; nestId: string; nestName: string } // to the person who asked
  | { type: "me.changed" }
  | { type: "typing"; channelId: string; userId: string; displayName: string }
  | { type: "presence.update"; online: PresenceEntry[] }
  | { type: "error"; reason: string; nonce?: string };

// Events the API publishes (Postgres NOTIFY) so the gateway can react at once.
export type BusEvent =
  | { type: "channels"; nestId: string }
  | { type: "nest"; nestId: string }
  | { type: "message.removed"; channelId: string; messageId: string }
  | { type: "message.posted"; channelId: string; messageId: string } // by an app
  | { type: "roster" }
  | { type: "settings" }
  | { type: "user"; userId: string; leftNestId?: string } // and a nest they are no longer in
  | { type: "sessions"; userId: string } // some of their sign-ins were ended
  | { type: "roles"; nestId: string }
  | { type: "emojis"; nestId: string }
  | { type: "events"; nestId: string }
  | { type: "event.soon"; eventId: string }
  | { type: "report"; reportId: string }
  | { type: "request"; nestId: string; userId: string; approved: boolean } // asked to join, or was let in
  | { type: "thread"; channelId: string; messageId: string };
export const BUS_CHANNEL = "sparrow_events";

export interface PresenceEntry {
  userId: string;
  displayName: string;
  status: Exclude<PresenceStatus, "invisible">;
  customStatus: string | null;
}

export interface User {
  id: string;
  email: string;
  username: string | null;
  displayName: string;
  emailVerified?: boolean;
  appRole?: string; // "member" | "warden" | "keeper"
}

export const GATEWAY_PROTOCOL_VERSION = 3;
