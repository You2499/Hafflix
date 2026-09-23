"use client";

import { useCallback } from "react";

/** Trigger-element capture + focus-return for all dialogs. */
export function useDialogReturn() {
  const capture = useCallback((): (() => void) => {
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      trigger?.focus?.();
    };
  }, []);
  return { capture };
}
