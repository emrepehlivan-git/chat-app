import { createAuthClient } from "better-auth/client";
import { t } from "./i18n";
import { usernameClient } from "better-auth/client/plugins";

const client = createAuthClient({ plugins: [usernameClient()] });

// Better Auth's own errors arrive in English; messages produced by our hooks are already localized.
const MESSAGES: Record<string, string> = {
  INVALID_USERNAME_OR_PASSWORD: t.errors.account.loginFailed,
  USERNAME_IS_ALREADY_TAKEN: t.errors.account.usernameTaken,
};

type AuthResult = { error: { code?: string; message?: string; status: number } | null };

function unwrap({ error }: AuthResult) {
  if (!error) return;
  if (error.code && MESSAGES[error.code]) throw new Error(MESSAGES[error.code]);
  if (error.status === 429 && !error.code) throw new Error(t.errors.tooManyAttemptsLater);
  throw new Error(error.message ?? t.errors.generic);
}

export const signIn = async (body: { username: string; password: string }) =>
  unwrap(await client.signIn.username(body));

export const signUp = async ({
  displayName,
  ...body
}: {
  username: string;
  displayName: string;
  password: string;
}) =>
  // The server derives the email from the username (src/lib/better-auth.ts).
  unwrap(await client.signUp.email({ ...body, name: displayName, email: "" }));

export const signOut = async () => unwrap(await client.signOut());
