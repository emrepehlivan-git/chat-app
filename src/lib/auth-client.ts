import { createAuthClient } from "better-auth/client";
import { usernameClient } from "better-auth/client/plugins";

const client = createAuthClient({ plugins: [usernameClient()] });

// Better Auth'un kendi hataları İngilizce gelir; kancalarımızın ürettiği mesajlar zaten Türkçedir.
const MESSAGES: Record<string, string> = {
  INVALID_USERNAME_OR_PASSWORD: "Kullanıcı adı veya şifre hatalı.",
  USERNAME_IS_ALREADY_TAKEN: "Bu kullanıcı adı alınmış.",
};

type AuthResult = { error: { code?: string; message?: string; status: number } | null };

function unwrap({ error }: AuthResult) {
  if (!error) return;
  if (error.code && MESSAGES[error.code]) throw new Error(MESSAGES[error.code]);
  if (error.status === 429 && !error.code) throw new Error("Çok fazla deneme yapıldı. Biraz sonra tekrar deneyin.");
  throw new Error(error.message ?? "Bir sorun oluştu. Tekrar deneyin.");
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
  // E-postayı sunucu kullanıcı adından üretir (src/lib/better-auth.ts).
  unwrap(await client.signUp.email({ ...body, name: displayName, email: "" }));

export const signOut = async () => unwrap(await client.signOut());
