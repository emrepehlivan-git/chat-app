import { createWriteStream } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeWebStream } from "node:stream/web";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { attachments } from "@/db/schema";
import { logger } from "@/lib/logger";

/** Sunucu yalnızca şifreli baytları görür; dosya adı diskte de rastgele kimliktir. */
const UNLINKED_TTL_MS = 24 * 60 * 60 * 1000;
/** Bir mesajın en fazla 10 × 50 MB eki olur; gönderilmemiş yüklemeler bunun iki katıyla sınırlı. */
const UNLINKED_QUOTA_BYTES = 1024 * 1024 * 1024;

// Klasör çalışma anında belli olur; derleyici projenin tamamını bu yolun içeriği sanmasın.
const uploadDir = () => path.resolve(/*turbopackIgnore: true*/ process.env.UPLOAD_DIR || "data/uploads");

/** Kimlik her zaman veritabanından veya doğrulanmış UUID'den gelir; yol dışına çıkamaz. */
export const attachmentPath = (id: string) => path.join(/*turbopackIgnore: true*/ uploadDir(), id);

export class UploadTooLargeError extends Error {}

export async function unlinkedQuotaExceeded(uploaderId: string) {
  const [row] = await db
    .select({ total: sql<number>`coalesce(sum(${attachments.sizeBytes}), 0)::bigint` })
    .from(attachments)
    .where(and(eq(attachments.uploaderId, uploaderId), isNull(attachments.messageId)));
  return Number(row.total) >= UNLINKED_QUOTA_BYTES;
}

/** Akışı boyut sınırıyla diske yazar, kaydı oluşturur. Yarım kalan yükleme iz bırakmaz. */
export async function storeAttachment(input: {
  conversationId: string;
  uploaderId: string;
  body: ReadableStream<Uint8Array>;
  minBytes: number;
  maxBytes: number;
}) {
  const id = randomUUID();
  const target = attachmentPath(id);
  const temp = `${target}.part`;
  await mkdir(uploadDir(), { recursive: true });

  let size = 0;
  const limiter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length;
      if (size > input.maxBytes) callback(new UploadTooLargeError());
      else callback(null, chunk);
    },
  });

  try {
    await pipeline(Readable.fromWeb(input.body as NodeWebStream), limiter, createWriteStream(temp, { flags: "wx" }));
    if (size < input.minBytes) throw new RangeError("Şifreli dosya çok kısa.");
    await rename(temp, target);
    await db.insert(attachments).values({
      id,
      conversationId: input.conversationId,
      uploaderId: input.uploaderId,
      sizeBytes: size,
    });
    return id;
  } catch (error) {
    await Promise.allSettled([rm(temp, { force: true }), rm(target, { force: true })]);
    throw error;
  }
}

export async function removeAttachmentFiles(ids: string[]) {
  const results = await Promise.allSettled(ids.map((id) => rm(attachmentPath(id), { force: true })));
  results.forEach((result, index) => {
    if (result.status === "rejected") logger.error("Ek dosya silinemedi", { err: result.reason, attachmentId: ids[index] });
  });
}

export async function purgeOrphanAttachments() {
  const cutoff = new Date(Date.now() - UNLINKED_TTL_MS);
  const orphans = await db
    .select({ id: attachments.id })
    .from(attachments)
    .where(and(isNull(attachments.messageId), lt(attachments.createdAt, cutoff)));
  if (orphans.length === 0) return;
  const ids = orphans.map((o) => o.id);
  // Bu arada bir mesaja bağlanan ek silinmesin.
  const removed = await db
    .delete(attachments)
    .where(and(inArray(attachments.id, ids), isNull(attachments.messageId)))
    .returning({ id: attachments.id });
  await removeAttachmentFiles(removed.map((r) => r.id));
  if (removed.length > 0) logger.info("Sahipsiz ekler temizlendi", { count: removed.length });
}
