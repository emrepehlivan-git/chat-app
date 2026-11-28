import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { and, eq } from "drizzle-orm";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { username } from "better-auth/plugins";
import { db } from "@/db";
import { accounts, sessions, users, verifications } from "@/db/schema";
import { getIO, sessionRoom } from "@/server/io";
import { CLIENT_IP_HEADER } from "@/server/client-ip";
import { logger } from "./logger";
import { hitLimit, resetLimit } from "./rate-limit";
import type { PublicUser } from "./types";
import { loginSchema, registerSchema } from "./validation";

// next/headers kullanmaz; hem Next rotaları hem Socket.IO sunucusu bu modülü kullanır.

const scryptAsync = promisify(scrypt) as (
  password: string,
  salt: Buffer,
  keylen: number,
) => Promise<Buffer>;

// Better Auth'un varsayılanından farklı biçim; geçiş öncesi kayıtlı şifreler çalışmaya devam etsin diye korunur.
async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, 64);
  return `${salt.toString("base64")}:${key.toString("base64")}`;
}

async function verifyPassword({ hash, password }: { hash: string; password: string }) {
  const [salt, key] = hash.split(":");
  const expected = Buffer.from(key, "base64");
  const actual = await scryptAsync(password, Buffer.from(salt, "base64"), expected.length);
  return timingSafeEqual(actual, expected);
}

// Better Auth e-postayı zorunlu tutar, uygulama kullanmaz. .invalid (RFC 2606) gerçek bir posta kutusuna çözümlenmez.
export const syntheticEmail = (username: string) => `${username}@users.invalid`;

const log = logger.child("auth");

// Yalnızca kullanıcı adına bağlı bir sınır, başkasının yanlış denemeleriyle hesabı kilitlemeye izin verirdi.
// Bu yüzden sayaç IP + kullanıcı adı çiftindedir; IP başına ayrı ve daha geniş bir sınır da toplu denemeyi keser.
const loginPairKey = (ip: string, name: unknown) => `login:${ip}:${String(name).trim().toLowerCase()}`;
const LOGIN_PAIR_LIMIT = 10;
const LOGIN_IP_LIMIT = 50;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const SIGNUP_IP_LIMIT = 5;
const SIGNUP_WINDOW_MS = 60 * 60 * 1000;

const requestIp = (headers: Headers | undefined) => headers?.get(CLIENT_IP_HEADER) ?? "unknown";

export const auth = betterAuth({
  baseURL: process.env.BETTER_AUTH_URL,
  database: drizzleAdapter(db, {
    provider: "pg",
    schema: { user: users, session: sessions, account: accounts, verification: verifications },
  }),
  user: { fields: { name: "displayName" } },
  session: { expiresIn: 60 * 60 * 24 * 30 },
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 8,
    maxPasswordLength: 128,
    password: { hash: hashPassword, verify: verifyPassword },
  },
  // Giriş yalnızca kullanıcı adıyla; profil alanları registerSchema'yı atlayarak değiştirilemesin.
  // /list-sessions oturum belirteçlerini JavaScript'e açar, /delete-user ek dosyaları diskte bırakır;
  // ikisinin yerine /api/sessions ve DELETE /api/users/me kullanılır.
  disabledPaths: ["/sign-in/email", "/update-user", "/is-username-available", "/list-sessions", "/delete-user"],
  advanced: {
    cookiePrefix: "chat",
    useSecureCookies: process.env.COOKIE_SECURE === "true",
    database: { generateId: "uuid" },
    // server.ts bu başlığı güvenilir değerle doldurur; oturum listesindeki IP de buradan gelir.
    ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
  },
  databaseHooks: {
    session: {
      delete: {
        // Çıkış veya iptal edilen oturumun açık socket'leri de hemen kapansın.
        after: async (session) => {
          getIO()?.in(sessionRoom(session.id)).disconnectSockets(true);
        },
      },
    },
  },
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (ctx.path === "/sign-up/email") {
        if (hitLimit(`signup:${requestIp(ctx.headers)}`, SIGNUP_IP_LIMIT, SIGNUP_WINDOW_MS)) {
          log.warn("Kayıt sınırı aşıldı", { ip: requestIp(ctx.headers) });
          throw new APIError("TOO_MANY_REQUESTS", {
            message: "Bu ağdan çok fazla hesap açıldı. Bir saat sonra tekrar deneyin.",
          });
        }
        const parsed = registerSchema.safeParse({
          username: ctx.body?.username,
          displayName: ctx.body?.name,
          password: ctx.body?.password,
        });
        if (!parsed.success) {
          throw new APIError("BAD_REQUEST", {
            message: parsed.error.issues[0]?.message ?? "Bilgiler geçersiz.",
          });
        }
        const { username, displayName, password } = parsed.data;
        return {
          context: {
            ...ctx,
            body: {
              ...ctx.body,
              username,
              name: displayName,
              password,
              email: syntheticEmail(username),
            },
          },
        };
      }

      if (ctx.path === "/sign-in/username") {
        const parsed = loginSchema.safeParse(ctx.body);
        if (!parsed.success) {
          throw new APIError("BAD_REQUEST", { message: "Kullanıcı adı veya şifre hatalı." });
        }
        const ip = requestIp(ctx.headers);
        const pairLimited = hitLimit(loginPairKey(ip, parsed.data.username), LOGIN_PAIR_LIMIT, LOGIN_WINDOW_MS);
        const ipLimited = hitLimit(`login-ip:${ip}`, LOGIN_IP_LIMIT, LOGIN_WINDOW_MS);
        if (pairLimited || ipLimited) {
          log.warn("Giriş sınırı aşıldı", { ip, scope: ipLimited ? "ip" : "pair" });
          throw new APIError("TOO_MANY_REQUESTS", {
            message: "Çok fazla deneme yapıldı. 15 dakika sonra tekrar deneyin.",
          });
        }
        return { context: { ...ctx, body: { ...ctx.body, username: parsed.data.username } } };
      }
    }),
    after: createAuthMiddleware(async (ctx) => {
      if (ctx.path === "/sign-in/username" && ctx.context.newSession) {
        resetLimit(loginPairKey(requestIp(ctx.headers), ctx.body?.username));
      }
    }),
  },
  plugins: [username(), nextCookies()],
});

export function toPublicUser(user: {
  id: string;
  username?: string | null;
  name: string;
}): PublicUser {
  return { id: user.id, username: user.username ?? "", displayName: user.name };
}

export async function verifyAccountPassword(userId: string, password: string) {
  const [account] = await db
    .select({ password: accounts.password })
    .from(accounts)
    .where(and(eq(accounts.userId, userId), eq(accounts.providerId, "credential")))
    .limit(1);
  return Boolean(account?.password && (await verifyPassword({ hash: account.password, password })));
}
