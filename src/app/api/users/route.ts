import { and, asc, ilike, ne, or } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { users } from "@/db/schema";
import { getCurrentUser, unauthorized } from "@/lib/auth";
import { escapeLike } from "@/lib/search";

export async function GET(request: Request) {
  const me = await getCurrentUser();
  if (!me) return unauthorized();

  const q = (new URL(request.url).searchParams.get("q") ?? "").trim().slice(0, 48);
  const pattern = `%${escapeLike(q)}%`;

  const rows = await db
    .select({ id: users.id, username: users.username, displayName: users.displayName })
    .from(users)
    .where(
      and(
        ne(users.id, me.id),
        q ? or(ilike(users.username, pattern), ilike(users.displayName, pattern)) : undefined,
      ),
    )
    .orderBy(asc(users.displayName))
    .limit(20);

  return NextResponse.json({ users: rows });
}
