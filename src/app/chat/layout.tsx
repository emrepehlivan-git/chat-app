import { redirect } from "next/navigation";
import { ChatShell } from "@/components/chat-shell";
import { getCurrentUser } from "@/lib/auth";
import { isAdmin } from "@/server/account-service";

export default async function ChatLayout({ children }: { children: React.ReactNode }) {
  const me = await getCurrentUser();
  if (!me) redirect("/login");
  return (
    <ChatShell me={me} isAdmin={await isAdmin(me.id)}>
      {children}
    </ChatShell>
  );
}
