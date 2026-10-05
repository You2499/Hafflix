"use client";

import React, { forwardRef } from "react";
import { AlertCircle } from "lucide-react";

export interface CustomTextInputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string | null;
  helperText?: string;
  leftIcon?: React.ReactNode;
  rightAction?: React.ReactNode;
}

export const CustomTextInput = forwardRef<HTMLInputElement, CustomTextInputProps>(
  ({ label, error, helperText, leftIcon, rightAction, className = "", id, ...props }, ref) => {
    const inputId = id || (label ? label.toLowerCase().replace(/\s+/g, "-") : undefined);

    return (
      <div className="w-full text-left font-sans">
        {label && (
          <label
            htmlFor={inputId}
            className="block text-xs font-semibold uppercase tracking-wider text-[#A3A3A3] mb-1.5"
          >
            {label}
          </label>
        )}
        <div
          className={`relative flex items-center rounded-[10px] bg-[#141414] border transition-all duration-150 ${
            error
              ? "border-[#E60023] ring-1 ring-[#E60023]/40 shadow-[0_0_12px_rgba(230,0,35,0.15)]"
              : "border-[#262626] hover:border-[#383838] focus-within:border-[#E60023] focus-within:ring-1 focus-within:ring-[#E60023]/50 focus-within:shadow-[0_0_16px_rgba(230,0,35,0.12)]"
          }`}
        >
          {leftIcon && (
            <div className="pl-3.5 pr-1 text-[#737373] flex items-center justify-center shrink-0">
              {leftIcon}
            </div>
          )}
          <input
            ref={ref}
            id={inputId}
            className={`w-full bg-transparent px-3.5 py-2.5 text-base text-white placeholder-[#525252] outline-none appearance-none disabled:opacity-50 disabled:cursor-not-allowed ${
              leftIcon ? "pl-2" : ""
            } ${rightAction ? "pr-11" : ""} ${className}`}
            {...props}
          />
          {rightAction && (
            <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center justify-center">
              {rightAction}
            </div>
          )}
        </div>
        {error ? (
          <p className="mt-1.5 flex items-center gap-1.5 text-xs text-[#E60023]" role="alert">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span>{error}</span>
          </p>
        ) : helperText ? (
          <p className="mt-1.5 text-xs text-[#737373]">{helperText}</p>
        ) : null}
      </div>
    );
  }
);

CustomTextInput.displayName = "CustomTextInput";
