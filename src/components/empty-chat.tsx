"use client";

import { MessagesSquare } from "lucide-react";
import { useChatStore } from "@/stores/chat-store";
import { t } from "@/lib/i18n";

export function EmptyChat() {
  const setNewChatOpen = useChatStore((s) => s.setNewChatOpen);
  return (
    <section className="pane">
      <div className="pane__notice">
        <span className="empty__mark">
          <MessagesSquare size={32} aria-hidden="true" />
        </span>
        <h1 className="empty__title">{t.emptyChat.title}</h1>
        <p className="muted">{t.emptyChat.body}</p>
        <button className="btn btn--primary" onClick={() => setNewChatOpen(true)}>
          {t.emptyChat.start}
        </button>
      </div>
    </section>
  );
}
