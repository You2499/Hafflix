"use client";

import React, { useCallback, useEffect, useRef } from "react";

interface DialogShellProps {
  open: boolean;
  labelledBy: string;
  describedBy?: string;
  width?: "sm" | "lg" | "xl";
  className?: string;
  onClose: () => void;
  children: React.ReactNode;
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Universal accessible native modal shell:
 * - 32px border radius (rounded.lg per frontend-design.md)
 * - 60% dark blur scrim (published-modal-dialog)
 * - Tab-trapping keyboard guard
 * - Esc key cancel interception and click-outside backdrop dismissal
 * - 150ms opacity transition
 */
export function DialogShell({
  open,
  labelledBy,
  describedBy,
  width = "lg",
  className,
  onClose,
  children,
}: DialogShellProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  // Lock background body/html scroll and intercept backdrop wheel events
  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    const originalBodyOverflow = document.body.style.overflow;
    const originalHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = "hidden";
    document.documentElement.style.overflow = "hidden";

    const onWheel = (e: WheelEvent) => {
      // Prevent wheel gestures that land outside the dialog content from scrolling behind
      if (e.target === dialog) {
        e.preventDefault();
      }
    };

    dialog?.addEventListener("wheel", onWheel, { passive: false });

    return () => {
      document.body.style.overflow = originalBodyOverflow;
      document.documentElement.style.overflow = originalHtmlOverflow;
      dialog?.removeEventListener("wheel", onWheel);
    };
  }, [open]);

  // Tab trapping guard for guaranteed keyboard containment
  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLDialogElement>) => {
    if (e.key !== "Tab") return;

    const dialog = dialogRef.current;
    if (!dialog) return;

    const focusables = dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
    if (focusables.length === 0) {
      e.preventDefault();
      return;
    }

    const first = focusables[0];
    const last = focusables[focusables.length - 1];

    if (e.shiftKey) {
      if (document.activeElement === first || document.activeElement === dialog) {
        e.preventDefault();
        last.focus();
      }
    } else {
      if (document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }, []);

  // Esc and Backdrop click handling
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

  const widthClass =
    width === "sm"
      ? "max-w-[440px]"
      : width === "xl"
        ? "max-w-[1000px]"
        : "max-w-[900px]";

  return (
    <dialog
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      onKeyDown={handleKeyDown}
      className={`published-modal-dialog open:animate-sr-dialog m-auto w-full text-white ${widthClass} rounded-[18px] border border-[#262626] bg-[#141414] shadow-[0_24px_64px_rgba(0,0,0,0.85)] overflow-hidden outline-none focus:outline-none focus-visible:outline-none ${
        className ?? ""
      }`}
    >
      {children}
    </dialog>
  );
}
