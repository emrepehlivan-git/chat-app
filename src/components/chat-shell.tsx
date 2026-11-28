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

const MeContext = createContext<PublicUser | null>(null);

export function useMe() {
  const me = useContext(MeContext);
  if (!me) throw new Error("useMe yalnızca ChatShell içinde kullanılabilir.");
  return me;
}

export function ChatShell({ me: initialMe, children }: { me: PublicUser; children: React.ReactNode }) {
  // Sunucudan gelen değerle başlar; profil güncellenince önbellekten (socket veya kayıt yanıtı) değişir.
  const { data: me = initialMe } = useQuery<PublicUser>({
    queryKey: queryKeys.me,
    queryFn: skipToken, // Sunucudan yeniden istenmez.
    initialData: initialMe,
  });

  return (
    <MeContext.Provider value={me}>
      <E2EGate user={me}>
        <ChatApp myId={me.id}>{children}</ChatApp>
      </E2EGate>
    </MeContext.Provider>
  );
}

/** Şifreleme anahtarı açıldıktan sonra yüklenir; socket ve sorgular çözülemeyen veri görmez. */
function ChatApp({ myId, children }: { myId: string; children: React.ReactNode }) {
  useChatSocket(myId);
  useUnreadTitle();
  const params = useParams<{ id?: string }>();
  const router = useRouter();

  // Bildirime tıklanınca ilgili sohbet açılsın.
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

const BASE_TITLE = "Sohbet";

/** Sekme başlığında okunmamış mesaj sayısı: "(3) Sohbet". */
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
