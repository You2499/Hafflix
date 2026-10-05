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
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 font-sans"
    >
      <div className="w-full max-w-[440px] space-y-4 rounded-[16px] border border-[#333333] bg-[#181818] p-6">
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-3">
            <div
              className={`rounded-[10px] p-2.5 ${
                variant === "danger"
                  ? "bg-[#FF4D4D]/10 text-[#FF4D4D]"
                  : "bg-[#F59E0B]/10 text-[#F59E0B]"
              }`}
            >
              {variant === "danger" ? (
                <Trash2 className="h-5 w-5" />
              ) : (
                <AlertTriangle className="h-5 w-5" />
              )}
            </div>
            <div>
              <h3 className="font-sans text-[15px] font-semibold text-white">{title}</h3>
            </div>
          </div>
          <button
            type="button"
            disabled={isLoading}
            onClick={onCancel}
            aria-label="Close"
            className="sr-focusable rounded-[8px] p-1 text-[#888888] transition-colors duration-150 ease-out hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="font-sans text-[13px] leading-relaxed text-[#A8A8A8]">
          {description}
        </p>

        {details && (
          <div className="terminal break-all rounded-[10px] border border-[#222222] bg-[#000000] p-3 text-[11px] text-[#888888]">
            {details}
          </div>
        )}

        <div className="flex items-center justify-end gap-3 pt-2">
          <button
            type="button"
            disabled={isLoading}
            onClick={onCancel}
            className="sr-focusable h-10 rounded-[8px] border border-[#333333] bg-[#222222] px-4 font-sans text-[13px] font-medium text-white transition-colors duration-150 ease-out hover:border-[#333333] hover:bg-[#2A2A2A] disabled:opacity-40"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={isLoading}
            onClick={onConfirm}
            className="sr-focusable h-10 rounded-[8px] bg-[#FF4D4D] px-4 font-sans text-[13px] font-semibold text-white transition-colors duration-150 ease-out hover:bg-[#D43D3D] disabled:opacity-40"
          >
            {isLoading ? "Working…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
