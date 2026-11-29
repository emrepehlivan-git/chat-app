import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError } from "@/lib/auth";
import { t } from "@/lib/i18n";
import { logger } from "@/lib/logger";
import { adminUserUpdateSchema } from "@/lib/validation";
import { deleteAccount, setBanned } from "@/server/account-service";
import { requireAdmin } from "@/server/admin-guard";
import { getModerationTarget } from "@/server/admin-service";

type Context = { params: Promise<{ id: string }> };

/** Moderators act on ordinary accounts only: never on themselves or another moderator. */
async function resolveTarget(context: Context) {
  const guard = await requireAdmin();
  if ("error" in guard) return { error: guard.error } as const;
  const id = z.uuid().safeParse((await context.params).id);
  if (!id.success) return { error: jsonError(t.errors.invalidRequest, 400) } as const;
  if (id.data === guard.me.id) return { error: jsonError(t.errors.admin.notOnSelf, 400) } as const;
  const target = await getModerationTarget(id.data);
  if (!target) return { error: jsonError(t.errors.userNotFound, 404) } as const;
  if (target.isAdmin) return { error: jsonError(t.errors.admin.notOnAdmin, 403) } as const;
  return { me: guard.me, target } as const;
}

/** Bans (signs out everywhere, refuses new sign-ins) or lifts the ban. */
export async function PATCH(request: Request, context: Context) {
  const resolved = await resolveTarget(context);
  if ("error" in resolved) return resolved.error;
  const body = adminUserUpdateSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return jsonError(t.errors.invalidRequest, 400);

  await setBanned(resolved.target.id, body.data.banned);
  logger.warn(body.data.banned ? "Account banned" : "Account unbanned", {
    userId: resolved.target.id,
    adminId: resolved.me.id,
  });
  return NextResponse.json({ ok: true });
}

/** Permanently deletes the account, as if its owner had deleted it. Reports about it remain. */
export async function DELETE(_request: Request, context: Context) {
  const resolved = await resolveTarget(context);
  if ("error" in resolved) return resolved.error;

  const result = await deleteAccount(resolved.target.id);
  if (!result) return jsonError(t.errors.userNotFound, 404);
  logger.warn("Account deleted by a moderator", { userId: resolved.target.id, adminId: resolved.me.id, ...result });
  return NextResponse.json({ ok: true });
}
