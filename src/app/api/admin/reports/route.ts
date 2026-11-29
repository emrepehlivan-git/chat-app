import { NextResponse } from "next/server";
import { jsonError } from "@/lib/auth";
import { t } from "@/lib/i18n";
import { adminReportsQuerySchema } from "@/lib/validation";
import { requireAdmin } from "@/server/admin-guard";
import { decodeReportCursor, listReports } from "@/server/admin-service";

export async function GET(request: Request) {
  const guard = await requireAdmin();
  if ("error" in guard) return guard.error;

  const params = new URL(request.url).searchParams;
  const parsed = adminReportsQuerySchema.safeParse({
    status: params.get("status") ?? undefined,
    before: params.get("before") ?? undefined,
  });
  if (!parsed.success) return jsonError(t.errors.invalidRequest, 400);
  const cursor = parsed.data.before ? decodeReportCursor(parsed.data.before) : undefined;
  if (cursor === null) return jsonError(t.errors.invalidRequest, 400);

  return NextResponse.json(await listReports(parsed.data.status, cursor));
}
