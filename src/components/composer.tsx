"use client";

import { Paperclip, SendHorizontal } from "lucide-react";
import { type ClipboardEvent, type FormEvent, type KeyboardEvent, useEffect, useRef } from "react";
import { getSocket } from "@/lib/socket-client";
import { MESSAGE_MAX_LENGTH } from "@/lib/validation";
import { useChatStore } from "@/stores/chat-store";
import { AttachmentChip } from "./message-attachments";

const TYPING_THROTTLE_MS = 2000;
const TYPING_IDLE_MS = 3000;
const NO_FILES: File[] = [];

export function Composer({
  conversationId,
  blocked,
  onSend,
}: {
  conversationId: string;
  /** Şifreleme anahtarı sorunu varken yazılabilir ama gönderilemez. */
  blocked?: boolean;
  onSend: (body: string, files: File[]) => void;
}) {
  const value = useChatStore((s) => s.drafts[conversationId] ?? "");
  const files = useChatStore((s) => s.draftFiles[conversationId] ?? NO_FILES);
  const fileError = useChatStore((s) => s.draftFileErrors[conversationId]);
  const setDraft = useChatStore((s) => s.setDraft);
  const addDraftFiles = useChatStore((s) => s.addDraftFiles);
  const removeDraftFile = useChatStore((s) => s.removeDraftFile);
  const clearDraftFiles = useChatStore((s) => s.clearDraftFiles);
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

  // Sohbetten ayrılınca karşı tarafta "yazıyor" takılı kalmasın.
  const stopTypingRef = useRef(stopTyping);
  stopTypingRef.current = stopTyping;
  useEffect(() => () => stopTypingRef.current(), []);

  useEffect(() => {
    // Dokunmatik ekranda otomatik odak klavyeyi açıp ekranı kaydırır.
    if (window.matchMedia("(hover: hover)").matches) inputRef.current?.focus();
  }, [conversationId]);

  const onChange = (next: string) => {
    setDraft(conversationId, next);
    if (!next.trim()) return stopTyping();

    const now = Date.now();
    if (now - lastTypingSent.current > TYPING_THROTTLE_MS) {
      lastTypingSent.current = now;
      getSocket().emit("typing", { conversationId, isTyping: true });
    }
    clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(stopTyping, TYPING_IDLE_MS);
  };

  const canSend = (Boolean(value.trim()) || files.length > 0) && !blocked;

  const submit = () => {
    if (!canSend) return;
    onSend(value.trim(), files);
    setDraft(conversationId, "");
    clearDraftFiles(conversationId);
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
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = [...event.clipboardData.files];
    if (pasted.length === 0) return;
    event.preventDefault();
    addDraftFiles(conversationId, pasted);
  };

  return (
    <form className="composer" onSubmit={onSubmit}>
      {fileError && (
        <p className="composer__error form-error" role="alert">
          {fileError}
        </p>
      )}
      {files.length > 0 && (
        <div className="composer__files">
          {files.map((file, index) => (
            <AttachmentChip
              // Aynı dosya iki kez seçilebilir; ad tek başına benzersiz değildir.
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
          // Aynı dosya kaldırılıp yeniden seçilebilsin.
          e.target.value = "";
        }}
      />
      <div className="composer__bar">
        <button
          type="button"
          className="icon-btn"
          aria-label="Dosya veya görsel ekle"
          title="Dosya veya görsel ekle"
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
          placeholder={files.length > 0 ? "Açıklama ekleyin" : "Mesaj yazın"}
          aria-label="Mesaj"
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
        />
        <button className="icon-btn icon-btn--primary" aria-label="Mesajı gönder" disabled={!canSend}>
          <SendHorizontal size={20} aria-hidden="true" />
        </button>
      </div>
    </form>
  );
}
