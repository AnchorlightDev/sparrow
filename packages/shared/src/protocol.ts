// The realtime protocol shared by the gateway and every client.
// Keep this the single source of truth so the services cannot drift apart.

export interface ReactionCount {
  emoji: string;
  count: number;
  userIds: string[];
}

export interface ChatMessage {
  id: string;
  channelId: string;
  authorId: string;
  authorName: string;
  content: string;
  createdAt: string; // ISO 8601
  editedAt?: string | null;
  reactions?: ReactionCount[];
  pinned?: boolean;
  system?: boolean;
}

// Messages sent from a client up to the gateway.
export type ClientMessage =
  | { type: "auth"; token: string }
  | { type: "channel.join"; channelId: string }
  | { type: "message.send"; channelId: string; content: string }
  | { type: "message.edit"; channelId: string; messageId: string; content: string }
  | { type: "message.react"; channelId: string; messageId: string; emoji: string }
  | { type: "message.pin"; channelId: string; messageId: string; pinned: boolean }
  | { type: "message.delete"; channelId: string; messageId: string }
  | { type: "typing"; channelId: string }
  | { type: "presence.ping" };

// Messages sent from the gateway down to clients.
export type ServerMessage =
  | { type: "auth.ok"; userId: string; displayName: string }
  | { type: "auth.error"; reason: string }
  | { type: "history"; channelId: string; messages: ChatMessage[] }
  | { type: "message.new"; message: ChatMessage }
  | { type: "message.edited"; channelId: string; messageId: string; content: string; editedAt: string }
  | { type: "message.reactions"; channelId: string; messageId: string; reactions: ReactionCount[] }
  | { type: "message.pinned"; channelId: string; messageId: string; pinned: boolean }
  | { type: "message.deleted"; channelId: string; messageId: string }
  | { type: "channel.activity"; channelId: string }
  | { type: "typing"; channelId: string; userId: string; displayName: string }
  | { type: "presence.update"; online: PresenceEntry[] }
  | { type: "error"; reason: string };

export interface PresenceEntry {
  userId: string;
  displayName: string;
}

export interface User {
  id: string;
  email: string;
  username: string | null;
  displayName: string;
  emailVerified?: boolean;
  role?: string;
}

export const GATEWAY_PROTOCOL_VERSION = 1;
