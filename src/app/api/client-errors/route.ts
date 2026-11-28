import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { logger } from "@/lib/logger";
import { hitLimit } from "@/lib/rate-limit";
import { CLIENT_IP_HEADER } from "@/server/client-ip";

const log = logger.child("client");

const schema = z.object({
  message: z.string().max(1000),
  digest: z.string().max(100).optional(),
  stack: z.string().max(4000).optional(),
  path: z.string().max(500).optional(),
  userAgent: z.string().max(500).optional(),
});

/**
 * Hata sayfalarının yakaladığı tarayıcı hatalarını sunucu günlüğüne yazar. Oturum gerektirmez
 * (giriş sayfası da çökebilir); kötüye kullanım IP başına sınırlanır. Mesaj içeriği gönderilmez.
 */
export async function POST(request: Request) {
  const ip = (await headers()).get(CLIENT_IP_HEADER) ?? "unknown";
  if (hitLimit(`client-error:${ip}`, 20, 60_000)) return new NextResponse(null, { status: 429 });

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return new NextResponse(null, { status: 400 });
  log.error("Tarayıcı hatası", { ...parsed.data, ip });
  return new NextResponse(null, { status: 204 });
}
