"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

interface RadioGroupContextType {
  value: string;
  onValueChange: (val: string) => void;
  name?: string;
}

const RadioGroupContext = React.createContext<RadioGroupContextType | null>(null);

export interface RadioGroupProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "onChange"> {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  name?: string;
}

export const RadioGroup = React.forwardRef<HTMLDivElement, RadioGroupProps>(
  ({ className, value: controlledValue, defaultValue = "", onValueChange, name, children, ...props }, ref) => {
    const [uncontrolledValue, setUncontrolledValue] = React.useState(defaultValue);
    const isControlled = controlledValue !== undefined;
    const value = isControlled ? controlledValue : uncontrolledValue;

    const handleValueChange = React.useCallback(
      (val: string) => {
        if (!isControlled) setUncontrolledValue(val);
        onValueChange?.(val);
      },
      [isControlled, onValueChange]
    );

    return (
      <RadioGroupContext.Provider value={{ value, onValueChange: handleValueChange, name }}>
        <div
          ref={ref}
          role="radiogroup"
          className={cn(
            "inline-flex items-center gap-1 rounded-xl border border-zinc-800 bg-zinc-900/90 p-1 select-none",
            className
          )}
          {...props}
        >
          {children}
        </div>
      </RadioGroupContext.Provider>
    );
  }
);
RadioGroup.displayName = "RadioGroup";

export interface RadioGroupItemProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  value: string;
}

export const RadioGroupItem = React.forwardRef<HTMLButtonElement, RadioGroupItemProps>(
  ({ className, value, children, disabled, ...props }, ref) => {
    const ctx = React.useContext(RadioGroupContext);
    if (!ctx) throw new Error("RadioGroupItem must be used within a RadioGroup");

    const isChecked = ctx.value === value;

    return (
      <button
        ref={ref}
        type="button"
        role="radio"
        aria-checked={isChecked}
        disabled={disabled}
        onClick={() => !disabled && ctx.onValueChange(value)}
        className={cn(
          "inline-flex items-center justify-center rounded-lg px-3 py-1.5 text-xs font-medium transition-all duration-150",
          "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zinc-400",
          "disabled:opacity-40 disabled:cursor-not-allowed",
          isChecked
            ? "bg-zinc-800 text-white shadow-xs border border-zinc-700/60"
            : "text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/40 border border-transparent",
          className
        )}
        {...props}
      >
        {children}
      </button>
    );
  }
);
RadioGroupItem.displayName = "RadioGroupItem";
