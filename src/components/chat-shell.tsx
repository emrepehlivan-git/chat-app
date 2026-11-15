"use client";

import { skipToken, useQuery } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { createContext, useContext } from "react";
import { useChatSocket } from "@/hooks/use-chat-socket";
import { queryKeys } from "@/lib/chat-cache";
import type { PublicUser } from "@/lib/types";
import { E2EGate } from "./e2e-gate";
import { NewChatDialog } from "./new-chat-dialog";
import { ProfileDialog } from "./profile-dialog";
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
  const params = useParams<{ id?: string }>();

  return (
    <>
      <div className="app" data-view={params.id ? "conversation" : "list"}>
        <Sidebar activeId={params.id} />
        {children}
      </div>
      <NewChatDialog />
      <ProfileDialog />
    </>
  );
}
