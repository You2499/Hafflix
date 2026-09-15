"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

interface PopoverContextType {
  open: boolean;
  setOpen: (open: boolean) => void;
  triggerRect: DOMRect | null;
  setTriggerRect: (rect: DOMRect | null) => void;
}

const PopoverContext = React.createContext<PopoverContextType | null>(null);

export const Popover: React.FC<{
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: React.ReactNode;
}> = ({ open: controlledOpen, onOpenChange, children }) => {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(false);
  const [triggerRect, setTriggerRect] = React.useState<DOMRect | null>(null);

  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : uncontrolledOpen;

  const setOpen = React.useCallback(
    (next: boolean) => {
      if (!isControlled) setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange]
  );

  return (
    <PopoverContext.Provider value={{ open, setOpen, triggerRect, setTriggerRect }}>
      {children}
    </PopoverContext.Provider>
  );
};

export const PopoverTrigger = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement>
>(({ onClick, children, ...props }, ref) => {
  const ctx = React.useContext(PopoverContext);
  if (!ctx) throw new Error("PopoverTrigger must be inside Popover");

  const buttonRef = React.useRef<HTMLButtonElement | null>(null);

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (buttonRef.current) {
      ctx.setTriggerRect(buttonRef.current.getBoundingClientRect());
    }
    ctx.setOpen(!ctx.open);
    onClick?.(e);
  };

  return (
    <button
      ref={(el) => {
        buttonRef.current = el;
        if (typeof ref === "function") ref(el);
        else if (ref) (ref as any).current = el;
      }}
      type="button"
      aria-haspopup="dialog"
      aria-expanded={ctx.open}
      onClick={handleClick}
      {...props}
    >
      {children}
    </button>
  );
});
PopoverTrigger.displayName = "PopoverTrigger";

export const PopoverContent = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement> & {
    align?: "start" | "center" | "end";
    side?: "top" | "bottom";
    sideOffset?: number;
  }
>(({ className, align = "center", side = "top", sideOffset = 8, children, ...props }, ref) => {
  const ctx = React.useContext(PopoverContext);
  const [mounted, setMounted] = React.useState(false);
  const contentRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    setMounted(true);
  }, []);

  React.useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (
        ctx?.open &&
        contentRef.current &&
        !contentRef.current.contains(e.target as Node)
      ) {
        ctx.setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && ctx?.open) {
        ctx.setOpen(false);
      }
    };

    if (ctx?.open) {
      document.addEventListener("mousedown", handleOutsideClick);
      document.addEventListener("keydown", handleKeyDown);
    }
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [ctx]);

  if (!mounted || !ctx?.open || !ctx.triggerRect) return null;

  const rect = ctx.triggerRect;
  let top = side === "top" ? rect.top - sideOffset : rect.bottom + sideOffset;
  let left = rect.left + rect.width / 2;

  if (align === "start") left = rect.left;
  if (align === "end") left = rect.right;

  return createPortal(
    <div
      ref={(el) => {
        contentRef.current = el;
        if (typeof ref === "function") ref(el);
        else if (ref) (ref as any).current = el;
      }}
      role="dialog"
      style={{
        position: "fixed",
        top: side === "top" ? undefined : `${top}px`,
        bottom: side === "top" ? `${window.innerHeight - rect.top + sideOffset}px` : undefined,
        left: `${left}px`,
        transform: align === "center" ? "translateX(-50%)" : align === "end" ? "translateX(-100%)" : "none",
      }}
      className={cn(
        "z-50 w-72 rounded-xl border border-zinc-800 bg-zinc-900/95 p-4 text-zinc-100 shadow-2xl backdrop-blur-md outline-none animate-in fade-in zoom-in-95",
        className
      )}
      {...props}
    >
      {children}
    </div>,
    document.body
  );
});
PopoverContent.displayName = "PopoverContent";
