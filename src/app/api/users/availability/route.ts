import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { users } from "@/db/schema";
import { getCurrentUser, jsonError, unauthorized } from "@/lib/auth";
import { hitLimit } from "@/lib/rate-limit";
import { usernameSchema } from "@/lib/validation";

/** Formdaki anlık geri bildirim için. Kaydederken kesin kontrolü veritabanı kısıtı yapar. */
export async function GET(request: Request) {
  const me = await getCurrentUser();
  if (!me) return unauthorized();
  if (hitLimit(`username-check:${me.id}`, 60, 60_000)) {
    return jsonError("Çok fazla deneme yapıldı. Biraz bekleyin.", 429);
  }

  const parsed = usernameSchema.safeParse(new URL(request.url).searchParams.get("username") ?? "");
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? "Kullanıcı adı geçersiz.", 400);

  const [row] = await db.select({ id: users.id }).from(users).where(eq(users.username, parsed.data)).limit(1);
  return NextResponse.json({ available: !row || row.id === me.id });
}
