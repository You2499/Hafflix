"use client";

import React, { useEffect, useRef } from "react";

interface DialogShellProps {
  open: boolean;
  labelledBy: string;
  describedBy?: string;
  width: "sm" | "lg";
  onClose: () => void;
  children: React.ReactNode;
}

/** Shared native-dialog wrapper: showModal sync, Esc/backdrop close. */
export function DialogShell({
  open,
  labelledBy,
  describedBy,
  width,
  onClose,
  children,
}: DialogShellProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open ]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const onCancel = (e: Event) => {
      e.preventDefault();
      onClose();
    };
    const onClick = (e: MouseEvent) => {
      if (e.target === dialog) onClose();
    };
    dialog.addEventListener("cancel", onCancel);
    dialog.addEventListener("click", onClick);
    return () => {
      dialog.removeEventListener("cancel", onCancel);
      dialog.removeEventListener("click", onClick);
    };
  }, [onClose]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      className={`open:animate-sr-dialog m-auto w-full text-white backdrop:bg-black/70 ${
        width === "sm" ? "max-w-[440px]" : "max-w-[880px]"
      } rounded-2xl border border-[#333333] bg-[#181818] shadow-[0_16px_48px_rgba(0,0,0,0.55)]`}
    >
      {children}
    </dialog>
  );
}
