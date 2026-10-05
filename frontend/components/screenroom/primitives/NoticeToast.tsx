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
    <div className="fixed bottom-6 left-1/2 z-[80] -translate-x-1/2">
      <div
        role="status"
        className="flex items-center gap-3 rounded-[8px] border border-[#2C2C2C] bg-[#141414] px-4 py-2.5 shadow-2xl"
      >
        <span className="whitespace-nowrap text-body-md text-white">{message}</span>
        {action && (
          <button
            type="button"
            onClick={() => {
              action.onPress();
              onDismiss();
            }}
            className="sr-focusable whitespace-nowrap text-body-md font-medium text-[#FF5C5C] underline-offset-2 hover:underline"
          >
            {action.label}
          </button>
        )}
      </div>
    </div>
  );
}
