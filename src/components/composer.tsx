"use client";

import { Check, Paperclip, Pencil, Reply, SendHorizontal, X } from "lucide-react";
import { type ClipboardEvent, type FormEvent, type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { getSocket } from "@/lib/socket-client";
import type { ChatMessage, ReplyRef } from "@/lib/types";
import { MESSAGE_MAX_LENGTH } from "@/lib/validation";
import { useChatStore } from "@/stores/chat-store";
import { AttachmentChip } from "./message-attachments";
import { t } from "@/lib/i18n";

const TYPING_THROTTLE_MS = 2000;
const TYPING_IDLE_MS = 3000;
const NO_FILES: File[] = [];

export function Composer({
  conversationId,
  blocked,
  onSend,
  onEdit,
  memberName,
}: {
  conversationId: string;
  /** While there is an encryption key problem the user can type but not send. */
  blocked?: boolean;
  onSend: (body: string, files: File[], replyTo?: ReplyRef) => void;
  /** Returns an error message, or null on success. */
  onEdit: (message: ChatMessage, text: string) => Promise<string | null>;
  memberName: (userId: string) => string;
}) {
  const value = useChatStore((s) => s.drafts[conversationId] ?? "");
  const files = useChatStore((s) => s.draftFiles[conversationId] ?? NO_FILES);
  const fileError = useChatStore((s) => s.draftFileErrors[conversationId]);
  const setDraft = useChatStore((s) => s.setDraft);
  const addDraftFiles = useChatStore((s) => s.addDraftFiles);
  const removeDraftFile = useChatStore((s) => s.removeDraftFile);
  const clearDraftFiles = useChatStore((s) => s.clearDraftFiles);
  const replying = useChatStore((s) => s.replying[conversationId]);
  const editing = useChatStore((s) => s.editing[conversationId]);
  const cancelReply = useChatStore((s) => s.cancelReply);
  const endEdit = useChatStore((s) => s.endEdit);
  // The error belongs to one edit session; starting another reply or edit hides it without an effect.
  const [editFailure, setEditFailure] = useState<{ messageId: number; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const lastTypingSent = useRef(0);
  const idleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const stopTyping = () => {
    clearTimeout(idleTimer.current);
    if (lastTypingSent.current !== 0) {
      lastTypingSent.current = 0;
      getSocket().emit("typing", { conversationId, isTyping: false });
    }
  };

  // Leaving the conversation must not leave "typing" stuck on the other side.
  const stopTypingRef = useRef(stopTyping);
  useLayoutEffect(() => {
    stopTypingRef.current = stopTyping;
  });
  useEffect(() => () => stopTypingRef.current(), []);

  useEffect(() => {
    // On touch screens autofocus opens the keyboard and scrolls the page.
    if (window.matchMedia("(hover: hover)").matches) inputRef.current?.focus();
  }, [conversationId]);

  // Move to the input when a reply or edit starts.
  const editingId = editing?.message.id;
  const editError = editFailure && editFailure.messageId === editingId ? editFailure.text : null;
  useEffect(() => {
    if (!replying && editingId === undefined) return;
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }, [replying, editingId]);

  const onChange = (next: string) => {
    setDraft(conversationId, next);
    setEditFailure(null);
    if (!next.trim()) return stopTyping();

    const now = Date.now();
    if (now - lastTypingSent.current > TYPING_THROTTLE_MS) {
      lastTypingSent.current = now;
      getSocket().emit("typing", { conversationId, isTyping: true });
    }
    clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(stopTyping, TYPING_IDLE_MS);
  };

  const canEdit =
    Boolean(editing) &&
    !blocked &&
    !saving &&
    (Boolean(value.trim()) || (editing?.message.attachments.length ?? 0) > 0);
  const canSend = editing ? canEdit : (Boolean(value.trim()) || files.length > 0) && !blocked;

  const saveEdit = async () => {
    if (!editing || !canEdit) return;
    const text = value.trim();
    stopTyping();
    if (text === editing.message.body) return endEdit(conversationId);
    setSaving(true);
    const error = await onEdit(editing.message, text);
    setSaving(false);
    if (error) return setEditFailure({ messageId: editing.message.id, text: error });
    endEdit(conversationId);
    inputRef.current?.focus();
  };

  const cancel = () => {
    if (editing) endEdit(conversationId);
    else if (replying) cancelReply(conversationId);
    setEditFailure(null);
  };

  const submit = () => {
    if (editing) return void saveEdit();
    if (!canSend) return;
    onSend(value.trim(), files, replying);
    setDraft(conversationId, "");
    clearDraftFiles(conversationId);
    cancelReply(conversationId);
    stopTyping();
    inputRef.current?.focus();
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    submit();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    } else if (event.key === "Escape" && (editing || replying)) {
      event.preventDefault();
      cancel();
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    // Attachments cannot change while editing; pasted files are ignored.
    if (editing) return;
    const pasted = [...event.clipboardData.files];
    if (pasted.length === 0) return;
    event.preventDefault();
    addDraftFiles(conversationId, pasted);
  };

  return (
    <form className="composer" onSubmit={onSubmit}>
      {(editing || replying) && (
        <div className="composer__context">
          {editing ? (
            <Pencil size={16} aria-hidden="true" />
          ) : (
            <Reply size={16} aria-hidden="true" />
          )}
          <div className="composer__context-text">
            <span className="composer__context-title">
              {editing ? t.composer.editing : t.composer.replyingTo(memberName(replying!.senderId))}
            </span>
            <span className="muted small truncate">{editing ? editing.message.body : replying!.preview}</span>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label={editing ? t.composer.cancelEdit : t.composer.cancelReply}
            onClick={cancel}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
      )}
      {(fileError || editError) && (
        <p className="composer__error form-error" role="alert">
          {editError ?? fileError}
        </p>
      )}
      {!editing && files.length > 0 && (
        <div className="composer__files">
          {files.map((file, index) => (
            <AttachmentChip
              // The same file can be picked twice; the name alone is not unique.
              key={`${file.name}:${file.lastModified}:${index}`}
              attachment={file}
              onRemove={() => removeDraftFile(conversationId, index)}
            />
          ))}
        </div>
      )}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          addDraftFiles(conversationId, [...(e.target.files ?? [])]);
          // Allow removing and re-picking the same file.
          e.target.value = "";
        }}
      />
      <div className="composer__bar">
        <button
          type="button"
          className="icon-btn"
          aria-label={t.composer.attach}
          title={t.composer.attach}
          disabled={Boolean(editing)}
          onClick={() => fileInputRef.current?.click()}
        >
          <Paperclip size={20} aria-hidden="true" />
        </button>
        <textarea
          className="composer__input"
          ref={inputRef}
          rows={1}
          value={value}
          maxLength={MESSAGE_MAX_LENGTH}
          placeholder={files.length > 0 ? t.composer.captionPlaceholder : t.composer.messagePlaceholder}
          aria-label={t.composer.message}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
        />
        <button
          className="icon-btn icon-btn--primary"
          aria-label={editing ? t.composer.saveEdit : t.composer.send}
          disabled={!canSend}
        >
          {editing ? <Check size={20} aria-hidden="true" /> : <SendHorizontal size={20} aria-hidden="true" />}
        </button>
      </div>
    </form>
  );
}
