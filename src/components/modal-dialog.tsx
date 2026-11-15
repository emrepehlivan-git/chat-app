"use client";

import { useEffect, useRef } from "react";

export function ModalDialog({
  open,
  onClose,
  labelledBy,
  tall,
  className,
  children,
}: {
  open: boolean;
  onClose: () => void;
  labelledBy: string;
  tall?: boolean;
  /** Varsayılan pencere görünümünün yerine geçer. */
  className?: string;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog className={className ?? `dialog${tall ? " dialog--tall" : ""}`} ref={ref} aria-labelledby={labelledBy} onClose={onClose}>
      {children}
    </dialog>
  );
}
