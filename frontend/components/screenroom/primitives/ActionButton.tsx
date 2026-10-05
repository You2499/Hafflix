"use client";

import React from "react";
import Link from "next/link";
import { Check, Info, Play, Plus, RotateCcw } from "lucide-react";

type ActionVariant = "play" | "primary" | "secondary" | "ghost" | "chip" | "destructive";
type ActionSize = "lg" | "md";
type LeadingIcon = "play" | "info" | "check" | "plus" | "replay" | "none";

function Icon({ kind, className }: { kind: Exclude<LeadingIcon, "none">; className: string }) {
  const cls = `${className} shrink-0`;
  switch (kind) {
    case "play":
      return <Play className={`${cls} fill-current`} aria-hidden="true" />;
    case "replay":
      return <RotateCcw className={cls} aria-hidden="true" />;
    case "info":
      return <Info className={cls} aria-hidden="true" />;
    case "check":
      return <Check className={cls} aria-hidden="true" />;
    case "plus":
      return <Plus className={cls} aria-hidden="true" />;
  }
}

interface ActionButtonProps {
  variant: ActionVariant;
  label: string;
  ariaLabel: string;
  href?: string;
  pressed?: boolean;
  onPress?: () => void;
  onFocus?: () => void;
  onPointerDown?: () => void;
  leadingIcon?: LeadingIcon;
  icon?: React.ReactNode;
  autoFocus?: boolean;
  size?: ActionSize;
  fullWidth?: boolean;
}

function classes(variant: ActionVariant, size: ActionSize, pressed: boolean | undefined, fullWidth: boolean): string {
  const base = "sr-focusable inline-flex items-center justify-center gap-2 rounded-[8px] transition-colors duration-150 ease-out";
  // Type scales down one notch below sm so hero/modal CTAs stay composed
  // on phones; desktop geometry is untouched. Heights stay tappable.
  const sizing =
    size === "lg"
      ? "h-11 px-6 font-display text-sm font-semibold sm:h-12 sm:px-7 sm:text-base"
      : "h-10 px-4 font-display text-xs font-semibold sm:text-[13px]";
  const width = fullWidth ? " w-full" : "";
  switch (variant) {
    case "play":
    case "primary":
      return `${base} ${sizing}${width} bg-white text-black hover:bg-[#E8E8E8] active:bg-[#D4D4D4] disabled:opacity-40`;
    case "secondary":
      return `${base} ${sizing}${width} border border-[#333333] bg-[#222222] text-white hover:bg-[#2A2A2A] active:bg-[#181818] disabled:opacity-40`;
    case "ghost":
      return `${base} ${sizing}${width} border border-[#333333] bg-transparent text-white hover:border-white active:bg-white/5 disabled:opacity-40`;
    case "destructive":
      return `${base} ${sizing}${width} bg-[#FF4D4D] text-white hover:bg-[#D43D3D] active:bg-[#B20710] disabled:opacity-40`;
    case "chip":
      return `sr-focusable inline-flex h-8 items-center rounded-[8px] border px-3 font-sans text-[13px] font-semibold transition-colors duration-150 ease-out${width} ${
        pressed
          ? "border-transparent bg-white text-black"
          : "border-[#222222] bg-transparent text-white/70 hover:border-[#333333] hover:text-white"
      }`;
  }
}

/** Single owner of every button in the UI. */
export function ActionButton({
  variant,
  label,
  ariaLabel,
  href,
  pressed,
  onPress,
  onFocus,
  onPointerDown,
  leadingIcon = "none",
  icon,
  autoFocus,
  size = "lg",
  fullWidth = false,
}: ActionButtonProps) {
  const iconNode =
    icon ??
    (leadingIcon === "none" ? null : (
      <Icon kind={leadingIcon} className={size === "lg" ? "h-5 w-5" : "h-4 w-4"} />
    ));
  const cls = classes(variant, size, pressed, fullWidth);
  const extra = variant === "chip" ? { "aria-pressed": pressed ?? false } : {};
  if (href) {
    return (
      <Link
        href={href}
        aria-label={ariaLabel}
        onClick={onPress}
        onFocus={onFocus}
        onPointerDown={onPointerDown}
        autoFocus={autoFocus}
        className={cls}
        {...extra}
      >
        {iconNode}
        {label}
      </Link>
    );
  }
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      onClick={onPress}
      onFocus={onFocus}
      onPointerDown={onPointerDown}
      autoFocus={autoFocus}
      className={cls}
      {...extra}
    >
      {iconNode}
      {label}
    </button>
  );
}
