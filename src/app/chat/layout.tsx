import { redirect } from "next/navigation";
import { ChatShell } from "@/components/chat-shell";
import { getCurrentUser } from "@/lib/auth";

export default async function ChatLayout({ children }: { children: React.ReactNode }) {
  const me = await getCurrentUser();
  if (!me) redirect("/login");
  return <ChatShell me={me}>{children}</ChatShell>;
}
