import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { z } from "zod";
import { getCurrentUser, jsonError, unauthorized } from "@/lib/auth";
import { t } from "@/lib/i18n";
import { attachmentPath } from "@/server/attachment-store";
import { readableAttachmentSize } from "@/server/chat-service";

/** Serves encrypted bytes only; decryption happens in the browser with the key inside the message. */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const me = await getCurrentUser();
  if (!me) return unauthorized();

  const id = z.uuid().safeParse((await context.params).id);
  if (!id.success) return jsonError(t.errors.invalidRequest, 400);

  // Unsent: its uploader only. Sent: members who can see the message, not later joiners.
  const sizeBytes = await readableAttachmentSize(id.data, me.id);
  if (sizeBytes === null) return jsonError(t.errors.fileNotFound, 404);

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
      "Content-Length": String(sizeBytes),
      "Content-Disposition": "attachment",
      "X-Content-Type-Options": "nosniff",
      // Content never changes and is encrypted; caching avoids downloading the same file again.
      "Cache-Control": "private, max-age=604800, immutable",
    },
  });
}
