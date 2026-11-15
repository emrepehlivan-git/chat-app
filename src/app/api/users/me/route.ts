import { and, eq, isNull, ne } from "drizzle-orm";
import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { accounts, sessions, userKeys, users } from "@/db/schema";
import { jsonError, unauthorized } from "@/lib/auth";
import { auth, syntheticEmail, toPublicUser, verifyAccountPassword } from "@/lib/better-auth";
import { hitLimit, resetLimit } from "@/lib/rate-limit";
import { updateProfileSchema } from "@/lib/validation";
import { getContactIds } from "@/server/chat-service";
import { getIO, sessionRoom, userRoom } from "@/server/io";
import { getOwnKey } from "@/server/key-service";

// E-posta kullanıcı adından üretilir (src/lib/better-auth.ts); ikisi de benzersizdir ve birlikte değişir.
const UNIQUE_CONSTRAINTS = new Set(["users_username_unique", "users_email_unique"]);

/** Drizzle, sürücü hatasını `cause` içine sarar; asıl PostgreSQL hatasına inmek gerekir. */
function isUsernameConflict(error: unknown) {
  for (let current = error; current instanceof Error; current = current.cause) {
    const { code, constraint } = current as Error & { code?: string; constraint?: string };
    if (code === "23505" && constraint && UNIQUE_CONSTRAINTS.has(constraint)) return true;
  }
  return false;
}

export async function PATCH(request: Request) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return unauthorized();
  const me = toPublicUser(session.user);

  const parsed = updateProfileSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = typeof issue?.path[0] === "string" ? issue.path[0] : undefined;
    return jsonError(issue?.message ?? "Bilgiler geçersiz.", 400, field);
  }
  const { displayName, username, currentPassword, newPassword, keyBackup } = parsed.data;

  let passwordHash: string | undefined;
  if (newPassword) {
    const limitKey = `password:${me.id}`;
    if (hitLimit(limitKey, 10, 15 * 60 * 1000)) {
      return jsonError("Çok fazla deneme yapıldı. 15 dakika sonra tekrar deneyin.", 429, "currentPassword");
    }
    const { password } = await auth.$context;
    const valid = await verifyAccountPassword(me.id, currentPassword ?? "");
    if (!valid) return jsonError("Mevcut şifre hatalı.", 400, "currentPassword");
    resetLimit(limitKey);
    passwordHash = await password.hash(newPassword);

    // Yedek eski şifreyle kalırsa yeni cihazlar mesajları açamaz; şifre yedekle birlikte değişmeli.
    const ownKey = await getOwnKey(me.id);
    if (ownKey?.backup?.v === 2 && keyBackup?.keyId !== ownKey.keyId) {
      return jsonError("Şifreleme anahtarınız değişti. Sayfayı yenileyip tekrar deneyin.", 409);
    }
  }

  // Yarış durumunda tek güvenilir kontrol veritabanı kısıtıdır. Her şey tek transaction'da:
  // kullanıcı adı alınmışsa şifre de değişmez.
  let result;
  try {
    result = await db.transaction(async (tx) => {
      const now = new Date();
      const [user] = await tx
        .update(users)
        .set({
          displayName,
          username,
          displayUsername: username,
          email: syntheticEmail(username),
          updatedAt: now,
        })
        .where(eq(users.id, me.id))
        .returning({ id: users.id, username: users.username, displayName: users.displayName });
      if (!passwordHash) return { user, revoked: [] };

      await tx
        .update(accounts)
        .set({ password: passwordHash, updatedAt: now })
        .where(and(eq(accounts.userId, me.id), eq(accounts.providerId, "credential")));
      if (keyBackup) {
        await tx
          .update(userKeys)
          .set({ backup: keyBackup.backup })
          .where(
            and(eq(userKeys.userId, me.id), eq(userKeys.keyId, keyBackup.keyId), isNull(userKeys.retiredAt)),
          );
      }
      // Şifre değişince diğer cihazlardaki oturumlar kapanır; bu oturum açık kalır.
      const revoked = await tx
        .delete(sessions)
        .where(and(eq(sessions.userId, me.id), ne(sessions.id, session.session.id)))
        .returning({ id: sessions.id });
      return { user, revoked };
    });
  } catch (error) {
    if (isUsernameConflict(error)) return jsonError("Bu kullanıcı adı alınmış.", 409, "username");
    throw error;
  }
  const { user, revoked } = result;

  const io = getIO();
  if (revoked.length > 0) io?.in(revoked.map((s) => sessionRoom(s.id))).disconnectSockets(true);
  if (user.displayName !== me.displayName || user.username !== me.username) {
    const contactIds = await getContactIds(me.id);
    io?.to([me.id, ...contactIds].map(userRoom)).emit("user:updated", user);
  }

  return NextResponse.json({ user });
}
