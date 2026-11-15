import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser, jsonError, unauthorized } from "@/lib/auth";
import { MESSAGE_PAGE_MAX } from "@/lib/validation";
import { isMember, listMessages } from "@/server/chat-service";

const paramsSchema = z.object({
  id: z.uuid(),
  before: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  limit: z.coerce.number().int().positive().max(MESSAGE_PAGE_MAX).optional(),
});

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const me = await getCurrentUser();
  if (!me) return unauthorized();

  const searchParams = new URL(request.url).searchParams;
  const parsed = paramsSchema.safeParse({
    id: (await context.params).id,
    before: searchParams.get("before") ?? undefined,
    limit: searchParams.get("limit") ?? undefined,
  });
  if (!parsed.success) return jsonError("İstek geçersiz.", 400);

  // Başka birinin sohbetinin varlığını açığa çıkarmamak için 403 yerine 404.
  if (!(await isMember(parsed.data.id, me.id))) return jsonError("Sohbet bulunamadı.", 404);

  return NextResponse.json(await listMessages(parsed.data.id, me.id, parsed.data.before, parsed.data.limit));
}
