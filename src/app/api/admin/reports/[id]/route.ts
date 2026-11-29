import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError } from "@/lib/auth";
import { t } from "@/lib/i18n";
import { logger } from "@/lib/logger";
import { adminReportUpdateSchema } from "@/lib/validation";
import { requireAdmin } from "@/server/admin-guard";
import { setReportResolved } from "@/server/admin-service";

/** Marks a report resolved or reopens it. */
export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const guard = await requireAdmin();
  if ("error" in guard) return guard.error;

  const id = z.uuid().safeParse((await context.params).id);
  const body = adminReportUpdateSchema.safeParse(await request.json().catch(() => null));
  if (!id.success || !body.success) return jsonError(t.errors.invalidRequest, 400);

  if (!(await setReportResolved(id.data, guard.me.id, body.data.resolved))) {
    return jsonError(t.errors.admin.reportNotFound, 404);
  }
  logger.info(body.data.resolved ? "Report resolved" : "Report reopened", { reportId: id.data, adminId: guard.me.id });
  return NextResponse.json({ ok: true });
}
