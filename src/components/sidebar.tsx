"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { LogOut, Search, Settings, SquarePen } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { signOut } from "@/lib/auth-client";
import { queryKeys } from "@/lib/chat-cache";
import { closeSession, fetchConversations } from "@/lib/e2e/session";
import { conversationTitle, formatListTime, messagePreview, otherMember } from "@/lib/format";
import { dropPushSubscription } from "@/lib/notifications";
import { conversationMatches } from "@/lib/search";
import type { ConversationSummary } from "@/lib/types";
import { useChatStore } from "@/stores/chat-store";
import { Avatar } from "./avatar";
import { useMe } from "./chat-shell";
import { Highlight } from "./highlight";
import { t } from "@/lib/i18n";

export function Sidebar({ activeId }: { activeId?: string }) {
  const me = useMe();
  const connection = useChatStore((s) => s.connection);
  const setNewChatOpen = useChatStore((s) => s.setNewChatOpen);
  const setProfileOpen = useChatStore((s) => s.setProfileOpen);
  const setSettingsOpen = useChatStore((s) => s.setSettingsOpen);
  const [search, setSearch] = useState("");
  const term = search.trim().normalize("NFC");

  const { data: conversations, isPending, isError, refetch } = useQuery({
    queryKey: queryKeys.conversations,
    queryFn: fetchConversations,
  });

  const visible = useMemo(
    () => conversations?.filter((c) => conversationMatches(c, me.id, term)),
    [conversations, me.id, term],
  );

  const logout = useMutation({
    mutationFn: async () => {
      // Before the session ends: the server-side subscription is tied to this session, and the browser's must not stay on this device.
      await dropPushSubscription();
      await signOut();
      await closeSession(me.id);
    },
    // A full page navigation also resets the cache and the socket.
    onSuccess: () => window.location.assign("/login"),
  });

  return (
    <aside className="sidebar" aria-label={t.sidebar.label}>
      <div className="sidebar__head">
        <span className="brand">{t.app.name}</span>
        <button
          className="icon-btn"
          aria-label={t.sidebar.newChat}
          title={t.sidebar.newChatShort}
          onClick={() => setNewChatOpen(true)}
        >
          <SquarePen size={20} aria-hidden="true" />
        </button>
      </div>

      {connection === "disconnected" && (
        <div className="conn-banner" role="status">
          {t.sidebar.reconnecting}
        </div>
      )}

      {Boolean(conversations?.length) && (
        <div className="sidebar__search" role="search">
          <Search className="sidebar__search-icon" size={16} aria-hidden="true" />
          <input
            className="input input--sm sidebar__search-input"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setSearch("");
            }}
            placeholder={t.sidebar.search}
            aria-label={t.sidebar.search}
            maxLength={100}
          />
        </div>
      )}

      <nav className="sidebar__list">
        {isPending && <p className="sidebar__empty">{t.sidebar.loading}</p>}
        {isError && (
          <p className="sidebar__empty">
            {t.sidebar.loadFailed}{" "}
            <button className="text-btn" onClick={() => refetch()}>
              {t.common.retryPlease}
            </button>
          </p>
        )}
        {conversations?.length === 0 && (
          <p className="sidebar__empty">{t.sidebar.empty}</p>
        )}
        {term && visible?.length === 0 && (
          <p className="sidebar__empty" role="status">
            {t.sidebar.noMatch}
          </p>
        )}
        {visible?.map((conversation) => (
          <ConversationRow
            key={conversation.id}
            conversation={conversation}
            active={conversation.id === activeId}
            term={term}
          />
        ))}
      </nav>

      <div className="sidebar__foot">
        <button
          className="sidebar__me"
          aria-label={t.sidebar.editProfile(me.displayName)}
          title={t.sidebar.editProfileShort}
          onClick={() => setProfileOpen(true)}
        >
          <Avatar name={me.displayName} small />
          <span className="sidebar__me-text">
            <span className="truncate">{me.displayName}</span>
            <span className="muted small truncate">@{me.username}</span>
          </span>
        </button>
        <button
          className="icon-btn"
          aria-label={t.sidebar.settings}
          title={t.sidebar.settings}
          onClick={() => setSettingsOpen(true)}
        >
          <Settings size={20} aria-hidden="true" />
        </button>
        <button
          className="icon-btn"
          aria-label={t.sidebar.signOut}
          title={t.sidebar.signOut}
          disabled={logout.isPending}
          onClick={() => logout.mutate()}
        >
          <LogOut size={20} aria-hidden="true" />
        </button>
      </div>
    </aside>
  );
}

function ConversationRow({
  conversation,
  active,
  term,
}: {
  conversation: ConversationSummary;
  active: boolean;
  term: string;
}) {
  const me = useMe();
  const other = conversation.type === "direct" ? otherMember(conversation, me.id) : undefined;
  const online = useChatStore((s) => (other ? s.onlineUserIds.has(other.id) : false));
  const isTyping = useChatStore((s) => (s.typing[conversation.id]?.length ?? 0) > 0);

  const title = conversationTitle(conversation, me.id);
  const last = conversation.lastMessage;
  const unread = conversation.unreadCount;

  let preview: string = t.sidebar.noMessages;
  if (isTyping) {
    preview = t.sidebar.typing;
  } else if (last) {
    const sender = conversation.members.find((m) => m.id === last.senderId);
    const prefix =
      last.senderId === me.id
        ? t.sidebar.youPrefix
        : conversation.type === "group" && sender
          ? `${sender.displayName}: `
          : "";
    preview = prefix + messagePreview(last);
  }

  return (
    <Link
      className={`conv${unread > 0 ? " conv--unread" : ""}`}
      href={`/chat/${conversation.id}`}
      aria-current={active ? "page" : undefined}
    >
      <Avatar name={title} online={online} />
      <span className="conv__body">
        <span className="conv__row">
          <span className="conv__name truncate">
            <Highlight text={title} term={term} />
          </span>
          {last && <span className="conv__time">{formatListTime(last.createdAt)}</span>}
        </span>
        <span className="conv__row">
          <span className="conv__preview truncate">{preview}</span>
          {unread > 0 && (
            <span className="badge" aria-label={t.sidebar.unread(unread)}>
              {unread > 99 ? "99+" : unread}
            </span>
          )}
        </span>
      </span>
    </Link>
  );
}
