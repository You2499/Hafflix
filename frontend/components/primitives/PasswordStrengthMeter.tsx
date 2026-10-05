"use client";

import React, { useMemo } from "react";
import { evaluatePasswordEntropy } from "@/lib/password-entropy";

interface PasswordStrengthMeterProps {
  password?: string;
  className?: string;
  showFeedback?: boolean;
}

export function PasswordStrengthMeter({
  password = "",
  className = "",
  showFeedback = true,
}: PasswordStrengthMeterProps) {
  const analysis = useMemo(() => {
    return evaluatePasswordEntropy(password);
  }, [password]);

  if (!password) return null;

  return (
    <div className={`w-full space-y-1.5 ${className}`}>
      <div className="flex items-center justify-between text-xs">
        <span className="text-[#8E8E8E]">Password strength</span>
        <span
          className={`font-semibold tracking-wide ${
            analysis.score <= 1
              ? "text-[#E60023]"
              : analysis.score === 2
                ? "text-[#F59E0B]"
                : analysis.score === 3
                  ? "text-[#10B981]"
                  : "text-[#06B6D4]"
          }`}
        >
          {analysis.label}
        </span>
      </div>

      <div className="grid grid-cols-4 gap-1.5 h-1.5">
        {[1, 2, 3, 4].map((step) => (
          <div
            key={step}
            className={`h-full rounded-full transition-all duration-300 ${
              analysis.score >= step ? analysis.colorClass : "bg-[#262626]"
            }`}
          />
        ))}
      </div>

      {showFeedback && (analysis.warning || analysis.suggestion) && (
        <p className="text-[11px] text-[#A3A3A3] leading-snug pt-0.5">
          {analysis.warning && <span className="text-[#FF5C5C] font-medium mr-1.5">{analysis.warning}</span>}
          {analysis.suggestion && <span>{analysis.suggestion}</span>}
        </p>
      )}
    </div>
  );
}
