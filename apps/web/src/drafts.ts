import { MAX_ATTACHMENTS, type Attachment, type ChatMessage } from "@sparrow/shared";

export interface Upload { key: string; name: string; size: number; preview?: string; done?: Attachment; error?: string; hidden?: boolean; }
export interface Draft { text: string; uploads: Upload[]; reply: ChatMessage | null; replyPing: boolean; }

export const isEmpty = (d: Draft) => !d.text.trim() && !d.uploads.length;

// Put a message that could not be sent back in the box, in front of anything
// written there since.
export function putBack(d: Draft, failed: Draft): void {
  if (isEmpty(d)) { Object.assign(d, failed); return; }
  d.text = [failed.text, d.text].filter((t) => t.trim()).join("\n");
  d.uploads = [...failed.uploads, ...d.uploads].slice(0, MAX_ATTACHMENTS);
  if (!d.reply) { d.reply = failed.reply; d.replyPing = failed.replyPing; }
}
