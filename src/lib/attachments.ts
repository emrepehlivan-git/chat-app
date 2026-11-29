import { api } from "./api-client";
import { decryptAttachment, encryptAttachment } from "./e2e/crypto";
import type { Attachment } from "./types";
import { ATTACHMENT_NAME_MAX } from "./validation";
import { t } from "@/lib/i18n";

/** Types shown only inside <img>, which cannot run scripts. SVG is deliberately excluded; it downloads as a file. */
const INLINE_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "image/avif"]);

export const isInlineImageType = (type: string) => INLINE_IMAGE_TYPES.has(type);

export const isInlineImage = (attachment: Pick<Attachment, "type" | "width" | "height">) =>
  isInlineImageType(attachment.type) && Boolean(attachment.width && attachment.height);

/** An undecodable or corrupt image must not behave like one; it is sent as a plain file. */
async function imageSize(file: File) {
  if (!isInlineImageType(file.type)) return {};
  try {
    const bitmap = await createImageBitmap(file);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  } catch {
    return {};
  }
}

const safeName = (name: string) => name.slice(-ATTACHMENT_NAME_MAX) || t.attachments.defaultName;

async function encryptAndUpload(
  conversationId: string,
  plaintext: ArrayBuffer,
  details: Pick<Attachment, "name" | "type" | "size" | "width" | "height">,
  onProgress: (fraction: number) => void,
): Promise<Attachment> {
  const { ciphertext, key, iv } = await encryptAttachment(plaintext);
  const { id } = await api.uploadAttachment(conversationId, ciphertext, onProgress);
  return { ...details, id, key, iv };
}

export async function uploadFile(conversationId: string, file: File, onProgress: (fraction: number) => void) {
  const size = await imageSize(file);
  return encryptAndUpload(
    conversationId,
    await file.arrayBuffer(),
    { name: safeName(file.name), type: file.type.slice(0, 100), size: file.size, ...size },
    onProgress,
  );
}

/** Forwarding: the file is decrypted and re-encrypted with a new key; every attachment belongs to one conversation. */
export async function reuploadAttachment(
  conversationId: string,
  attachment: Attachment,
  onProgress: (fraction: number) => void,
) {
  const { id: _id, key: _key, iv: _iv, ...details } = attachment;
  const blob = await downloadAttachment(attachment);
  return encryptAndUpload(conversationId, await blob.arrayBuffer(), details, onProgress);
}

/**
 * The type comes from the sender. A blob URL carries the app's origin, so everything except images gets a
 * neutral type; that way an HTML file cannot be opened in the browser and run scripts.
 */
export async function downloadAttachment(attachment: Attachment, signal?: AbortSignal) {
  const ciphertext = await api.attachment(attachment.id, signal);
  const plaintext = await decryptAttachment(ciphertext, attachment.key, attachment.iv);
  return new Blob([plaintext], {
    type: isInlineImageType(attachment.type) ? attachment.type : "application/octet-stream",
  });
}

export function saveBlobUrl(url: string, name: string) {
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
}
