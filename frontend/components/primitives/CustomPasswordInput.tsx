"use client";

import React, { forwardRef, useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { CustomTextInput, CustomTextInputProps } from "./CustomTextInput";

export type CustomPasswordInputProps = Omit<CustomTextInputProps, "type" | "rightAction">;

export const CustomPasswordInput = forwardRef<HTMLInputElement, CustomPasswordInputProps>(
  (props, ref) => {
    const [visible, setVisible] = useState(false);

    return (
      <CustomTextInput
        ref={ref}
        type={visible ? "text" : "password"}
        rightAction={
          <button
            type="button"
            tabIndex={-1}
            onClick={() => setVisible((prev) => !prev)}
            aria-label={visible ? "Hide password" : "Show password"}
            className="flex h-8 w-8 items-center justify-center rounded-[6px] text-[#737373] hover:text-white hover:bg-white/5 active:bg-white/10 transition-colors focus:outline-none"
          >
            {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </button>
        }
        className="tracking-wider"
        {...props}
      />
    );
  }
);

CustomPasswordInput.displayName = "CustomPasswordInput";
