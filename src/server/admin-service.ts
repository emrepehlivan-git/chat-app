import { aliasedTable, and, count, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { userReports, users } from "@/db/schema";
import type { AdminReport, AdminReportPage } from "@/lib/types";

const PAGE_SIZE = 25;

const reporter = aliasedTable(users, "reporter");
const reported = aliasedTable(users, "reported");
const resolver = aliasedTable(users, "resolver");

// Postgres keeps microseconds, a JS Date only milliseconds; ordering and the cursor use the truncated value
// plus the id, so rows sharing a millisecond are neither skipped nor repeated between pages.
const createdMs = sql`date_trunc('milliseconds', ${userReports.createdAt})`;

export type ReportCursor = { createdAt: Date; id: string };

export const encodeReportCursor = (createdAt: Date, id: string) => `${createdAt.toISOString()}_${id}`;

export function decodeReportCursor(cursor: string): ReportCursor | null {
  const [iso, id] = cursor.split("_");
  const createdAt = new Date(iso);
  if (!id || Number.isNaN(createdAt.getTime()) || !/^[0-9a-f-]{36}$/.test(id)) return null;
  return { createdAt, id };
}

/** Reports for the moderation page, newest first. */
export async function listReports(status: "open" | "resolved", before?: ReportCursor): Promise<AdminReportPage> {
  const rows = await db
    .select({
      id: userReports.id,
      reason: userReports.reason,
      note: userReports.note,
      evidence: userReports.evidence,
      conversationId: userReports.conversationId,
      createdAt: userReports.createdAt,
      resolvedAt: userReports.resolvedAt,
      reporterId: reporter.id,
      reporterUsername: reporter.username,
      reporterName: reporter.displayName,
      reportedId: reported.id,
      reportedUsername: reported.username,
      reportedName: reported.displayName,
      reportedBannedAt: reported.bannedAt,
      reportedIsAdmin: reported.isAdmin,
      resolverUsername: resolver.username,
    })
    .from(userReports)
    .leftJoin(reporter, eq(reporter.id, userReports.reporterId))
    .leftJoin(reported, eq(reported.id, userReports.reportedId))
    .leftJoin(resolver, eq(resolver.id, userReports.resolvedById))
    .where(
      and(
        status === "open" ? isNull(userReports.resolvedAt) : isNotNull(userReports.resolvedAt),
        before
          ? sql`(${createdMs}, ${userReports.id}) < (${before.createdAt.toISOString()}::timestamptz, ${before.id}::uuid)`
          : undefined,
      ),
    )
    .orderBy(desc(createdMs), desc(userReports.id))
    .limit(PAGE_SIZE + 1);

  const page = rows.slice(0, PAGE_SIZE);
  const reportedIds = [...new Set(page.map((r) => r.reportedId).filter((id): id is string => id !== null))];
  const openCounts = new Map<string, number>();
  if (reportedIds.length > 0) {
    const counts = await db
      .select({ reportedId: userReports.reportedId, open: count() })
      .from(userReports)
      .where(and(inArray(userReports.reportedId, reportedIds), isNull(userReports.resolvedAt)))
      .groupBy(userReports.reportedId);
    for (const row of counts) if (row.reportedId) openCounts.set(row.reportedId, row.open);
  }

  const reports: AdminReport[] = page.map((row) => ({
    id: row.id,
    reason: row.reason,
    note: row.note,
    evidence: row.evidence ?? [],
    conversationId: row.conversationId,
    createdAt: row.createdAt.toISOString(),
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    resolvedBy: row.resolverUsername,
    reporter: row.reporterId
      ? { id: row.reporterId, username: row.reporterUsername!, displayName: row.reporterName! }
      : null,
    reported: row.reportedId
      ? {
          id: row.reportedId,
          username: row.reportedUsername!,
          displayName: row.reportedName!,
          bannedAt: row.reportedBannedAt?.toISOString() ?? null,
          isAdmin: Boolean(row.reportedIsAdmin),
          openReports: openCounts.get(row.reportedId) ?? 0,
        }
      : null,
  }));
  return {
    reports,
    nextCursor: rows.length > PAGE_SIZE ? encodeReportCursor(page[page.length - 1].createdAt, page[page.length - 1].id) : null,
  };
}

export async function setReportResolved(reportId: string, adminId: string, resolved: boolean) {
  const updated = await db
    .update(userReports)
    .set(resolved ? { resolvedAt: new Date(), resolvedById: adminId } : { resolvedAt: null, resolvedById: null })
    .where(eq(userReports.id, reportId))
    .returning({ id: userReports.id });
  return updated.length > 0;
}

/** The target of a moderation action, or null. */
export async function getModerationTarget(userId: string) {
  const [row] = await db
    .select({ id: users.id, username: users.username, isAdmin: users.isAdmin })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row ?? null;
}

/** Grants or revokes moderator rights by username (scripts/admin.ts). Returns false if there is no such user. */
export async function setAdminByUsername(username: string, isAdmin: boolean) {
  const updated = await db
    .update(users)
    .set({ isAdmin })
    .where(eq(users.username, username.trim().toLowerCase()))
    .returning({ id: users.id });
  return updated.length > 0;
}
