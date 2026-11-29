import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser, jsonError, unauthorized } from "@/lib/auth";
import { t } from "@/lib/i18n";
import { logger } from "@/lib/logger";
import { hitLimit } from "@/lib/rate-limit";
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_TAG_BYTES } from "@/lib/validation";
import { storeAttachment, unlinkedQuotaExceeded, UploadTooLargeError } from "@/server/attachment-store";
import { isMember } from "@/server/chat-service";

const MAX_BYTES = ATTACHMENT_MAX_BYTES + ATTACHMENT_TAG_BYTES;
const TOO_LARGE = t.errors.attachment.tooLarge;

/** The body is the raw bytes encrypted in the browser. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const me = await getCurrentUser();
  if (!me) return unauthorized();

  const id = z.uuid().safeParse((await context.params).id);
  if (!id.success) return jsonError(t.errors.invalidRequest, 400);
  if (!(await isMember(id.data, me.id))) return jsonError(t.errors.conversationNotFound, 404);

  if (await hitLimit(`upload:${me.id}`, 60, 60_000)) {
    return jsonError(t.errors.attachment.tooManyUploads, 429);
  }
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BYTES) return jsonError(TOO_LARGE, 413);
  if (!request.body) return jsonError(t.errors.attachment.empty, 400);
  if (await unlinkedQuotaExceeded(me.id)) {
    return jsonError(t.errors.attachment.quotaExceeded, 429);
  }

  try {
    const attachmentId = await storeAttachment({
      conversationId: id.data,
      uploaderId: me.id,
      body: request.body,
      minBytes: ATTACHMENT_TAG_BYTES,
      maxBytes: MAX_BYTES,
    });
    return NextResponse.json({ id: attachmentId }, { status: 201 });
  } catch (error) {
    if (error instanceof UploadTooLargeError) return jsonError(TOO_LARGE, 413);
    if (error instanceof RangeError) return jsonError(t.errors.attachment.invalid, 400);
    logger.error("Attachment upload failed", { err: error, userId: me.id });
    return jsonError(t.errors.attachment.uploadFailed, 500);
  }
}
