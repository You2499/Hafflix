"use client";

import React from "react";
import Link from "next/link";
import { Play } from "lucide-react";

type ActionVariant = "play" | "primary" | "ghost" | "chip";
type LeadingIcon = "play" | "info" | "check" | "plus" | "none";

const ICONS: Record<Exclude<LeadingIcon, "none">, React.ReactNode> = {
  play: <Play className="h-4 w-4 fill-current" aria-hidden="true" />,
  info: <span className="text-base font-light leading-none" aria-hidden="true">i</span>,
  check: <span className="text-base font-semibold leading-none" aria-hidden="true">✓</span>,
  plus: <span className="text-base font-light leading-none" aria-hidden="true">+</span>,
};

interface ActionButtonProps {
  variant: ActionVariant;
  label: string;
  ariaLabel: string;
  href?: string;
  pressed?: boolean;
  onPress?: () => void;
  leadingIcon?: LeadingIcon;
  autoFocus?: boolean;
}

function classes(variant: ActionVariant, pressed?: boolean): string {
  const base = "sr-focusable inline-flex h-11 items-center justify-center gap-2.5 px-5 text-sm font-semibold transition-colors duration-150";
  switch (variant) {
    case "play":
      return `${base} rounded-full bg-white text-black hover:bg-[#E8E8E8] active:bg-[#D4D4D4]`;
    case "primary":
      return `${base} rounded-lg bg-white text-black hover:bg-[#E8E8E8] active:bg-[#D4D4D4]`;
    case "ghost":
      return `${base} rounded-lg border border-white/[0.28] bg-transparent text-white hover:border-white`;
    case "chip":
      return `sr-focusable inline-flex h-8 items-center rounded-full border px-3 text-[13px] font-medium transition-colors duration-150 ${
        pressed
          ? "border-transparent bg-[#F4F1E8] text-[#07080B]"
          : "border-white/[0.14] bg-transparent text-white/70 hover:border-white/[0.28] hover:text-white"
      }`;
  }
}

/** Single owner of every button in the consumer UI. */
export function ActionButton({
  variant,
  label,
  ariaLabel,
  href,
  pressed,
  onPress,
  leadingIcon = "none",
  autoFocus,
}: ActionButtonProps) {
  const icon = leadingIcon === "none" ? null : ICONS[leadingIcon];
  const cls = classes(variant, pressed);
  const extra = variant === "chip" ? { "aria-pressed": pressed ?? false } : {};
  if (href) {
    return (
      <Link href={href} aria-label={ariaLabel} onClick={onPress} autoFocus={autoFocus} className={cls} {...extra}>
        {icon}
        {label}
      </Link>
    );
  }
  return (
    <button type="button" aria-label={ariaLabel} onClick={onPress} autoFocus={autoFocus} className={cls} {...extra}>
      {icon}
      {label}
    </button>
  );
}
