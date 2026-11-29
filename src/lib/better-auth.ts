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
import { t } from "./i18n";
import { hitLimit, resetLimit } from "./rate-limit";
import type { PublicUser } from "./types";
import { loginSchema, registerSchema } from "./validation";

// Does not use next/headers; both Next routes and the Socket.IO server use this module.

const scryptAsync = promisify(scrypt) as (
  password: string,
  salt: Buffer,
  keylen: number,
) => Promise<Buffer>;

// Differs from Better Auth's default format; kept so passwords stored before the migration keep working.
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

/** scrypt hashing for other secrets too (recovery verifiers); same format as the stored passwords. */
export const hashSecret = hashPassword;
export const verifySecret = verifyPassword;

// Better Auth requires an email the app never uses. .invalid (RFC 2606) never resolves to a real mailbox.
export const syntheticEmail = (username: string) => `${username}@users.invalid`;

const log = logger.child("auth");

// A limit keyed on the username alone would let anyone lock an account with wrong attempts. So the
// counter is keyed on IP + username; a separate, wider per-IP limit stops bulk guessing.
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
  // Sign-in is by username only; profile fields cannot be changed by bypassing registerSchema.
  // /list-sessions exposes session tokens to JavaScript and /delete-user leaves attachments on disk;
  // /api/sessions and DELETE /api/users/me replace them.
  disabledPaths: ["/sign-in/email", "/update-user", "/is-username-available", "/list-sessions", "/delete-user"],
  advanced: {
    cookiePrefix: "chat",
    useSecureCookies: process.env.COOKIE_SECURE === "true",
    database: { generateId: "uuid" },
    // server.ts fills this header with the trusted value; the IP in the session list comes from it too.
    ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
  },
  databaseHooks: {
    session: {
      create: {
        // Runs after the password check, so it reveals nothing to someone who does not know the password.
        before: async (session) => {
          const [user] = await db
            .select({ bannedAt: users.bannedAt })
            .from(users)
            .where(eq(users.id, session.userId))
            .limit(1);
          if (user?.bannedAt) {
            log.warn("Sign-in refused for a banned account", { userId: session.userId });
            throw new APIError("FORBIDDEN", { message: t.errors.account.banned });
          }
        },
      },
      delete: {
        // Sockets of a signed-out or revoked session close immediately as well.
        after: async (session) => {
          getIO()?.in(sessionRoom(session.id)).disconnectSockets(true);
        },
      },
    },
  },
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (ctx.path === "/sign-up/email") {
        if (await hitLimit(`signup:${requestIp(ctx.headers)}`, SIGNUP_IP_LIMIT, SIGNUP_WINDOW_MS)) {
          log.warn("Sign-up limit exceeded", { ip: requestIp(ctx.headers) });
          throw new APIError("TOO_MANY_REQUESTS", {
            message: t.errors.account.signupLimit,
          });
        }
        const parsed = registerSchema.safeParse({
          username: ctx.body?.username,
          displayName: ctx.body?.name,
          password: ctx.body?.password,
        });
        if (!parsed.success) {
          throw new APIError("BAD_REQUEST", {
            message: parsed.error.issues[0]?.message ?? t.errors.invalidInput,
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
          throw new APIError("BAD_REQUEST", { message: t.errors.account.loginFailed });
        }
        const ip = requestIp(ctx.headers);
        const pairLimited = await hitLimit(loginPairKey(ip, parsed.data.username), LOGIN_PAIR_LIMIT, LOGIN_WINDOW_MS);
        const ipLimited = await hitLimit(`login-ip:${ip}`, LOGIN_IP_LIMIT, LOGIN_WINDOW_MS);
        if (pairLimited || ipLimited) {
          log.warn("Sign-in limit exceeded", { ip, scope: ipLimited ? "ip" : "pair" });
          throw new APIError("TOO_MANY_REQUESTS", {
            message: t.errors.tooManyAttempts15m,
          });
        }
        return { context: { ...ctx, body: { ...ctx.body, username: parsed.data.username } } };
      }
    }),
    after: createAuthMiddleware(async (ctx) => {
      if (ctx.path === "/sign-in/username" && ctx.context.newSession) {
        await resetLimit(loginPairKey(requestIp(ctx.headers), ctx.body?.username));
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
