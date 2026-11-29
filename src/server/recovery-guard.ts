import { headers } from "next/headers";
import { t } from "@/lib/i18n";
import { jsonError } from "@/lib/auth";
import { verifySecret } from "@/lib/better-auth";
import { logger } from "@/lib/logger";
import { hitLimit } from "@/lib/rate-limit";
import { findRecovery } from "./account-service";
import { CLIENT_IP_HEADER } from "./client-ip";

const WINDOW_MS = 15 * 60 * 1000;
/** Compared against when the username has no code, so a miss takes as long as a wrong code. */
const DUMMY_HASH = "AAAAAAAAAAAAAAAAAAAAAA==:" + "A".repeat(86) + "==";

/**
 * Shared check for the unauthenticated recovery endpoints. The code has 160 bits, so guessing is hopeless;
 * the limits mainly keep the scrypt work from being used to load the server.
 */
export async function checkRecoveryRequest(username: string, verifier: string) {
  const ip = (await headers()).get(CLIENT_IP_HEADER) ?? "unknown";
  if (
    (await hitLimit(`recovery-ip:${ip}`, 30, WINDOW_MS)) ||
    (await hitLimit(`recovery:${ip}:${username}`, 10, WINDOW_MS))
  ) {
    logger.warn("Recovery limit exceeded", { ip });
    return { error: jsonError(t.errors.recovery.tooMany, 429) } as const;
  }
  const record = await findRecovery(username);
  const valid = await verifySecret({ hash: record?.verifierHash ?? DUMMY_HASH, password: verifier }).catch(() => false);
  if (!record || !valid) {
    logger.warn("Recovery attempt failed", { ip });
    return { error: jsonError(t.errors.recovery.failed, 400) } as const;
  }
  return { record } as const;
}
