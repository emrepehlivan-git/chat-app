import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { and, eq, isNotNull, or } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { attachments, conversationMembers } from "@/db/schema";
import { getCurrentUser, jsonError, unauthorized } from "@/lib/auth";
import { t } from "@/lib/i18n";
import { attachmentPath } from "@/server/attachment-store";

/** Serves encrypted bytes only; decryption happens in the browser with the key inside the message. */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const me = await getCurrentUser();
  if (!me) return unauthorized();

  const id = z.uuid().safeParse((await context.params).id);
  if (!id.success) return jsonError(t.errors.invalidRequest, 400);

  // An unsent attachment is visible to its uploader only.
  const [row] = await db
    .select({ sizeBytes: attachments.sizeBytes })
    .from(attachments)
    .innerJoin(
      conversationMembers,
      and(eq(conversationMembers.conversationId, attachments.conversationId), eq(conversationMembers.userId, me.id)),
    )
    .where(and(eq(attachments.id, id.data), or(isNotNull(attachments.messageId), eq(attachments.uploaderId, me.id))))
    .limit(1);
  if (!row) return jsonError(t.errors.fileNotFound, 404);

  const stream = createReadStream(attachmentPath(id.data));
  try {
    await new Promise<void>((resolve, reject) => {
      stream.once("open", () => resolve());
      stream.once("error", reject);
    });
  } catch {
    return jsonError(t.errors.fileNotFound, 404);
  }

  return new Response(Readable.toWeb(stream) as ReadableStream, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(row.sizeBytes),
      "Content-Disposition": "attachment",
      "X-Content-Type-Options": "nosniff",
      // Content never changes and is encrypted; caching avoids downloading the same file again.
      "Cache-Control": "private, max-age=604800, immutable",
    },
  });
}
