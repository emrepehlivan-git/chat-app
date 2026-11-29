import { getCurrentUser, jsonError, unauthorized } from "@/lib/auth";
import { t } from "@/lib/i18n";
import { hitLimit } from "@/lib/rate-limit";
import { isAdmin } from "./account-service";

/**
 * Shared check for /api/admin/*. Rights are read from the database on every request, so revoking them
 * (scripts/admin.ts) takes effect immediately. Non-admins get 404, so the endpoints are not advertised.
 */
export async function requireAdmin() {
  const me = await getCurrentUser();
  if (!me) return { error: unauthorized() } as const;
  if (!(await isAdmin(me.id))) return { error: jsonError(t.errors.admin.forbidden, 404) } as const;
  if (await hitLimit(`admin:${me.id}`, 120, 60_000)) return { error: jsonError(t.errors.tooFast, 429) } as const;
  return { me } as const;
}
