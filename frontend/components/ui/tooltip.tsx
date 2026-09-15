"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

interface TooltipContextType {
  open: boolean;
  setOpen: (open: boolean) => void;
  triggerRect: DOMRect | null;
  setTriggerRect: (rect: DOMRect | null) => void;
}

const TooltipContext = React.createContext<TooltipContextType | null>(null);

export const TooltipProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  return <>{children}</>;
};

export const Tooltip: React.FC<{
  delayDuration?: number;
  children: React.ReactNode;
}> = ({ delayDuration = 200, children }) => {
  const [open, setOpen] = React.useState(false);
  const [triggerRect, setTriggerRect] = React.useState<DOMRect | null>(null);
  const timerRef = React.useRef<NodeJS.Timeout | null>(null);

  const handleOpen = React.useCallback(
    (rect: DOMRect) => {
      timerRef.current = setTimeout(() => {
        setTriggerRect(rect);
        setOpen(true);
      }, delayDuration);
    },
    [delayDuration]
  );

  const handleClose = React.useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setOpen(false);
  }, []);

  return (
    <TooltipContext.Provider
      value={{
        open,
        setOpen: (val) => (val ? null : handleClose()),
        triggerRect,
        setTriggerRect,
      }}
    >
      <div
        onMouseEnter={(e) => handleOpen(e.currentTarget.getBoundingClientRect())}
        onMouseLeave={handleClose}
        className="inline-flex"
      >
        {children}
      </div>
    </TooltipContext.Provider>
  );
};

export const TooltipTrigger: React.FC<{ children: React.ReactNode; asChild?: boolean }> = ({
  children,
}) => {
  return <>{children}</>;
};

export const TooltipContent = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement> & { side?: "top" | "bottom" }
>(({ className, side = "top", children, ...props }, ref) => {
  const ctx = React.useContext(TooltipContext);
  const [mounted, setMounted] = React.useState(false);

  React.useEffect(() => {
    setMounted(true);
  }, []);

  if (!mounted || !ctx?.open || !ctx.triggerRect) return null;

  const rect = ctx.triggerRect;
  const isTop = side === "top";

  return createPortal(
    <div
      ref={ref}
      role="tooltip"
      style={{
        position: "fixed",
        top: isTop ? undefined : `${rect.bottom + 6}px`,
        bottom: isTop ? `${window.innerHeight - rect.top + 6}px` : undefined,
        left: `${rect.left + rect.width / 2}px`,
        transform: "translateX(-50%)",
      }}
      className={cn(
        "z-50 pointer-events-none select-none rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 font-mono text-[11px] text-zinc-200 shadow-md animate-in fade-in duration-100",
        className
      )}
      {...props}
    >
      {children}
    </div>,
    document.body
  );
});
TooltipContent.displayName = "TooltipContent";
