// frontend/components/ChunkErrorBoundary.tsx
"use client";

import React, { Component, ErrorInfo, ReactNode } from "react";

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
}

interface State {
  hasError: boolean;
  isChunkError: boolean;
}

export class ChunkErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, isChunkError: false };
  }

  static getDerivedStateFromError(error: Error): State {
    const isChunkError =
      error.name === "ChunkLoadError" ||
      error.message.includes("Loading chunk") ||
      error.message.includes("failed to fetch dynamically imported module");
    return { hasError: true, isChunkError };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("ChunkErrorBoundary caught an error:", error, errorInfo);
    if (
      error.name === "ChunkLoadError" ||
      error.message.includes("Loading chunk") ||
      error.message.includes("failed to fetch dynamically imported module")
    ) {
      // Check if we already tried reloading in this session
      const lastReload = sessionStorage.getItem("chunk_error_reload");
      const now = Date.now();
      if (!lastReload || now - parseInt(lastReload, 10) > 10000) {
        sessionStorage.setItem("chunk_error_reload", now.toString());
        console.warn("ChunkLoadError detected; refreshing page to load updated bundle hashes...");
        window.location.reload();
      }
    }
  }

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback;
      }
      return (
        <div className="flex flex-col items-center justify-center min-h-[50vh] p-8 text-center text-zinc-300">
          <h2 className="text-lg font-semibold text-white mb-2">Bundle Updated</h2>
          <p className="text-sm text-zinc-400 mb-4 max-w-md">
            The application bundle was updated after a server restart. Reload to sync with the latest build.
          </p>
          <button
            onClick={() => window.location.reload()}
            className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded-md text-sm transition-colors"
          >
            Reload Player
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
