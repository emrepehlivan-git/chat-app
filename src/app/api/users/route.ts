import { and, asc, ilike, inArray, ne, or } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { users } from "@/db/schema";
import { getCurrentUser, jsonError, unauthorized } from "@/lib/auth";
import { t } from "@/lib/i18n";
import { hitLimit } from "@/lib/rate-limit";
import { escapeLike } from "@/lib/search";
import { getContactIds } from "@/server/chat-service";

const LIMIT = 20;

export async function GET(request: Request) {
  const me = await getCurrentUser();
  if (!me) return unauthorized();

  // The search box sends a (debounced) request per keystroke; the limit only stops bulk scraping.
  if (await hitLimit(`user-search:${me.id}`, 60, 60_000)) {
    return jsonError(t.errors.tooManySearches, 429);
  }

  const q = (new URL(request.url).searchParams.get("q") ?? "").trim().slice(0, 48);
  const columns = { id: users.id, username: users.username, displayName: users.displayName };

  // An empty query must not list every user; only people sharing a conversation are suggested.
  if (!q) {
    const contactIds = await getContactIds(me.id);
    if (contactIds.length === 0) return NextResponse.json({ users: [] });
    const rows = await db
      .select(columns)
      .from(users)
      .where(inArray(users.id, contactIds))
      .orderBy(asc(users.displayName))
      .limit(LIMIT);
    return NextResponse.json({ users: rows });
  }

  const pattern = `%${escapeLike(q)}%`;
  const rows = await db
    .select(columns)
    .from(users)
    .where(and(ne(users.id, me.id), or(ilike(users.username, pattern), ilike(users.displayName, pattern))))
    .orderBy(asc(users.displayName))
    .limit(LIMIT);

  return NextResponse.json({ users: rows });
}
