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

const loginLimitKey = (name: unknown) => `login:${String(name).trim().toLowerCase()}`;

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
  disabledPaths: ["/sign-in/email", "/update-user", "/is-username-available"],
  advanced: {
    cookiePrefix: "chat",
    useSecureCookies: process.env.COOKIE_SECURE === "true",
    database: { generateId: "uuid" },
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
        if (hitLimit(loginLimitKey(parsed.data.username), 10, 15 * 60 * 1000)) {
          throw new APIError("TOO_MANY_REQUESTS", {
            message: "Çok fazla deneme yapıldı. 15 dakika sonra tekrar deneyin.",
          });
        }
        return { context: { ...ctx, body: { ...ctx.body, username: parsed.data.username } } };
      }
    }),
    after: createAuthMiddleware(async (ctx) => {
      if (ctx.path === "/sign-in/username" && ctx.context.newSession) {
        resetLimit(loginLimitKey(ctx.body?.username));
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
