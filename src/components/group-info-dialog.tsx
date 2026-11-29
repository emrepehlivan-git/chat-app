"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Flag, LogOut, ShieldCheck, ShieldOff, UserMinus, UserPlus, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { api } from "@/lib/api-client";
import { applyConversationRemoved, queryKeys } from "@/lib/chat-cache";
import type { ConversationMember, ConversationSummary, PublicUser } from "@/lib/types";
import { GROUP_MEMBER_MAX, groupNameSchema } from "@/lib/validation";
import { type ActionMenuItem, ActionMenu } from "./action-menu";
import { Avatar } from "./avatar";
import { type ConfirmRequest, ConfirmDialog } from "./confirm-dialog";
import { ModalDialog } from "./modal-dialog";

export function GroupInfoDialog({
  conversation,
  myId,
  open,
  onClose,
  onReport,
}: {
  conversation: ConversationSummary;
  myId: string;
  open: boolean;
  onClose: () => void;
  onReport: (user: PublicUser) => void;
}) {
  return (
    <ModalDialog open={open} onClose={onClose} labelledBy="group-info-title" tall>
      {open && <GroupInfo conversation={conversation} myId={myId} onClose={onClose} onReport={onReport} />}
    </ModalDialog>
  );
}

function GroupInfo({
  conversation,
  myId,
  onClose,
  onReport,
}: {
  conversation: ConversationSummary;
  myId: string;
  onClose: () => void;
  onReport: (user: PublicUser) => void;
}) {
  const client = useQueryClient();
  const router = useRouter();
  const isAdmin = conversation.members.find((m) => m.id === myId)?.role === "admin";
  const [adding, setAdding] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const refresh = () => client.invalidateQueries({ queryKey: queryKeys.conversations });

  const leave = () =>
    setConfirm({
      title: "Gruptan ayrılınsın mı?",
      body: "Grup listenizden kalkar ve yeni mesajları almazsınız. Tekrar katılmak için bir yöneticinin sizi eklemesi gerekir.",
      action: "Gruptan ayrıl",
      danger: true,
      onConfirm: async () => {
        await api.removeMember(conversation.id, myId);
        onClose();
        router.replace("/chat");
        applyConversationRemoved(client, conversation.id);
      },
    });

  const memberActions = (member: ConversationMember): ActionMenuItem[] => {
    if (member.id === myId) return [];
    const items: ActionMenuItem[] = [];
    if (isAdmin) {
      items.push(
        member.role === "admin"
          ? {
              label: "Yöneticilikten çıkar",
              icon: ShieldOff,
              onSelect: () =>
                setConfirm({
                  title: `${member.displayName} yöneticilikten çıkarılsın mı?`,
                  body: "Üye olarak kalır ama grubu yönetemez.",
                  action: "Yöneticilikten çıkar",
                  onConfirm: () => api.setMemberRole(conversation.id, member.id, "member").then(refresh),
                }),
            }
          : {
              label: "Yönetici yap",
              icon: ShieldCheck,
              onSelect: () =>
                setConfirm({
                  title: `${member.displayName} yönetici yapılsın mı?`,
                  body: "Yöneticiler üye ekleyip çıkarabilir, grubun adını değiştirebilir ve başka yönetici atayabilir.",
                  action: "Yönetici yap",
                  onConfirm: () => api.setMemberRole(conversation.id, member.id, "admin").then(refresh),
                }),
            },
        {
          label: "Gruptan çıkar",
          icon: UserMinus,
          danger: true,
          onSelect: () =>
            setConfirm({
              title: `${member.displayName} gruptan çıkarılsın mı?`,
              body: "Yeni mesajları almaz ve grup listesinden kalkar. Daha önce gördüğü mesajların kopyaları cihazından silinmez.",
              action: "Gruptan çıkar",
              danger: true,
              onConfirm: () => api.removeMember(conversation.id, member.id).then(refresh),
            }),
        },
      );
    }
    items.push({ label: "Şikâyet et", icon: Flag, onSelect: () => onReport(member) });
    return items;
  };

  return (
    <div className="dialog__form">
      <div className="dialog__head">
        <h2 className="dialog__title" id="group-info-title">
          Grup bilgisi
        </h2>
        <button type="button" className="icon-btn" aria-label="Pencereyi kapat" onClick={onClose}>
          <X size={20} aria-hidden="true" />
        </button>
      </div>

      <GroupName conversation={conversation} editable={isAdmin} />

      <section className="group__section" aria-labelledby="group-members-title">
        <div className="group__section-head">
          <h3 className="field__label" id="group-members-title">
            {conversation.members.length} üye
          </h3>
          {isAdmin && !adding && conversation.members.length < GROUP_MEMBER_MAX && (
            <button type="button" className="btn btn--secondary btn--sm" onClick={() => setAdding(true)}>
              <UserPlus size={16} aria-hidden="true" />
              Üye ekle
            </button>
          )}
        </div>

        {adding && <AddMembers conversation={conversation} onDone={() => setAdding(false)} />}

        <ul className="member-list">
          {conversation.members.map((member) => {
            const actions = memberActions(member);
            return (
              <li className="member-row" key={member.id}>
                <Avatar name={member.displayName} small />
                <span className="person__text">
                  <span className="truncate" style={{ display: "block" }}>
                    {member.id === myId ? "Siz" : member.displayName}
                  </span>
                  <span className="muted small">@{member.username}</span>
                </span>
                {member.role === "admin" && <span className="role-badge">Yönetici</span>}
                {actions.length > 0 && (
                  <ActionMenu
                    label={`${member.displayName} seçenekleri`}
                    items={actions}
                    buttonClassName={() => "icon-btn"}
                    iconSize={18}
                  />
                )}
              </li>
            );
          })}
        </ul>
      </section>

      <button type="button" className="btn btn--danger btn--block" onClick={leave}>
        <LogOut size={16} aria-hidden="true" />
        Gruptan ayrıl
      </button>

      <ConfirmDialog request={confirm} onClose={() => setConfirm(null)} />
    </div>
  );
}

function GroupName({ conversation, editable }: { conversation: ConversationSummary; editable: boolean }) {
  const client = useQueryClient();
  const [name, setName] = useState(conversation.name ?? "");
  const parsed = groupNameSchema.safeParse(name);
  const changed = parsed.success && parsed.data !== conversation.name;

  const save = useMutation({
    mutationFn: () => api.renameGroup(conversation.id, name),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.conversations }),
  });

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (changed && !save.isPending) save.mutate();
  };

  if (!editable) {
    return (
      <div className="profile__identity">
        <Avatar name={conversation.name ?? "Grup"} large />
        <div className="profile__identity-text">
          <div className="profile__name truncate">{conversation.name ?? "Grup"}</div>
          <div className="muted small">Grubun adını yalnızca yöneticiler değiştirebilir.</div>
        </div>
      </div>
    );
  }

  return (
    <form className="group__name" onSubmit={onSubmit}>
      <label className="field" style={{ flex: 1 }}>
        <span className="field__label">Grup adı</span>
        <input
          className="input"
          value={name}
          maxLength={64}
          onChange={(e) => {
            setName(e.target.value);
            if (save.isError || save.isSuccess) save.reset();
          }}
          aria-invalid={!parsed.success}
        />
        <span className={`field__hint${save.error || !parsed.success ? " field__hint--error" : ""}`} aria-live="polite">
          {!parsed.success ? parsed.error.issues[0].message : (save.error?.message ?? (save.isSuccess ? "Kaydedildi." : ""))}
        </span>
      </label>
      <button className="btn btn--secondary" disabled={!changed || save.isPending}>
        Kaydet
      </button>
    </form>
  );
}

function AddMembers({ conversation, onDone }: { conversation: ConversationSummary; onDone: () => void }) {
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Map<string, PublicUser>>(new Map());
  const query = useDebouncedValue(search.trim(), 200);
  const memberIds = new Set(conversation.members.map((m) => m.id));
  const room = GROUP_MEMBER_MAX - conversation.members.length;

  const users = useQuery({
    queryKey: queryKeys.users(query),
    queryFn: ({ signal }) => api.searchUsers(query, signal),
  });
  const candidates = users.data?.filter((user) => !memberIds.has(user.id));

  const add = useMutation({
    mutationFn: () => api.addMembers(conversation.id, [...selected.keys()]),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: queryKeys.conversations });
      await client.invalidateQueries({ queryKey: queryKeys.memberKeys(conversation.id) });
      onDone();
    },
  });

  const toggle = (user: PublicUser) =>
    setSelected((current) => {
      const next = new Map(current);
      if (!next.delete(user.id) && next.size < room) next.set(user.id, user);
      return next;
    });

  return (
    <div className="group__add">
      <input
        className="input"
        type="search"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Ad veya kullanıcı adı"
        aria-label="Eklenecek kişiyi arayın"
        autoFocus
      />
      <div className="people people--compact">
        {users.isPending && <p className="muted small">Kişiler aranıyor…</p>}
        {candidates?.length === 0 && (
          <p className="muted small">{query ? "Eklenebilecek kişi bulunamadı." : "Ad veya kullanıcı adıyla arayın."}</p>
        )}
        {candidates?.map((user) => (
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
      <p className="field__hint">Yeni üyeler, eklendikleri andan önceki mesajları göremez.</p>
      {add.error && (
        <p className="form-error" role="alert">
          {add.error.message}
        </p>
      )}
      <div className="group__add-actions">
        <button type="button" className="btn btn--secondary" onClick={onDone} disabled={add.isPending}>
          Vazgeç
        </button>
        <button
          type="button"
          className="btn btn--primary"
          disabled={selected.size === 0 || add.isPending}
          onClick={() => add.mutate()}
        >
          {selected.size > 0 ? `${selected.size} kişiyi ekle` : "Ekle"}
        </button>
      </div>
    </div>
  );
}
