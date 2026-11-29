"use client";

import { skipToken, useQuery } from "@tanstack/react-query";
import { useParams, useRouter } from "next/navigation";
import { createContext, useContext, useEffect } from "react";
import { useChatSocket } from "@/hooks/use-chat-socket";
import { queryKeys } from "@/lib/chat-cache";
import { fetchConversations } from "@/lib/e2e/session";
import { OPEN_CONVERSATION_EVENT } from "@/lib/notifications";
import type { PublicUser } from "@/lib/types";
import { E2EGate } from "./e2e-gate";
import { NewChatDialog } from "./new-chat-dialog";
import { ProfileDialog } from "./profile-dialog";
import { SettingsDialog } from "./settings-dialog";
import { Sidebar } from "./sidebar";
import { t } from "@/lib/i18n";

const MeContext = createContext<PublicUser | null>(null);
const AdminContext = createContext(false);

/** Whether the signed-in user is a moderator. Only decides whether to show the link; the server checks again. */
export const useIsAdmin = () => useContext(AdminContext);

export function useMe() {
  const me = useContext(MeContext);
  if (!me) throw new Error("useMe can only be used inside ChatShell.");
  return me;
}

export function ChatShell({
  me: initialMe,
  isAdmin = false,
  children,
}: {
  me: PublicUser;
  isAdmin?: boolean;
  children: React.ReactNode;
}) {
  // Starts from the server value; changes from the cache (socket or save response) when the profile is updated.
  const { data: me = initialMe } = useQuery<PublicUser>({
    queryKey: queryKeys.me,
    queryFn: skipToken, // Never refetched from the server.
    initialData: initialMe,
  });

  return (
    <MeContext.Provider value={me}>
      <AdminContext.Provider value={isAdmin}>
        <E2EGate user={me}>
          <ChatApp myId={me.id}>{children}</ChatApp>
        </E2EGate>
      </AdminContext.Provider>
    </MeContext.Provider>
  );
}

/** Loads after the encryption key is unlocked, so sockets and queries never see undecryptable data. */
function ChatApp({ myId, children }: { myId: string; children: React.ReactNode }) {
  useChatSocket(myId);
  useUnreadTitle();
  const params = useParams<{ id?: string }>();
  const router = useRouter();

  // Clicking a notification opens its conversation.
  useEffect(() => {
    const open = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (typeof id === "string") router.push(`/chat/${id}`);
    };
    window.addEventListener(OPEN_CONVERSATION_EVENT, open);
    return () => window.removeEventListener(OPEN_CONVERSATION_EVENT, open);
  }, [router]);

  return (
    <>
      <div className="app" data-view={params.id ? "conversation" : "list"}>
        <Sidebar activeId={params.id} />
        {children}
      </div>
      <NewChatDialog />
      <ProfileDialog />
      <SettingsDialog />
    </>
  );
}

const BASE_TITLE = t.app.name;

/** Unread count in the tab title: "(3) <app name>". */
function useUnreadTitle() {
  const { data } = useQuery({ queryKey: queryKeys.conversations, queryFn: fetchConversations });
  const unread = data?.reduce((sum, c) => sum + c.unreadCount, 0) ?? 0;
  useEffect(() => {
    document.title = unread > 0 ? `(${unread > 99 ? "99+" : unread}) ${BASE_TITLE}` : BASE_TITLE;
    return () => {
      document.title = BASE_TITLE;
    };
  }, [unread]);
}
