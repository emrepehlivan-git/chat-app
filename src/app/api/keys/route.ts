import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser, jsonError, unauthorized } from "@/lib/auth";
import { getContactIds } from "@/server/chat-service";
import { listKeys } from "@/server/key-service";

const userIdsSchema = z.array(z.uuid()).min(1).max(200);

/** Açık anahtarlar gizli değildir, ama yalnızca sohbet paylaşılan kişilerinki verilir. */
export async function GET(request: Request) {
  const me = await getCurrentUser();
  if (!me) return unauthorized();

  const raw = new URL(request.url).searchParams.get("userIds") ?? "";
  const parsed = userIdsSchema.safeParse(raw.split(","));
  if (!parsed.success) return jsonError("İstek geçersiz.", 400);

  const allowed = new Set([me.id, ...(await getContactIds(me.id))]);
  return NextResponse.json({ keys: await listKeys(parsed.data.filter((id) => allowed.has(id))) });
}
