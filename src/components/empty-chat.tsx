"use client";

import { MessagesSquare } from "lucide-react";
import { useChatStore } from "@/stores/chat-store";

export function EmptyChat() {
  const setNewChatOpen = useChatStore((s) => s.setNewChatOpen);
  return (
    <section className="pane">
      <div className="pane__notice">
        <span className="empty__mark">
          <MessagesSquare size={32} aria-hidden="true" />
        </span>
        <h1 className="empty__title">Sohbet seçilmedi</h1>
        <p className="muted">Listeden bir sohbet seçin veya yeni bir sohbet başlatın.</p>
        <button className="btn btn--primary" onClick={() => setNewChatOpen(true)}>
          Sohbet başlat
        </button>
      </div>
    </section>
  );
}
