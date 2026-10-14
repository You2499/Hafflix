"use client";

import React from "react";
import { AnimatedDigit } from "@/components/player/PostCreditStingerPill";

/**
 * Credit-Pill digit flip for arbitrary values (counts, percents, scores).
 * Same tokens as the stinger countdown: 0.28s, popLayout, y-flip + rotateX,
 * [0.22,1,0.36,1], least-significant-digit-first stagger. Digits flip in
 * place on value change — layout never shifts (fixed per-digit slots).
 */
export function AnimatedNumber({
  value,
  className,
  digitClassName,
  ariaLabel,
}: {
  value: string | number;
  className?: string;
  digitClassName?: string;
  ariaLabel?: string;
}) {
  const chars = String(value).split("");
  return (
    <span
      className={`inline-flex items-center tnum ${className ?? ""}`}
      aria-label={ariaLabel ?? String(value)}
    >
      {chars.map((c, i) => (
        <AnimatedDigit
          key={`${i}-${c}`}
          char={c}
          order={chars.length - 1 - i}
          className={digitClassName}
        />
      ))}
    </span>
  );
}
