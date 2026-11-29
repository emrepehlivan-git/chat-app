"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { type FormEvent, useState } from "react";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { ApiError, api } from "@/lib/api-client";
import { applyUserUpdate, queryKeys } from "@/lib/chat-cache";
import { resealForNewPassword } from "@/lib/e2e/setup";
import { displayNameSchema, passwordSchema, usernameSchema } from "@/lib/validation";
import { useChatStore } from "@/stores/chat-store";
import { Avatar } from "./avatar";
import { useMe } from "./chat-shell";
import { ModalDialog } from "./modal-dialog";
import { t } from "@/lib/i18n";

export function ProfileDialog() {
  const open = useChatStore((s) => s.profileOpen);
  const setOpen = useChatStore((s) => s.setProfileOpen);

  return (
    <ModalDialog open={open} onClose={() => setOpen(false)} labelledBy="profile-title" tall>
      {/* Reset the form state on every open. */}
      {open && <ProfileForm onClose={() => setOpen(false)} />}
    </ModalDialog>
  );
}

type Hint = { text: string; tone?: "ok" | "error" };

function FieldHint({ id, hint }: { id: string; hint: Hint | null }) {
  return (
    <span
      className={`field__hint${hint?.tone ? ` field__hint--${hint.tone}` : ""}`}
      id={id}
      aria-live="polite"
    >
      {hint?.text}
    </span>
  );
}

function ProfileForm({ onClose }: { onClose: () => void }) {
  const me = useMe();
  const client = useQueryClient();

  const [displayName, setDisplayName] = useState(me.displayName);
  const [username, setUsername] = useState(me.username);
  const [changingPassword, setChangingPassword] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [saved, setSaved] = useState(false);

  const parsedName = displayNameSchema.safeParse(displayName);
  const parsedUsername = usernameSchema.safeParse(username);
  const normalizedUsername = parsedUsername.success ? parsedUsername.data : null;
  const usernameChanged = normalizedUsername !== null && normalizedUsername !== me.username;
  const nameChanged = parsedName.success && parsedName.data !== me.displayName;

  // Uniqueness is checked while typing; the database constraint decides for certain on save.
  const debouncedUsername = useDebouncedValue(normalizedUsername, 300);
  const availability = useQuery({
    queryKey: queryKeys.usernameAvailable(debouncedUsername ?? ""),
    queryFn: ({ signal }) => api.usernameAvailable(debouncedUsername ?? "", signal),
    enabled: usernameChanged && debouncedUsername === normalizedUsername,
  });
  const checking = usernameChanged && (debouncedUsername !== normalizedUsername || availability.isFetching);
  const taken = usernameChanged && !checking && availability.data?.available === false;

  const save = useMutation({
    mutationFn: async () =>
      api.updateProfile({
        displayName,
        username,
        ...(changingPassword
          ? {
              currentPassword,
              newPassword,
              keyBackup: await resealForNewPassword(currentPassword, newPassword),
            }
          : {}),
      }),
    onSuccess: ({ user }) => {
      applyUserUpdate(client, user);
      client.removeQueries({ queryKey: queryKeys.usernameAvailable() });
      closePasswordForm();
      setDisplayName(user.displayName);
      setUsername(user.username);
      setSaved(true);
    },
    onError: (error) => {
      // Someone may have taken it after the check; show it as taken if the user returns to this name.
      if (error instanceof ApiError && error.status === 409 && normalizedUsername) {
        client.setQueryData(queryKeys.usernameAvailable(normalizedUsername), { available: false });
      }
    },
  });

  const closePasswordForm = () => {
    setChangingPassword(false);
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
  };

  const togglePasswordForm = () => {
    setSaved(false);
    if (changingPassword) {
      closePasswordForm();
      if (save.isError) save.reset();
    } else {
      setChangingPassword(true);
    }
  };

  /** Any change clears the previous save result and server error from the screen. */
  const edit = (apply: (value: string) => void) => (value: string) => {
    apply(value);
    setSaved(false);
    if (save.isError) save.reset();
  };

  const serverError = save.error instanceof ApiError ? save.error : null;
  const fieldError = (field: string): Hint | null =>
    serverError?.field === field ? { text: serverError.message, tone: "error" } : null;

  const nameHint = fieldError("displayName") ?? (parsedName.success ? null : { text: parsedName.error.issues[0].message, tone: "error" as const });

  let usernameHint: Hint = { text: t.profile.usernameRules };
  if (!parsedUsername.success) usernameHint = { text: parsedUsername.error.issues[0].message, tone: "error" };
  else if (fieldError("username")) usernameHint = fieldError("username")!;
  else if (checking) usernameHint = { text: t.profile.checking };
  else if (taken) usernameHint = { text: t.errors.account.usernameTaken, tone: "error" };
  else if (usernameChanged && availability.isError) usernameHint = { text: t.profile.checkFailed };
  else if (usernameChanged && availability.data?.available) usernameHint = { text: t.profile.available, tone: "ok" };

  const parsedNewPassword = passwordSchema.safeParse(newPassword);
  const newPasswordHint: Hint | null =
    fieldError("newPassword") ??
    (newPassword && !parsedNewPassword.success
      ? { text: parsedNewPassword.error.issues[0].message, tone: "error" }
      : null);
  const passwordMismatch = confirmPassword !== "" && confirmPassword !== newPassword;

  const passwordReady =
    !changingPassword ||
    (currentPassword !== "" && parsedNewPassword.success && confirmPassword === newPassword);
  const canSave =
    parsedName.success &&
    parsedUsername.success &&
    (nameChanged || usernameChanged || changingPassword) &&
    !checking &&
    !taken &&
    passwordReady &&
    !save.isPending;

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (canSave) save.mutate();
  };

  const showGeneralError = save.error && !(serverError?.field);

  return (
    <form className="dialog__form" onSubmit={onSubmit} noValidate>
      <div className="dialog__head">
        <h2 className="dialog__title" id="profile-title">
          {t.profile.title}
        </h2>
        <button type="button" className="icon-btn" aria-label={t.common.close} onClick={onClose}>
          <X size={20} aria-hidden="true" />
        </button>
      </div>

      <div className="profile__body">
        <div className="profile__identity">
          <Avatar name={displayName.trim() || me.displayName} large />
          <div className="profile__identity-text">
            <div className="profile__name truncate">{displayName.trim() || me.displayName}</div>
            <div className="muted small truncate">@{normalizedUsername ?? me.username}</div>
          </div>
        </div>

        <label className="field">
          <span className="field__label">{t.profile.displayName}</span>
          <input
            className="input"
            name="displayName"
            autoComplete="name"
            maxLength={48}
            value={displayName}
            onChange={(e) => edit(setDisplayName)(e.target.value)}
            aria-invalid={nameHint?.tone === "error"}
            aria-describedby="profile-name-hint"
          />
          <FieldHint id="profile-name-hint" hint={nameHint} />
        </label>

        <label className="field">
          <span className="field__label">{t.profile.username}</span>
          <input
            className="input"
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={24}
            value={username}
            onChange={(e) => edit(setUsername)(e.target.value)}
            aria-invalid={usernameHint.tone === "error"}
            aria-describedby="profile-username-hint"
          />
          <FieldHint id="profile-username-hint" hint={usernameHint} />
        </label>

        <section className="profile__password" aria-labelledby="profile-password-title">
          <div className="profile__password-head">
            <div className="profile__password-text">
              <h3 className="field__label" id="profile-password-title">
                {t.profile.password}
              </h3>
              <p className="field__hint">{t.profile.passwordHint}</p>
            </div>
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              aria-expanded={changingPassword}
              aria-controls="profile-password-fields"
              onClick={togglePasswordForm}
            >
              {changingPassword ? t.profile.hide : t.profile.change}
            </button>
          </div>

          {changingPassword && (
            <div className="profile__password-fields" id="profile-password-fields">
              <label className="field">
                <span className="field__label">{t.profile.currentPassword}</span>
                <input
                  className="input"
                  type="password"
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(e) => edit(setCurrentPassword)(e.target.value)}
                  aria-invalid={Boolean(fieldError("currentPassword"))}
                  aria-describedby="profile-current-hint"
                  autoFocus
                />
                <FieldHint id="profile-current-hint" hint={fieldError("currentPassword")} />
              </label>
              <div className="profile__password-pair">
                <label className="field">
                  <span className="field__label">{t.profile.newPassword}</span>
                  <input
                    className="input"
                    type="password"
                    autoComplete="new-password"
                    maxLength={128}
                    value={newPassword}
                    onChange={(e) => edit(setNewPassword)(e.target.value)}
                    aria-invalid={newPasswordHint?.tone === "error"}
                    aria-describedby="profile-new-hint"
                  />
                  <FieldHint id="profile-new-hint" hint={newPasswordHint} />
                </label>
                <label className="field">
                  <span className="field__label">{t.profile.confirmPassword}</span>
                  <input
                    className="input"
                    type="password"
                    autoComplete="new-password"
                    maxLength={128}
                    value={confirmPassword}
                    onChange={(e) => edit(setConfirmPassword)(e.target.value)}
                    aria-invalid={passwordMismatch}
                    aria-describedby="profile-confirm-hint"
                  />
                  <FieldHint
                    id="profile-confirm-hint"
                    hint={passwordMismatch ? { text: t.profile.mismatch, tone: "error" } : null}
                  />
                </label>
              </div>
            </div>
          )}
        </section>
      </div>

      {showGeneralError && (
        <p className="form-error" role="alert">
          {save.error?.message}
        </p>
      )}
      <div className="dialog__actions">
        <span className="dialog__saved" role="status">
          {saved && t.profile.saved}
        </span>
        <button type="button" className="btn btn--secondary" onClick={onClose}>
          {saved ? t.profile.close : t.common.cancel}
        </button>
        <button className="btn btn--primary" disabled={!canSave}>
          {t.common.save}
        </button>
      </div>
    </form>
  );
}
