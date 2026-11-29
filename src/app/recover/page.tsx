import { redirect } from "next/navigation";
import { RecoverForm } from "@/components/recover-form";
import { getCurrentUser } from "@/lib/auth";
import { t } from "@/lib/i18n";

export const metadata = { title: t.recover.pageTitle };

export default async function RecoverPage() {
  if (await getCurrentUser()) redirect("/chat");
  return <RecoverForm />;
}
