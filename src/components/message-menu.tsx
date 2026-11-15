"use client";

import { EllipsisVertical, Forward, Trash2 } from "lucide-react";
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const VIEWPORT_GAP = 8;

export function MessageMenu({ onForward, onDelete }: { onForward?: () => void; onDelete: () => void }) {
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const close = (restoreFocus = true) => {
    setOpen(false);
    setPosition(null);
    if (restoreFocus) buttonRef.current?.focus();
  };

  // Sohbet kaydırılabilir alandır; menü kesilmesin diye gövdeye taşınır ve ekrana sığdırılır.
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
    menuRef.current.querySelector<HTMLElement>("[role=menuitem]")?.focus();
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
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
    const index = items.indexOf(document.activeElement as HTMLElement);
    const step = event.key === "ArrowDown" ? 1 : -1;
    items[(index + step + items.length) % items.length]?.focus();
  };

  const choose = (action: () => void) => {
    close(false);
    action();
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`msg__more${open ? " msg__more--open" : ""}`}
        aria-label="Mesaj seçenekleri"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <EllipsisVertical size={16} aria-hidden="true" />
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            className="menu"
            role="menu"
            aria-label="Mesaj seçenekleri"
            style={position ?? { visibility: "hidden", top: 0, left: 0 }}
            onKeyDown={onKeyDown}
          >
            {onForward && (
              <button type="button" className="menu__item" role="menuitem" onClick={() => choose(onForward)}>
                <Forward size={16} aria-hidden="true" />
                İlet
              </button>
            )}
            <button type="button" className="menu__item" role="menuitem" onClick={() => choose(onDelete)}>
              <Trash2 size={16} aria-hidden="true" />
              Sil
            </button>
          </div>,
          document.body,
        )}
    </>
  );
}
