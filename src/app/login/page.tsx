import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth-form";
import { getCurrentUser } from "@/lib/auth";

export const metadata = { title: "Giriş yap · Sohbet" };

export default async function LoginPage() {
  if (await getCurrentUser()) redirect("/chat");
  return <AuthForm mode="login" />;
}
