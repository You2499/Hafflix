"use client";

import React from "react";
import { AlertCircle } from "lucide-react";
import { ActionButton } from "@/components/screenroom/primitives/ActionButton";

interface ErrorStateProps {
  title?: string;
  message: string;
  statusCode?: number;
  assetId?: string;
  onRetry?: () => void;
}

export function ErrorState({
  title = "Something went wrong",
  message,
  statusCode,
  onRetry,
}: ErrorStateProps) {
  const isProcessing =
    statusCode === 409 ||
    message.toLowerCase().includes("processing");

  if (isProcessing) {
    return (
      <div className="flex flex-col items-center py-16 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[#222222] text-[#A8A8A8]">
          <AlertCircle className="h-6 w-6" />
        </div>
        <h2 className="mt-4 font-sans text-title-md text-white">
          Not ready yet
        </h2>
        <p className="mt-2 max-w-sm font-sans text-body-md text-[#A8A8A8]">
          This title is still being prepared.
        </p>
        <div className="mt-6">
          <ActionButton
            variant="secondary"
            size="md"
            label="Back to home"
            ariaLabel="Back to home"
            href="/"
          />
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center py-16 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[#222222] text-[#FF5C5C]">
        <AlertCircle className="h-6 w-6" />
      </div>
      <h3 className="mt-4 font-sans text-title-md text-white">{title}</h3>
      <p className="mt-2 max-w-sm font-sans text-body-md text-[#A8A8A8]">{message}</p>
      <div className="mt-6 flex items-center gap-3">
        {onRetry && (
          <ActionButton
            variant="primary"
            size="md"
            label="Retry"
            ariaLabel="Retry"
            onPress={onRetry}
          />
        )}
        <ActionButton
          variant="secondary"
          size="md"
          label="Home"
          ariaLabel="Home"
          href="/"
        />
      </div>
    </div>
  );
}
