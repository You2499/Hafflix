"use client";

import React from "react";

interface NoticeToastProps {
  message: string | null;
  action?: { label: string; onPress: () => void } | null;
  onDismiss: () => void;
}

/** Single bottom-center toast. Caller owns the auto-dismiss timer. */
export function NoticeToast({ message, action, onDismiss }: NoticeToastProps) {
  if (!message) return null;
  return (
    <div className="fixed bottom-6 left-1/2 z-[60] -translate-x-1/2">
      <div
        role="status"
        className="flex items-center gap-3 rounded-lg border border-white/[0.14] bg-[#1B1B20] px-4 py-2.5 shadow-[0_8px_24px_rgba(0,0,0,0.5)]"
      >
        <span className="whitespace-nowrap text-sm text-white">{message}</span>
        {action && (
          <button
            type="button"
            onClick={() => {
              action.onPress();
              onDismiss();
            }}
            className="sr-focusable whitespace-nowrap text-sm font-medium text-[#E50914] underline-offset-2 hover:underline"
          >
            {action.label}
          </button>
        )}
      </div>
    </div>
  );
}
