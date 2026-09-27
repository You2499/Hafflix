"use client";

import React, { useMemo } from "react";

interface PasswordStrengthMeterProps {
  password?: string;
  className?: string;
}

export function PasswordStrengthMeter({ password = "", className = "" }: PasswordStrengthMeterProps) {
  const { score, label, colorClass } = useMemo(() => {
    if (!password) {
      return { score: 0, label: "Enter password", colorClass: "bg-[#262626]" };
    }

    let currentScore = 0;
    if (password.length >= 8) currentScore += 1;
    if (/[a-z]/.test(password) && /[A-Z]/.test(password)) currentScore += 1;
    if (/\d/.test(password)) currentScore += 1;
    if (/[^a-zA-Z0-9]/.test(password)) currentScore += 1;

    switch (currentScore) {
      case 1:
        return { score: 1, label: "Weak", colorClass: "bg-[#E60023]" };
      case 2:
        return { score: 2, label: "Fair", colorClass: "bg-[#F59E0B]" };
      case 3:
        return { score: 3, label: "Good", colorClass: "bg-[#10B981]" };
      case 4:
        return { score: 4, label: "Strong", colorClass: "bg-[#06B6D4]" };
      default:
        return { score: 0, label: "Too short", colorClass: "bg-[#E60023]" };
    }
  }, [password]);

  if (!password) return null;

  return (
    <div className={`w-full space-y-1.5 ${className}`}>
      <div className="flex items-center justify-between text-xs">
        <span className="text-[#737373]">Password strength:</span>
        <span
          className={`font-semibold tracking-wide ${
            score === 1
              ? "text-[#E60023]"
              : score === 2
                ? "text-[#F59E0B]"
                : score === 3
                  ? "text-[#10B981]"
                  : score === 4
                    ? "text-[#06B6D4]"
                    : "text-[#737373]"
          }`}
        >
          {label}
        </span>
      </div>
      <div className="grid grid-cols-4 gap-1.5 h-1.5">
        {[1, 2, 3, 4].map((step) => (
          <div
            key={step}
            className={`h-full rounded-full transition-all duration-300 ${
              score >= step ? colorClass : "bg-[#262626]"
            }`}
          />
        ))}
      </div>
    </div>
  );
}
