"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

export interface BadgeProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: "default" | "secondary" | "outline" | "destructive" | "success" | "warning";
  dot?: boolean;
}

const variantStyles: Record<NonNullable<BadgeProps["variant"]>, string> = {
  default: "bg-zinc-800 text-zinc-200 border-zinc-700/60",
  secondary: "bg-zinc-900 text-zinc-300 border-zinc-800",
  outline: "bg-transparent text-zinc-300 border-zinc-700/80",
  destructive: "bg-red-950/40 text-red-400 border-red-900/50",
  success: "bg-emerald-950/40 text-emerald-400 border-emerald-900/50",
  warning: "bg-amber-950/40 text-amber-400 border-amber-900/50",
};

const dotStyles: Record<NonNullable<BadgeProps["variant"]>, string> = {
  default: "bg-zinc-300",
  secondary: "bg-zinc-400",
  outline: "bg-zinc-300",
  destructive: "bg-red-400",
  success: "bg-emerald-400",
  warning: "bg-amber-400",
};

export const Badge = React.forwardRef<HTMLDivElement, BadgeProps>(
  ({ className, variant = "default", dot = false, children, ...props }, ref) => {
    return (
      <div
        ref={ref}
        className={cn(
          "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium tracking-wide transition-colors",
          variantStyles[variant],
          className
        )}
        {...props}
      >
        {dot && <span className={cn("h-1.5 w-1.5 rounded-full", dotStyles[variant])} />}
        {children}
      </div>
    );
  }
);
Badge.displayName = "Badge";
