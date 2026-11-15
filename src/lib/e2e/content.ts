import type { MessageContent, MessageEnvelope } from "@/lib/types";
import { messageContentSchema } from "@/lib/validation";

export const encodeContent = (content: MessageContent) => JSON.stringify(content);

/** Geçersiz içerik hata fırlatır; mesaj "çözülemedi" olarak görünür. */
export function decodeContent(version: MessageEnvelope["v"], plaintext: string): MessageContent {
  if (version === 1) return { text: plaintext, forwarded: false, attachments: [] };
  return messageContentSchema.parse(JSON.parse(plaintext));
}
