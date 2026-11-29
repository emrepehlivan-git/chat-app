import { notFound, redirect } from "next/navigation";
import { AdminReports } from "@/components/admin-reports";
import { getCurrentUser } from "@/lib/auth";
import { t } from "@/lib/i18n";
import { isAdmin } from "@/server/account-service";

export const metadata = { title: t.admin.pageTitle };

/** Moderation. Non-moderators get a plain 404, so the page is not advertised. */
export default async function AdminPage() {
  const me = await getCurrentUser();
  if (!me) redirect("/login");
  if (!(await isAdmin(me.id))) notFound();
  return <AdminReports />;
}
