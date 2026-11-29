import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth-form";
import { getCurrentUser } from "@/lib/auth";
import { t } from "@/lib/i18n";

export const metadata = { title: t.app.loginTitle };

export default async function LoginPage() {
  if (await getCurrentUser()) redirect("/chat");
  return <AuthForm mode="login" />;
}
