import type { MessageContent, MessageEnvelope } from "@/lib/types";
import { messageContentSchema } from "@/lib/validation";

export const encodeContent = (content: MessageContent) => JSON.stringify(content);

/** Invalid content throws; the message then shows as "could not be decrypted". */
export function decodeContent(version: MessageEnvelope["v"], plaintext: string): MessageContent {
  if (version === 1) return { text: plaintext, forwarded: false, attachments: [] };
  return messageContentSchema.parse(JSON.parse(plaintext));
}
