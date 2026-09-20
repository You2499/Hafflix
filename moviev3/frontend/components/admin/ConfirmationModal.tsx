"use client";

import React, { useEffect } from "react";
import { AlertTriangle, Trash2, X } from "lucide-react";

interface ConfirmationModalProps {
  isOpen: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: "danger" | "warning";
  isLoading?: boolean;
  details?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmationModal({
  isOpen,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  variant = "danger",
  isLoading = false,
  details,
  onConfirm,
  onCancel,
}: ConfirmationModalProps) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isLoading) {
        onCancel();
      }
    };
    if (isOpen) {
      window.addEventListener("keydown", handleKeyDown);
    }
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, isLoading, onCancel]);

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
    >
      <div className="w-full max-w-md rounded-xl border border-architectural-subtle bg-surface p-6 shadow-2xl space-y-4">
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-3">
            <div
              className={`rounded-lg p-2.5 ${
                variant === "danger"
                  ? "bg-status-failed-bg text-status-failed-light border border-status-failed-border"
                  : "bg-status-active-bg text-status-active-light border border-status-active-border"
              }`}
            >
              {variant === "danger" ? (
                <Trash2 className="h-5 w-5" />
              ) : (
                <AlertTriangle className="h-5 w-5" />
              )}
            </div>
            <div>
              <h3 className="font-semibold text-base text-white">{title}</h3>
              <p className="font-mono text-[11px] text-text-tertiary uppercase tracking-wider">
                Action Confirmation
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isLoading}
            onClick={onCancel}
            className="rounded p-1 text-text-tertiary hover:text-white transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="text-xs text-text-secondary leading-relaxed">
          {description}
        </p>

        {details && (
          <div className="rounded border border-architectural-subtle bg-obsidian p-3 font-mono text-[11px] text-text-tertiary break-all">
            {details}
          </div>
        )}

        <div className="flex items-center justify-end gap-3 pt-2">
          <button
            type="button"
            disabled={isLoading}
            onClick={onCancel}
            className="rounded border border-architectural-subtle bg-obsidian px-4 py-2 font-mono text-xs text-text-secondary hover:border-architectural hover:text-white transition-colors"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={isLoading}
            onClick={onConfirm}
            className={`rounded px-4 py-2 font-mono text-xs font-semibold text-white transition-colors disabled:opacity-50 ${
              variant === "danger"
                ? "bg-status-failed hover:bg-status-failed-light"
                : "bg-status-active hover:bg-status-active-light text-obsidian font-bold"
            }`}
          >
            {isLoading ? "Executing..." : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
