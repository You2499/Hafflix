"use client";

import React from "react";
import Link from "next/link";
import { AlertCircle, RotateCcw, Home } from "lucide-react";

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
        <div className="flex h-12 w-12 items-center justify-center rounded-full bg-amber-500/10 text-amber-400">
          <AlertCircle className="h-6 w-6" />
        </div>
        <h2 className="mt-4 text-lg font-semibold text-white">
          This title isn&apos;t ready yet
        </h2>
        <p className="mt-2 max-w-sm text-sm text-zinc-400">
          It&apos;s being prepared and will be available to watch soon.
        </p>
        <div className="mt-6">
          <Link
            href="/"
            className="flex items-center gap-2 rounded-full bg-white/[0.08] px-4 py-2 text-sm text-white transition-colors duration-100 hover:bg-white/[0.14]"
          >
            <Home className="h-4 w-4" />
            Back to Home
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center py-16 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-red-500/10 text-red-400">
        <AlertCircle className="h-6 w-6" />
      </div>
      <h3 className="mt-4 text-lg font-semibold text-white">{title}</h3>
      <p className="mt-2 max-w-sm text-sm text-zinc-400">{message}</p>
      <div className="mt-6 flex items-center gap-3">
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="flex items-center gap-2 rounded-full bg-white px-4 py-2 text-sm font-medium text-black transition-colors duration-100 hover:bg-zinc-200"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Retry
          </button>
        )}
        <Link
          href="/"
          className="flex items-center gap-2 rounded-full bg-white/[0.08] px-4 py-2 text-sm text-zinc-300 transition-colors duration-100 hover:bg-white/[0.14] hover:text-white"
        >
          <Home className="h-3.5 w-3.5" />
          Home
        </Link>
      </div>
    </div>
  );
}
