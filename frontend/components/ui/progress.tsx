"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

export interface ProgressProps extends React.HTMLAttributes<HTMLDivElement> {
  value?: number;
  bufferValue?: number;
}

export const Progress = React.forwardRef<HTMLDivElement, ProgressProps>(
  ({ className, value = 0, bufferValue = 0, ...props }, ref) => {
    const clamped = Math.min(100, Math.max(0, value));
    const clampedBuffer = Math.min(100, Math.max(0, bufferValue));

    return (
      <div
        ref={ref}
        role="progressbar"
        aria-valuenow={clamped}
        aria-valuemin={0}
        aria-valuemax={100}
        className={cn(
          "relative h-1.5 w-full overflow-hidden rounded-full bg-zinc-800/90 border border-zinc-800",
          className
        )}
        {...props}
      >
        {clampedBuffer > 0 && (
          <div
            className="absolute left-0 top-0 h-full rounded-full bg-zinc-700/50 transition-all duration-200"
            style={{ width: `${clampedBuffer}%` }}
          />
        )}
        <div
          className="h-full rounded-full bg-zinc-100 transition-all duration-200 ease-out"
          style={{ width: `${clamped}%` }}
        />
      </div>
    );
  }
);
Progress.displayName = "Progress";
