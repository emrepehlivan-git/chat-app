import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { auth, toPublicUser } from "./better-auth";

export async function getCurrentUser() {
  const session = await auth.api.getSession({ headers: await headers() });
  return session ? toPublicUser(session.user) : null;
}

export function jsonError(error: string, status: number, field?: string) {
  return NextResponse.json(field ? { error, field } : { error }, { status });
}

export const unauthorized = () => jsonError("Oturum açmanız gerekiyor.", 401);
