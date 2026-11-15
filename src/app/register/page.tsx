import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth-form";
import { getCurrentUser } from "@/lib/auth";

export const metadata = { title: "Hesap oluştur · Sohbet" };

export default async function RegisterPage() {
  if (await getCurrentUser()) redirect("/chat");
  return <AuthForm mode="register" />;
}
