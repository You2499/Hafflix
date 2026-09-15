"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "default" | "secondary" | "ghost" | "outline" | "destructive";
  size?: "sm" | "md" | "lg" | "icon";
}

const variantStyles: Record<NonNullable<ButtonProps["variant"]>, string> = {
  default:
    "bg-zinc-100 text-zinc-950 hover:bg-white active:bg-zinc-200 shadow-sm border border-transparent",
  secondary:
    "bg-zinc-800/80 text-zinc-100 hover:bg-zinc-700/80 active:bg-zinc-700 border border-zinc-700/60 shadow-sm",
  ghost:
    "bg-transparent text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/60 active:bg-zinc-800",
  outline:
    "border border-zinc-800 bg-transparent text-zinc-200 hover:bg-zinc-900 hover:border-zinc-700 active:bg-zinc-800 shadow-xs",
  destructive:
    "bg-red-950/40 text-red-400 border border-red-800/40 hover:bg-red-900/60 hover:text-red-200 active:bg-red-900/80",
};

const sizeStyles: Record<NonNullable<ButtonProps["size"]>, string> = {
  sm: "h-8 px-3 text-xs rounded-md gap-1.5",
  md: "h-9 px-4 text-xs font-medium rounded-lg gap-2",
  lg: "h-10 px-5 text-sm font-medium rounded-lg gap-2.5",
  icon: "h-9 w-9 p-0 rounded-lg shrink-0 flex items-center justify-center",
};

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = "default", size = "md", disabled, children, ...props }, ref) => {
    return (
      <button
        ref={ref}
        disabled={disabled}
        className={cn(
          "inline-flex items-center justify-center whitespace-nowrap select-none transition-colors duration-150",
          "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zinc-400",
          "disabled:pointer-events-none disabled:opacity-40",
          variantStyles[variant],
          sizeStyles[size],
          className
        )}
        {...props}
      >
        {children}
      </button>
    );
  }
);
Button.displayName = "Button";
