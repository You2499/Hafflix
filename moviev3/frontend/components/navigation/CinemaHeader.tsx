"use client";

import React, { useState, useRef, useEffect } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Cpu, HardDrive, Terminal, ChevronDown } from "lucide-react";
import { useGlobalTelemetry } from "@/hooks/useGlobalTelemetry";
import { getStageTitle } from "@/lib/stage-descriptors";
import { formatDuration } from "@/lib/formatters";

export function CinemaHeader() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const currentTab = searchParams.get("tab") || "ingest";
  const { activeJob, systemStatus, isServerHealthy, latencyMs } = useGlobalTelemetry();
  const [showStatusPopover, setShowStatusPopover] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  // Damped ETA: raw job ETA whipsaws as stage progress updates arrive —
  // EWMA + clamp keeps the header ticker steady.
  const etaEmaRef = useRef<number | null>(null);
  const [smoothEta, setSmoothEta] = useState<number | null>(activeJob?.etaSeconds ?? null);
  useEffect(() => {
    const raw = activeJob?.etaSeconds ?? null;
    if (raw == null) {
      setSmoothEta(null);
      etaEmaRef.current = null;
      return;
    }
    setSmoothEta((prev) => {
      const base = etaEmaRef.current ?? prev ?? raw;
      const blended = base + 0.3 * (raw - base);
      const clamped = Math.max(base * 0.7, Math.min(base * 1.3, blended));
      const next = Math.max(0, Math.round(clamped));
      etaEmaRef.current = next;
      return next;
    });
  }, [activeJob?.etaSeconds]);

  // Suppress persistent header on cinema playback routes to preserve zero-copy Metal presentation
  if (pathname.startsWith("/watch") || pathname.startsWith("/player")) {
    return null;
  }

  const isLibraryActive = pathname === "/";
  const isPipelineActive = pathname.startsWith("/admin") && currentTab !== "system";
  const isSystemActive = pathname.startsWith("/admin") && currentTab === "system";

  return (
    <header className="sticky top-0 z-40 w-full border-b border-architectural-subtle bg-surface/95 transition-colors">
      <div className="mx-auto flex h-14 max-w-[1440px] items-center justify-between px-4 sm:px-6 lg:px-10">
        {/* Left: Cinema Monogram Brand & Navigation Tabs */}
        <div className="flex items-center gap-6 lg:gap-10">
          <Link href="/" className="group flex items-center gap-2.5 outline-none">
            <div className="flex h-7 w-7 items-center justify-center rounded border border-architectural-subtle bg-card font-mono text-xs font-bold text-white transition-colors group-hover:border-architectural-hover group-hover:bg-card-hover">
              ❚❚
            </div>
            <div className="flex items-baseline gap-1.5">
              <span className="font-mono text-sm font-semibold tracking-display text-white">CINEMA</span>
              <span className="rounded border border-architectural-subtle bg-card px-1 py-0.5 font-mono text-[9px] font-semibold text-text-secondary">
                v3
              </span>
            </div>
          </Link>

          {/* Section Tabs */}
          <nav className="hidden md:flex items-center gap-1 font-medium text-xs">
            <Link
              href="/"
              className={`rounded px-3 py-1.5 transition-colors ${
                isLibraryActive
                  ? "bg-card text-white border border-architectural-subtle"
                  : "text-text-secondary hover:bg-card-hover hover:text-white"
              }`}
            >
              Library
            </Link>

            <Link
              href="/admin?tab=ingest"
              className={`rounded px-3 py-1.5 transition-colors ${
                isPipelineActive
                  ? "bg-card text-white border border-architectural-subtle"
                  : "text-text-secondary hover:bg-card-hover hover:text-white"
              }`}
            >
              Ingest & Pipeline
            </Link>

            <Link
              href="/admin?tab=system"
              className={`rounded px-3 py-1.5 transition-colors ${
                isSystemActive
                  ? "bg-card text-white border border-architectural-subtle"
                  : "text-text-secondary hover:bg-card-hover hover:text-white"
              }`}
            >
              System Status
            </Link>
          </nav>
        </div>

        {/* Right: Active Job Ticker & Server Health Badge */}
        <div className="flex items-center gap-3">
          {activeJob ? (
            <Link
              href={`/admin?tab=processing&jobId=${activeJob.id}`}
              className="group relative flex items-center gap-2.5 overflow-hidden rounded border border-status-active-border bg-status-active-bg px-3 py-1 text-xs text-text-primary transition-colors hover:bg-status-active-bg/80"
              title={`Stage: ${activeJob.currentStage} · Click to open live console`}
            >
              <span className="h-2 w-2 rounded-full bg-status-active" />

              <span className="max-w-[140px] truncate font-medium text-white sm:max-w-[180px]">
                {activeJob.title}
              </span>

              <span className="font-mono text-[11px] font-semibold text-status-active-text tabular-nums">
                {getStageTitle(activeJob.currentStage)} {Math.round(activeJob.progressPercent)}%
              </span>

              {smoothEta && (
                <span className="hidden sm:inline font-mono text-[10px] text-text-secondary tabular-nums">
                  • ETA {formatDuration(smoothEta)}
                </span>
              )}

              {/* 2px Micro-Progress Bar on bottom edge */}
              <div
                className="absolute bottom-0 left-0 right-0 h-[2px] bg-status-active origin-left will-change-transform transition-transform duration-100 ease-linear"
                style={{ transform: `scaleX(${Math.max(0, Math.min(100, activeJob.progressPercent)) / 100})` }}
              />
            </Link>
          ) : (
            <div className="hidden lg:flex items-center gap-1.5 rounded border border-architectural-subtle bg-card px-2.5 py-1 text-[11px] text-text-tertiary font-mono">
              <span className="h-1.5 w-1.5 rounded-full bg-text-tertiary" />
              <span>Pipeline Idle</span>
            </div>
          )}

          {/* Server Health & Hardware Badge */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowStatusPopover((prev) => !prev)}
              className="flex items-center gap-2 rounded border border-architectural-subtle bg-card px-2.5 py-1.5 text-xs text-text-secondary transition-colors hover:border-architectural-hover hover:bg-card-hover hover:text-white"
              aria-expanded={showStatusPopover}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  isServerHealthy ? "bg-status-completed" : "bg-status-failed"
                }`}
              />
              <span className="hidden sm:inline font-mono text-[11px] tabular-nums">
                {isServerHealthy ? "M2 VideoToolbox Ready" : "Server Disconnected"}
              </span>
              <ChevronDown className="h-3 w-3 text-text-secondary" />
            </button>

            {/* Health & Storage Telemetry Popover */}
            {showStatusPopover && (
              <div
                ref={popoverRef}
                className="absolute right-0 mt-2 w-72 rounded-card border border-architectural-subtle bg-surface p-4 text-xs z-50 animate-fade-in"
              >
                <div className="flex items-center justify-between border-b border-architectural-subtle pb-2">
                  <span className="font-mono text-[11px] uppercase tracking-wider text-text-tertiary">Engine Telemetry</span>
                  <span className="font-mono text-[10px] text-status-completed-light tabular-nums">
                    {latencyMs !== null ? `${latencyMs}ms latency` : "HTTP/2 Ready"}
                  </span>
                </div>

                <div className="mt-3 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-text-secondary">
                      <Cpu className="h-3.5 w-3.5 text-text-tertiary" /> Hardware Engine
                    </span>
                    <span className="font-mono text-white text-[11px]">M2 VideoToolbox</span>
                  </div>

                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-text-secondary">
                      <HardDrive className="h-3.5 w-3.5 text-text-tertiary" /> Media Storage
                    </span>
                    <span className="font-mono text-white text-[11px]">
                      {systemStatus.storage.freeFormatted}
                    </span>
                  </div>

                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-text-secondary">
                      <Terminal className="h-3.5 w-3.5 text-text-tertiary" /> Engine Claim
                    </span>
                    <span className="font-mono text-white text-[11px]">
                      {systemStatus.worker.claimedBy || "Engine Active"}
                    </span>
                  </div>
                </div>

                <div className="mt-3 border-t border-architectural-subtle pt-2 text-right">
                  <Link
                    href="/admin?tab=system"
                    onClick={() => setShowStatusPopover(false)}
                    className="font-mono text-[11px] text-status-active-light hover:underline"
                  >
                    View System Telemetry & Leases →
                  </Link>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}
