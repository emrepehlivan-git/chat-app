"use client";

import { EllipsisVertical, Forward, type LucideIcon, Pencil, Reply, Trash2 } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { REACTIONS } from "@/lib/validation";
import { t } from "@/lib/i18n";

const VIEWPORT_GAP = 8;
/** Matches menuitem, menuitemradio and menuitemcheckbox. */
const MENU_ITEM = "[role^=menuitem]";

export type ActionMenuItem = { label: string; icon: LucideIcon; onSelect: () => void; danger?: boolean };

export function MessageMenu({
  onReply,
  onEdit,
  onForward,
  onDelete,
  reaction,
}: {
  onReply?: () => void;
  onEdit?: () => void;
  onForward?: () => void;
  onDelete: () => void;
  /** When reactions are allowed: the person's current reaction and the picker callback. */
  reaction?: { current: string | null; onPick: (emoji: string | null) => void };
}) {
  const items: ActionMenuItem[] = [
    ...(onReply ? [{ label: t.messageMenu.reply, icon: Reply, onSelect: onReply }] : []),
    ...(onEdit ? [{ label: t.messageMenu.edit, icon: Pencil, onSelect: onEdit }] : []),
    ...(onForward ? [{ label: t.messageMenu.forward, icon: Forward, onSelect: onForward }] : []),
    { label: t.messageMenu.delete, icon: Trash2, onSelect: onDelete },
  ];
  return (
    <ActionMenu
      label={t.messageMenu.label}
      items={items}
      buttonClassName={(open) => `msg__more${open ? " msg__more--open" : ""}`}
      iconSize={16}
      header={
        reaction && (
          <div className="menu__reactions" role="group" aria-label={t.messageMenu.react}>
            {REACTIONS.map((emoji) => {
              const active = reaction.current === emoji;
              return (
                <button
                  key={emoji}
                  type="button"
                  role="menuitemradio"
                  className={`menu__reaction${active ? " menu__reaction--active" : ""}`}
                  aria-label={active ? t.messageMenu.removeReaction(emoji) : t.messageMenu.addReaction(emoji)}
                  aria-checked={active}
                  onClick={() => reaction.onPick(active ? null : emoji)}
                >
                  {emoji}
                </button>
              );
            })}
          </div>
        )
      }
    />
  );
}

export function ActionMenu({
  label,
  items,
  buttonClassName,
  iconSize = 20,
  header,
}: {
  label: string;
  items: ActionMenuItem[];
  buttonClassName: (open: boolean) => string;
  iconSize?: number;
  /** Shown above the items (e.g. the reaction row). Any element with a menuitem role closes the menu when clicked. */
  header?: ReactNode;
}) {
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const close = (restoreFocus = true) => {
    setOpen(false);
    setPosition(null);
    if (restoreFocus) buttonRef.current?.focus();
  };

  // The chat is a scroll container; the menu is portalled to the body so it is not clipped, and kept on screen.
  useLayoutEffect(() => {
    if (!open || !menuRef.current || !buttonRef.current) return;
    const anchor = buttonRef.current.getBoundingClientRect();
    const menu = menuRef.current.getBoundingClientRect();
    const below = anchor.bottom + VIEWPORT_GAP + menu.height <= window.innerHeight;
    setPosition({
      top: below ? anchor.bottom + 4 : Math.max(VIEWPORT_GAP, anchor.top - menu.height - 4),
      left: Math.min(
        Math.max(VIEWPORT_GAP, anchor.right - menu.width),
        window.innerWidth - menu.width - VIEWPORT_GAP,
      ),
    });
    menuRef.current.querySelector<HTMLElement>(MENU_ITEM)?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !buttonRef.current?.contains(target)) close(false);
    };
    const dismiss = () => close(false);
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
    };
  }, [open]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      close();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>(MENU_ITEM) ?? [])];
    const index = items.indexOf(document.activeElement as HTMLElement);
    const step = event.key === "ArrowDown" ? 1 : -1;
    items[(index + step + items.length) % items.length]?.focus();
  };


  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={buttonClassName(open)}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <EllipsisVertical size={iconSize} aria-hidden="true" />
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            className="menu"
            role="menu"
            aria-label={label}
            style={position ?? { visibility: "hidden", top: 0, left: 0 }}
            onKeyDown={onKeyDown}
            // Picking any item (a regular item or a reaction) closes the menu after its own handler runs.
            onClick={(event) => {
              if ((event.target as HTMLElement).closest(MENU_ITEM)) close(false);
            }}
          >
            {header}
            {items.map(({ label: itemLabel, icon: Icon, onSelect, danger }) => (
              <button
                key={itemLabel}
                type="button"
                className={`menu__item${danger ? " menu__item--danger" : ""}`}
                role="menuitem"
                onClick={onSelect}
              >
                <Icon size={16} aria-hidden="true" />
                {itemLabel}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
