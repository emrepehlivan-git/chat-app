"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { api } from "@/lib/api-client";
import { queryKeys } from "@/lib/chat-cache";
import type { PublicUser } from "@/lib/types";
import { useChatStore } from "@/stores/chat-store";
import { Avatar } from "./avatar";
import { ModalDialog } from "./modal-dialog";

export function NewChatDialog() {
  const open = useChatStore((s) => s.newChatOpen);
  const setOpen = useChatStore((s) => s.setNewChatOpen);

  return (
    <ModalDialog open={open} onClose={() => setOpen(false)} labelledBy="new-chat-title">
      {/* Her açılışta form durumu sıfırlansın. */}
      {open && <NewChatForm onClose={() => setOpen(false)} />}
    </ModalDialog>
  );
}

function NewChatForm({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Map<string, PublicUser>>(new Map());
  const [groupName, setGroupName] = useState("");

  const query = useDebouncedValue(search.trim(), 200);

  const users = useQuery({
    queryKey: queryKeys.users(query),
    queryFn: ({ signal }) => api.searchUsers(query, signal),
  });

  const isGroup = selected.size > 1;

  const create = useMutation({
    mutationFn: () => {
      const ids = [...selected.keys()];
      return isGroup ? api.createGroup(groupName, ids) : api.createDirect(ids[0]);
    },
    onSuccess: async ({ id }) => {
      await client.invalidateQueries({ queryKey: queryKeys.conversations });
      onClose();
      router.push(`/chat/${id}`);
    },
  });

  const toggle = (user: PublicUser) => {
    setSelected((current) => {
      const next = new Map(current);
      if (!next.delete(user.id)) next.set(user.id, user);
      return next;
    });
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (selected.size > 0) create.mutate();
  };

  return (
    <form className="dialog__form" onSubmit={onSubmit}>
      <div className="dialog__head">
        <h2 className="dialog__title" id="new-chat-title">
          Yeni sohbet
        </h2>
        <button type="button" className="icon-btn" aria-label="Pencereyi kapat" onClick={onClose}>
          <X size={20} aria-hidden="true" />
        </button>
      </div>

      <label className="field">
        <span className="field__label">Kişi arayın</span>
        <input
          className="input"
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Ad veya kullanıcı adı"
          autoFocus
        />
      </label>

      <div className="people">
        {users.isPending && <p className="muted">Kişiler aranıyor…</p>}
        {users.isError && <p className="form-error">Kişiler yüklenemedi.</p>}
        {users.data?.length === 0 && (
          <p className="muted">{query ? "Bu aramayla eşleşen kişi yok." : "Ad veya kullanıcı adıyla arayın."}</p>
        )}
        {users.data?.map((user) => (
          <label className="person" key={user.id}>
            <input type="checkbox" checked={selected.has(user.id)} onChange={() => toggle(user)} />
            <Avatar name={user.displayName} small />
            <span className="person__text">
              <span className="truncate" style={{ display: "block" }}>
                {user.displayName}
              </span>
              <span className="muted small">@{user.username}</span>
            </span>
          </label>
        ))}
      </div>

      {isGroup && (
        <label className="field">
          <span className="field__label">Grup adı</span>
          <input
            className="input"
            value={groupName}
            onChange={(e) => setGroupName(e.target.value)}
            maxLength={64}
            required
          />
        </label>
      )}

      {create.error && (
        <p className="form-error" role="alert">
          {create.error.message}
        </p>
      )}

      <button className="btn btn--primary btn--block" disabled={selected.size === 0 || create.isPending}>
        {isGroup ? `${selected.size} kişiyle grup oluştur` : "Sohbet başlat"}
      </button>
    </form>
  );
}
