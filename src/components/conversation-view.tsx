"use client";

import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowLeft,
  Ban,
  Eraser,
  Flag,
  Forward,
  Info,
  Lock,
  LockKeyhole,
  LogOut,
  Search,
  ShieldCheck,
  Trash2,
  UserX,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type DragEvent, useEffect, useMemo, useRef, useState } from "react";
import { useMessageSearch } from "@/hooks/use-message-search";
import { useSendMessage } from "@/hooks/use-send-message";
import { api } from "@/lib/api-client";
import { applyConversationRemoved, applyReaction, queryKeys } from "@/lib/chat-cache";
import { dismissKeyNotice, fetchConversations, fetchMessages, loadMemberKeys } from "@/lib/e2e/session";
import { conversationTitle, formatDay, formatTime, isSameDay, messagePreview, otherMember } from "@/lib/format";
import { getSocket } from "@/lib/socket-client";
import type { ChatMessage, ConversationSummary, PublicUser, Reaction, ReplyRef } from "@/lib/types";
import { EDIT_WINDOW_MS, MESSAGE_PAGE_MAX, REPLY_PREVIEW_MAX, SEARCH_SCAN_LIMIT } from "@/lib/validation";
import { type PendingMessage, useChatStore } from "@/stores/chat-store";
import { Avatar } from "./avatar";
import { useMe } from "./chat-shell";
import { Composer } from "./composer";
import { DeleteMessageDialog } from "./delete-message-dialog";
import { ForwardDialog } from "./forward-dialog";
import { Highlight } from "./highlight";
import { ActionMenu, MessageMenu } from "./action-menu";
import { ClearConversationDialog, type ClearMode } from "./clear-conversation-dialog";
import { type ConfirmRequest, ConfirmDialog } from "./confirm-dialog";
import { GroupInfoDialog } from "./group-info-dialog";
import { ReportDialog, type ReportTarget } from "./report-dialog";
import { AttachmentChip, MessageAttachments } from "./message-attachments";
import { MessageSearchBar } from "./message-search-bar";
import { SecurityDialog } from "./security-dialog";
import { t } from "@/lib/i18n";

const EMPTY_PENDING: PendingMessage[] = [];
const EMPTY_TYPING: string[] = [];
const GROUP_WINDOW_MS = 5 * 60 * 1000;
const ACK_TIMEOUT_MS = 10_000;

const replyRefFor = (message: ChatMessage): ReplyRef => ({
  id: message.id,
  senderId: message.senderId,
  preview: messagePreview(message).slice(0, REPLY_PREVIEW_MAX),
});

function canEdit(message: ChatMessage, myId: string) {
  return (
    message.senderId === myId &&
    message.security === "encrypted" &&
    !message.forwarded &&
    Boolean(message.body) &&
    Date.now() - new Date(message.createdAt).getTime() < EDIT_WINDOW_MS
  );
}

export function ConversationView({ conversationId }: { conversationId: string }) {
  const me = useMe();
  const { data: conversations, isPending: listPending } = useQuery({
    queryKey: queryKeys.conversations,
    queryFn: fetchConversations,
  });
  const conversation = conversations?.find((c) => c.id === conversationId);

  // If the conversation is deleted on another device, do not stay on this screen.
  const router = useRouter();
  const shownId = useRef<string | null>(null);
  useEffect(() => {
    if (conversation) shownId.current = conversation.id;
    else if (shownId.current === conversationId) router.replace("/chat");
  }, [conversation, conversationId, router]);

  if (!conversation) {
    return (
      <section className="pane">
        <div className="pane__head">
          <Link className="icon-btn pane__back" href="/chat" aria-label={t.common.back}>
            <ArrowLeft size={20} aria-hidden="true" />
          </Link>
        </div>
        <div className="pane__notice">
          <p className="muted">{listPending ? t.thread.loadingConversation : t.thread.notFound}</p>
        </div>
      </section>
    );
  }

  return <Conversation conversation={conversation} myId={me.id} />;
}

function Conversation({ conversation, myId }: { conversation: ConversationSummary; myId: string }) {
  const conversationId = conversation.id;
  const title = conversationTitle(conversation, myId);
  const other = conversation.type === "direct" ? otherMember(conversation, myId) : undefined;
  const online = useChatStore((s) => (other ? s.onlineUserIds.has(other.id) : false));
  const pending = useChatStore((s) => s.pending[conversationId] ?? EMPTY_PENDING);
  const typingIds = useChatStore((s) => s.typing[conversationId] ?? EMPTY_TYPING);
  const { send, forward, retry, discard, edit } = useSendMessage(myId);
  const addDraftFiles = useChatStore((s) => s.addDraftFiles);
  const startReply = useChatStore((s) => s.startReply);
  const startEdit = useChatStore((s) => s.startEdit);
  const [groupInfoOpen, setGroupInfoOpen] = useState(false);
  const [reportTarget, setReportTarget] = useState<ReportTarget | null>(null);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [reactionError, setReactionError] = useState<string | null>(null);

  const blocks = useQuery({ queryKey: queryKeys.blocks, queryFn: api.blocks });
  const iBlocked = Boolean(other && blocks.data?.some((u) => u.id === other.id));
  const accountDeleted = conversation.type === "direct" && !other;
  const [forwarding, setForwarding] = useState<ChatMessage | null>(null);
  const [deleting, setDeleting] = useState<ChatMessage | null>(null);
  const [clearing, setClearing] = useState<ClearMode | null>(null);
  const [dragging, setDragging] = useState(false);

  const client = useQueryClient();
  const memberIds = conversation.members.map((m) => m.id).join(",");
  const memberKeys = useQuery({
    queryKey: queryKeys.memberKeys(conversationId),
    queryFn: () => loadMemberKeys(memberIds.split(",")),
  });
  const [securityOpen, setSecurityOpen] = useState(false);
  const keyStates = memberKeys.data;
  const changedKeys = keyStates?.filter((s) => s.keyChanged) ?? [];
  const missingKeys = keyStates?.filter((s) => s.status === "missing") ?? [];
  const allVerified = Boolean(keyStates?.length) && keyStates?.every((s) => s.status === "verified");

  // Search runs in the browser; while scanning, older messages are fetched in larger pages.
  const scanPagesRef = useRef(false);
  const messagesQuery = useInfiniteQuery({
    queryKey: queryKeys.messages(conversationId),
    queryFn: ({ pageParam, signal }) =>
      fetchMessages(conversationId, pageParam, signal, scanPagesRef.current ? MESSAGE_PAGE_MAX : undefined),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    staleTime: Infinity, // The socket keeps it fresh; invalidated on reconnect.
  });
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = messagesQuery;

  const messages = useMemo(
    () => (messagesQuery.data ? [...messagesQuery.data.pages].reverse().flatMap((p) => p.messages) : []),
    [messagesQuery.data],
  );

  // Read receipts: send only while the tab is visible and there are unread messages.
  const latestMessageId = messages.at(-1)?.id;
  const search = useMessageSearch(messages);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const matchSet = useMemo(() => new Set(search.matches), [search.matches]);
  const closeSearch = () => {
    search.close();
    searchButtonRef.current?.focus();
  };
  const myLastRead = conversation.members.find((m) => m.id === myId)?.lastReadMessageId ?? 0;
  useEffect(() => {
    if (!latestMessageId || latestMessageId <= myLastRead) return;
    const markRead = () => {
      if (document.visibilityState !== "visible") return;
      getSocket().emit("conversation:read", { conversationId, messageId: latestMessageId });
    };
    markRead();
    document.addEventListener("visibilitychange", markRead);
    return () => document.removeEventListener("visibilitychange", markRead);
  }, [conversationId, latestMessageId, myLastRead]);

  // Load older messages when scrolling up.
  const scrollerRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !hasNextPage) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && !isFetchingNextPage) fetchNextPage();
      },
      { root: scrollerRef.current, rootMargin: "300px 0px 0px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  // Inside column-reverse, scrollTop 0 is the bottom; it goes negative as you scroll up.
  const [awayFromBottom, setAwayFromBottom] = useState(false);
  const scrollToBottom = () => scrollerRef.current?.scrollTo({ top: 0 });

  // The search term may be in a message not loaded yet: fetch and decrypt older pages up to the limit.
  const wantsScan = Boolean(search.term) && hasNextPage && messages.length < SEARCH_SCAN_LIMIT;
  useEffect(() => {
    scanPagesRef.current = wantsScan;
    if (wantsScan && !isFetchingNextPage && !isFetchNextPageError) fetchNextPage();
  }, [wantsScan, isFetchingNextPage, isFetchNextPageError, fetchNextPage, messages.length]);

  // Scroll only when the selection changes; do not pull the user back while they browse manually.
  const activeMatchId = search.activeId;
  useEffect(() => {
    if (activeMatchId === null) return;
    scrollerRef.current
      ?.querySelector(`[data-message-id="${activeMatchId}"]`)
      ?.scrollIntoView({ block: "center" });
  }, [activeMatchId]);

  const handleSend = (body: string, attachments: File[], replyTo?: ReplyRef) => {
    void send(conversationId, { body, attachments, replyTo });
    scrollToBottom();
  };

  const react = async (message: ChatMessage, emoji: string | null) => {
    setReactionError(null);
    const result = await getSocket()
      .timeout(ACK_TIMEOUT_MS)
      .emitWithAck("message:react", { messageId: message.id, emoji })
      .catch(() => ({ ok: false as const, error: t.connection.failed }));
    if (result.ok) applyReaction(client, { conversationId, messageId: message.id, userId: myId, emoji });
    else setReactionError(result.error);
  };

  /** Scrolls to the replied-to message if it is loaded and briefly highlights it. */
  const jumpTo = (messageId: number) => {
    const element = scrollerRef.current?.querySelector<HTMLElement>(`[data-message-id="${messageId}"]`);
    if (!element) return;
    element.scrollIntoView({ block: "center", behavior: "smooth" });
    element.classList.add("msg--flash");
    setTimeout(() => element.classList.remove("msg--flash"), 1600);
  };

  const toggleBlock = (user: PublicUser) =>
    setConfirm(
      iBlocked
        ? {
            title: t.thread.unblockTitle(user.displayName),
            body: t.thread.unblockBody,
            action: t.thread.unblock,
            onConfirm: async () => {
              await api.unblock(user.id);
              await client.invalidateQueries({ queryKey: queryKeys.blocks });
            },
          }
        : {
            title: t.thread.blockTitle(user.displayName),
            body: t.thread.blockBody,
            action: t.thread.block,
            danger: true,
            onConfirm: async () => {
              await api.block(user.id);
              await client.invalidateQueries({ queryKey: queryKeys.blocks });
            },
          },
    );

  const router = useRouter();
  const leaveGroup = () =>
    setConfirm({
      title: t.thread.leaveTitle,
      body: t.thread.leaveBody,
      action: t.thread.leave,
      danger: true,
      onConfirm: async () => {
        await api.removeMember(conversationId, myId);
        router.replace("/chat");
        applyConversationRemoved(client, conversationId);
      },
    });

  const headerItems =
    conversation.type === "group"
      ? [
          { label: t.thread.groupInfo, icon: Info, onSelect: () => setGroupInfoOpen(true) },
          { label: t.thread.clearChat, icon: Eraser, onSelect: () => setClearing("clear") },
          { label: t.thread.leave, icon: LogOut, onSelect: leaveGroup, danger: true },
        ]
      : [
          ...(other
            ? [
                { label: iBlocked ? t.thread.unblock : t.thread.block, icon: UserX, onSelect: () => toggleBlock(other) },
                {
                  label: t.thread.report,
                  icon: Flag,
                  onSelect: () => setReportTarget({ user: other, conversationId }),
                  danger: true,
                },
              ]
            : []),
          { label: t.thread.clearChat, icon: Eraser, onSelect: () => setClearing("clear") },
          { label: t.thread.deleteChat, icon: Trash2, onSelect: () => setClearing("delete"), danger: true },
        ];

  const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files");
  const onDragOver = (event: DragEvent) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    setDragging(true);
  };
  const onDragLeave = (event: DragEvent) => {
    // Also fires while moving between children; close only when leaving the pane.
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
  };
  const onDrop = (event: DragEvent) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    setDragging(false);
    addDraftFiles(conversationId, [...event.dataTransfer.files]);
  };

  const othersReadUpTo = useMemo(() => {
    const others = conversation.members.filter((m) => m.id !== myId);
    return others.length > 0 ? Math.min(...others.map((m) => m.lastReadMessageId)) : 0;
  }, [conversation.members, myId]);

  const lastOwnId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].senderId === myId) return messages[i].id;
    }
    return null;
  }, [messages, myId]);

  const memberName = (id: string) =>
    id === myId ? t.thread.you : (conversation.members.find((m) => m.id === id)?.displayName ?? t.thread.formerMember);
  const typingText =
    typingIds.length === 0
      ? ""
      : typingIds.length === 1
        ? t.thread.typingOne(memberName(typingIds[0]))
        : t.thread.typingMany(typingIds.length);

  const status =
    conversation.type === "group"
      ? t.thread.members(conversation.members.length)
      : accountDeleted
        ? t.thread.accountDeleted
        : online && !iBlocked
          ? t.thread.online
          : t.thread.offline;

  return (
    <section
      className={`pane${dragging ? " pane--dragging" : ""}`}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <header className="pane__head">
        <Link className="icon-btn pane__back" href="/chat" aria-label={t.common.back}>
          <ArrowLeft size={20} aria-hidden="true" />
        </Link>
        <Avatar name={title} online={online && !iBlocked} small />
        {conversation.type === "group" ? (
          <button className="pane__heading pane__heading--button" onClick={() => setGroupInfoOpen(true)}>
            <h1 className="pane__title truncate">{title}</h1>
            <p className="muted small truncate">{status} · {t.thread.tapForInfo}</p>
          </button>
        ) : (
          <div className="pane__heading">
            <h1 className="pane__title truncate">{title}</h1>
            <p className="muted small truncate">{status}</p>
          </div>
        )}
        <button
          className="icon-btn"
          aria-label={t.thread.securityButton}
          title={t.thread.encrypted}
          onClick={() => setSecurityOpen(true)}
        >
          {allVerified ? (
            <ShieldCheck size={20} color="var(--online)" aria-hidden="true" />
          ) : (
            <LockKeyhole size={20} aria-hidden="true" />
          )}
        </button>
        <button
          className="icon-btn"
          ref={searchButtonRef}
          aria-label={t.thread.search}
          aria-expanded={search.open}
          title={t.thread.search}
          onClick={() => (search.open ? closeSearch() : search.openSearch())}
        >
          <Search size={20} aria-hidden="true" />
        </button>
        <ActionMenu
          label={t.thread.options}
          buttonClassName={() => "icon-btn"}
          items={headerItems}
        />
      </header>

      {search.open && (
        <MessageSearchBar
          search={search}
          scanning={wantsScan && !isFetchNextPageError}
          scanFailed={wantsScan && isFetchNextPageError}
          truncated={Boolean(hasNextPage) && !wantsScan}
          onClose={closeSearch}
        />
      )}

      <div
        className="thread"
        ref={scrollerRef}
        onScroll={(e) => setAwayFromBottom(e.currentTarget.scrollTop < -240)}
      >
        {awayFromBottom && (
          <button className="icon-btn jump" aria-label={t.thread.jumpToLatest} onClick={scrollToBottom}>
            <ArrowDown size={20} aria-hidden="true" />
          </button>
        )}
        <div className="thread__inner" role="log" aria-label={t.thread.messagesOf(title)} aria-live="polite">
          {hasNextPage && <div className="thread__sentinel" ref={sentinelRef} />}
          {isFetchingNextPage && <div className="thread__loading">{t.thread.loadingOlder}</div>}
          {messagesQuery.isPending && <div className="thread__loading">{t.thread.loadingMessages}</div>}
          {messagesQuery.isError && (
            <div className="thread__loading">
              {t.thread.loadFailed}{" "}
              <button className="text-btn" onClick={() => messagesQuery.refetch()}>
                {t.common.retryPlease}
              </button>
            </div>
          )}
          {messagesQuery.isSuccess && !hasNextPage && (
            <button className="thread__e2e" onClick={() => setSecurityOpen(true)}>
              <Lock size={14} aria-hidden="true" />
              {t.thread.e2eNotice}
            </button>
          )}

          {messages.map((message, index) => {
            const previous = messages[index - 1];
            const newDay = !previous || !isSameDay(previous.createdAt, message.createdAt);
            return (
              <div key={message.id} style={{ display: "contents" }}>
                {newDay && <div className="day">{formatDay(message.createdAt)}</div>}
                <MessageRow
                  message={message}
                  own={message.senderId === myId}
                  first={newDay || !continuesFrom(previous, message)}
                  last={!continuesFrom(message, messages[index + 1])}
                  senderName={conversation.type === "group" ? memberName(message.senderId) : null}
                  seen={message.id === lastOwnId && othersReadUpTo >= message.id}
                  term={matchSet.has(message.id) ? search.term : ""}
                  activeMatch={message.id === activeMatchId}
                  onForward={() => setForwarding(message)}
                  onDelete={() => setDeleting(message)}
                  onReply={() => startReply(conversationId, replyRefFor(message))}
                  onEdit={canEdit(message, myId) ? () => startEdit(message) : undefined}
                  onReact={(emoji) => void react(message, emoji)}
                  onJumpTo={jumpTo}
                  myId={myId}
                  memberName={memberName}
                />
              </div>
            );
          })}

          {pending.map((message) => (
            <div
              className={`msg msg--own msg--first msg--last${message.failed ? "" : " msg--pending"}`}
              key={message.clientId}
            >
              <div className="bubble">
                {message.forwarded && <ForwardedLabel />}
                {message.replyTo && <ReplyQuote reply={message.replyTo} memberName={memberName} />}
                {message.attachments.length > 0 && (
                  <div className="attachments">
                    {message.attachments.map((attachment, index) => (
                      <AttachmentChip key={index} attachment={attachment} />
                    ))}
                  </div>
                )}
                {message.body}
              </div>
              {message.failed ? (
                <div className="msg__meta">
                  <span className="msg__failed">{message.error}</span>
                  <button className="text-btn" onClick={() => void retry(message)}>
                    {t.thread.resend}
                  </button>
                  <button className="text-btn" onClick={() => discard(message)}>
                    {t.common.cancel}
                  </button>
                </div>
              ) : (
                <div className="msg__meta" role="status">
                  {message.progress !== undefined && message.progress < 1
                    ? t.thread.uploading(Math.round(message.progress * 100))
                    : t.thread.sending}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      <div className="typing" aria-live="polite">
        {typingText}
      </div>
      {changedKeys.map((state) => (
        <div className="key-banner" role="status" key={state.userId}>
          <span>{t.thread.keyChanged(memberName(state.userId))}</span>
          <button className="text-btn" onClick={() => setSecurityOpen(true)}>
            {t.thread.viewCode}
          </button>
          <button
            className="text-btn"
            onClick={async () => {
              await dismissKeyNotice(state.userId);
              await client.invalidateQueries({ queryKey: queryKeys.memberKeys() });
            }}
          >
            {t.common.ok}
          </button>
        </div>
      ))}
      {reactionError && (
        <div className="key-banner" role="alert">
          <span className="msg__failed">{reactionError}</span>
          <button className="text-btn" onClick={() => setReactionError(null)}>
            {t.common.ok}
          </button>
        </div>
      )}
      {iBlocked && other && (
        <div className="key-banner" role="status">
          <span>{t.thread.youBlocked}</span>
          <button className="text-btn" onClick={() => toggleBlock(other)}>
            {t.thread.unblock}
          </button>
        </div>
      )}
      {accountDeleted && (
        <div className="key-banner" role="status">
          {t.thread.accountDeletedBanner}
        </div>
      )}
      {missingKeys.length > 0 && (
        <div className="key-banner" role="status">
          {missingKeys.length === 1 ? memberName(missingKeys[0].userId) : t.thread.missingKeysMany(missingKeys.length)}
          {t.thread.missingKeysSuffix}
        </div>
      )}
      <Composer
        conversationId={conversationId}
        blocked={missingKeys.length > 0 || iBlocked || accountDeleted}
        onSend={handleSend}
        onEdit={edit}
        memberName={memberName}
      />
      <ForwardDialog message={forwarding} myId={myId} onForward={forward} onClose={() => setForwarding(null)} />
      <DeleteMessageDialog message={deleting} myId={myId} onClose={() => setDeleting(null)} />
      <ClearConversationDialog conversationId={conversationId} mode={clearing} onClose={() => setClearing(null)} />
      <ConfirmDialog request={confirm} onClose={() => setConfirm(null)} />
      <ReportDialog target={reportTarget} messages={messages} onClose={() => setReportTarget(null)} />
      {conversation.type === "group" && (
        <GroupInfoDialog
          conversation={conversation}
          myId={myId}
          open={groupInfoOpen}
          onClose={() => setGroupInfoOpen(false)}
          onReport={(user) => setReportTarget({ user, conversationId })}
        />
      )}
      <SecurityDialog
        open={securityOpen}
        onClose={() => setSecurityOpen(false)}
        conversation={conversation}
        states={keyStates}
      />
    </section>
  );
}

function continuesFrom(a: ChatMessage | undefined, b: ChatMessage | undefined) {
  if (!a || !b || a.senderId !== b.senderId || !isSameDay(a.createdAt, b.createdAt)) return false;
  return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() < GROUP_WINDOW_MS;
}

function ForwardedLabel() {
  return (
    <div className="bubble__forwarded">
      <Forward size={14} aria-hidden="true" />
      {t.thread.forwarded}
    </div>
  );
}

function ReplyQuote({ reply, memberName, onJump }: { reply: ReplyRef; memberName: (id: string) => string; onJump?: () => void }) {
  const content = (
    <>
      <span className="bubble__reply-name">{memberName(reply.senderId)}</span>
      <span className="bubble__reply-text">{reply.preview || t.thread.replyFallback}</span>
    </>
  );
  return onJump ? (
    <button type="button" className="bubble__reply" onClick={onJump} aria-label={t.thread.jumpToReply(reply.preview)}>
      {content}
    </button>
  ) : (
    <div className="bubble__reply">{content}</div>
  );
}

function ReactionBar({
  reactions,
  myId,
  memberName,
  onReact,
}: {
  reactions: Reaction[];
  myId: string;
  memberName: (id: string) => string;
  onReact: (emoji: string | null) => void;
}) {
  const groups = new Map<string, string[]>();
  for (const reaction of reactions) groups.set(reaction.emoji, [...(groups.get(reaction.emoji) ?? []), reaction.userId]);
  const mine = reactions.find((r) => r.userId === myId)?.emoji ?? null;
  return (
    <div className="reactions">
      {[...groups].map(([emoji, userIds]) => {
        const names = userIds.map(memberName).join(", ");
        const active = mine === emoji;
        return (
          <button
            key={emoji}
            type="button"
            className={`reaction${active ? " reaction--mine" : ""}`}
            title={names}
            aria-label={t.thread.reactionLabel(emoji, userIds.length, names, active)}
            aria-pressed={active}
            onClick={() => onReact(active ? null : emoji)}
          >
            <span aria-hidden="true">{emoji}</span>
            {userIds.length > 1 && <span className="reaction__count">{userIds.length}</span>}
          </button>
        );
      })}
    </div>
  );
}

function MessageRow({
  message,
  own,
  first,
  last,
  senderName,
  seen,
  term,
  activeMatch,
  onForward,
  onDelete,
  onReply,
  onEdit,
  onReact,
  onJumpTo,
  myId,
  memberName,
}: {
  message: ChatMessage;
  own: boolean;
  first: boolean;
  last: boolean;
  senderName: string | null;
  seen: boolean;
  term: string;
  activeMatch: boolean;
  onForward: () => void;
  onDelete: () => void;
  onReply: () => void;
  onEdit?: () => void;
  onReact: (emoji: string | null) => void;
  onJumpTo: (messageId: number) => void;
  myId: string;
  memberName: (id: string) => string;
}) {
  const { security } = message;
  const readable = security === "encrypted" || security === "legacy";
  const myReaction = message.reactions.find((r) => r.userId === myId)?.emoji ?? null;
  return (
    <div className={`msg${own ? " msg--own" : ""}${first ? " msg--first" : ""}${last ? " msg--last" : ""}`} data-message-id={message.id}>
      {first && !own && senderName && <div className="msg__sender">{senderName}</div>}
      <div className="msg__row">
        <div className={`bubble${readable ? "" : " bubble--failed"}`}>
          {security === "deleted" ? (
            <span className="bubble__deleted">
              <Ban size={14} aria-hidden="true" />
              {t.thread.deleted}
            </span>
          ) : security === "failed" ? (
            t.thread.failed
          ) : (
            <>
              {message.forwarded && <ForwardedLabel />}
              {message.replyTo && (
                <ReplyQuote
                  reply={message.replyTo}
                  memberName={memberName}
                  onJump={() => onJumpTo(message.replyTo!.id)}
                />
              )}
              {message.attachments.length > 0 && <MessageAttachments attachments={message.attachments} />}
              <Highlight text={message.body} term={term} active={activeMatch} />
            </>
          )}
        </div>
        <MessageMenu
          onReply={readable ? onReply : undefined}
          onEdit={onEdit}
          onForward={readable ? onForward : undefined}
          onDelete={onDelete}
          reaction={readable ? { current: myReaction, onPick: onReact } : undefined}
        />
      </div>
      {message.reactions.length > 0 && (
        <ReactionBar reactions={message.reactions} myId={myId} memberName={memberName} onReact={onReact} />
      )}
      {(last || seen || security === "failed" || message.edited) && (
        <div className="msg__meta">
          <span>
            <time dateTime={message.createdAt}>{formatTime(message.createdAt)}</time>
            {message.edited && t.thread.edited}
            {seen && t.thread.seen}
          </span>
        </div>
      )}
    </div>
  );
}
