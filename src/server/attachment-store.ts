import { createWriteStream } from "node:fs";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeWebStream } from "node:stream/web";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { attachments } from "@/db/schema";
import { logger } from "@/lib/logger";

/** The server only ever sees encrypted bytes; the file name on disk is a random id as well. */
const UNLINKED_TTL_MS = 24 * 60 * 60 * 1000;
/** A message holds at most 10 × 50 MB; unsent uploads are capped at twice that. */
const UNLINKED_QUOTA_BYTES = 1024 * 1024 * 1024;

// The directory is only known at runtime; keep the bundler from treating the whole project as its contents.
const uploadDir = () => path.resolve(/*turbopackIgnore: true*/ process.env.UPLOAD_DIR || "data/uploads");

/** The id always comes from the database or a validated UUID, so the path cannot escape the directory. */
export const attachmentPath = (id: string) => path.join(/*turbopackIgnore: true*/ uploadDir(), id);

export class UploadTooLargeError extends Error {}

export async function unlinkedQuotaExceeded(uploaderId: string) {
  const [row] = await db
    .select({ total: sql<number>`coalesce(sum(${attachments.sizeBytes}), 0)::bigint` })
    .from(attachments)
    .where(and(eq(attachments.uploaderId, uploaderId), isNull(attachments.messageId)));
  return Number(row.total) >= UNLINKED_QUOTA_BYTES;
}

/** Streams the body to disk with a size cap and creates the row. An aborted upload leaves nothing behind. */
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
    if (size < input.minBytes) throw new RangeError("Encrypted file is too short.");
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
    if (result.status === "rejected") logger.error("Failed to delete attachment file", { err: result.reason, attachmentId: ids[index] });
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
  // Do not delete an attachment that got linked to a message in the meantime.
  const removed = await db
    .delete(attachments)
    .where(and(inArray(attachments.id, ids), isNull(attachments.messageId)))
    .returning({ id: attachments.id });
  await removeAttachmentFiles(removed.map((r) => r.id));
  if (removed.length > 0) logger.info("Orphaned attachments purged", { count: removed.length });
}

const UUID_FILE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A file this young may belong to an upload whose row is being written right now. */
const STRAY_MIN_AGE_MS = 60 * 60 * 1000;
const LOOKUP_BATCH = 500;

/**
 * Deletes files on disk that have no row: left by a crash between writing the file and inserting the row,
 * by an interrupted upload (.part), or by an upload that raced an account deletion. Returns the count.
 */
export async function purgeStrayFiles(now = Date.now()) {
  const dir = uploadDir();
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }

  const candidates: string[] = [];
  for (const name of names) {
    const isPart = name.endsWith(".part") && UUID_FILE.test(name.slice(0, -5));
    if (!isPart && !UUID_FILE.test(name)) continue; // Not ours; never touch it.
    const info = await stat(path.join(dir, name)).catch(() => null);
    if (!info?.isFile() || now - info.mtimeMs < (isPart ? UNLINKED_TTL_MS : STRAY_MIN_AGE_MS)) continue;
    candidates.push(name);
  }

  const parts = candidates.filter((name) => name.endsWith(".part"));
  const ids = candidates.filter((name) => !name.endsWith(".part"));
  const stray = [...parts];
  for (let i = 0; i < ids.length; i += LOOKUP_BATCH) {
    const batch = ids.slice(i, i + LOOKUP_BATCH);
    const known = await db.select({ id: attachments.id }).from(attachments).where(inArray(attachments.id, batch));
    const knownIds = new Set(known.map((row) => row.id));
    stray.push(...batch.filter((id) => !knownIds.has(id)));
  }

  await Promise.allSettled(stray.map((name) => rm(path.join(dir, name), { force: true })));
  if (stray.length > 0) logger.info("Stray attachment files purged", { count: stray.length });
  return stray.length;
}
