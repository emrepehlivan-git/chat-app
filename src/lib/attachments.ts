import { api } from "./api-client";
import { decryptAttachment, encryptAttachment } from "./e2e/crypto";
import type { Attachment } from "./types";
import { ATTACHMENT_NAME_MAX } from "./validation";

/** Yalnızca <img> içinde gösterilen, betik çalıştıramayan türler. SVG bilerek yok; dosya olarak iner. */
const INLINE_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "image/avif"]);

export const isInlineImageType = (type: string) => INLINE_IMAGE_TYPES.has(type);

export const isInlineImage = (attachment: Pick<Attachment, "type" | "width" | "height">) =>
  isInlineImageType(attachment.type) && Boolean(attachment.width && attachment.height);

/** Çözülemeyen veya bozuk görsel, görsel gibi davranmasın; düz dosya olarak gönderilir. */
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

const safeName = (name: string) => name.slice(-ATTACHMENT_NAME_MAX) || "dosya";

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

/** İletme: dosya çözülüp yeni anahtarla yeniden şifrelenir; her ek tek bir sohbete aittir. */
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
 * Tür bilgisi gönderenden gelir. Blob adresi uygulamanın kökenini taşıdığı için görsel dışındaki her şey
 * nötr türle üretilir; böylece bir HTML dosyası tarayıcıda açılıp betik çalıştıramaz.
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
