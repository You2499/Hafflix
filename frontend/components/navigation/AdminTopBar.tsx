"use client";

import React, { useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ChevronDown } from "lucide-react";
import { useGlobalTelemetry } from "@/hooks/useGlobalTelemetry";
import { getStageTitle } from "@/lib/stage-descriptors";
import { formatDuration } from "@/lib/formatters";

const TABS = [
  { id: "ingest", label: "Ingest", href: "/admin?tab=ingest" },
  { id: "processing", label: "Processing", href: "/admin?tab=processing" },
  { id: "library", label: "Library", href: "/admin?tab=library" },
  { id: "database", label: "Database", href: "/admin?tab=database" },
] as const;

export function AdminTopBar() {
  const searchParams = useSearchParams();
  const currentTab = searchParams.get("tab") || "ingest";
  const { activeJob, systemStatus, isServerHealthy, latencyMs } = useGlobalTelemetry();
  const [showStatusPopover, setShowStatusPopover] = useState(false);

  const normalized =
    currentTab === "queue" || currentTab === "processing"
      ? "processing"
      : currentTab === "metadata" || currentTab === "library"
        ? "library"
        : currentTab === "database"
          ? "database"
          : "ingest";

  return (
    <header
      className="sticky top-0 z-50 w-full bg-[#0F0F0F]"
      style={{ backgroundColor: "#0F0F0F", isolation: "isolate" }}
    >
      <div className="mx-auto flex h-16 max-w-[1280px] items-center justify-between gap-4 px-5 lg:px-6">
        <div className="flex min-w-0 items-center gap-6">
          <Link href="/admin?tab=ingest" aria-label="Hafflix admin home" className="flex shrink-0 items-center gap-2.5 rounded-md">
            <Image
              src="/hafflix-logo.png"
              alt="Hafflix"
              width={640}
              height={181}
              priority
              decoding="async"
              className="h-6 w-auto"
            />
            <span className="font-sans text-[13px] font-semibold text-white">Admin</span>
          </Link>

          <nav className="hidden min-w-0 items-center gap-1 md:flex" aria-label="Admin sections">
            {TABS.map((t) => {
              const active = normalized === t.id;
              return (
                <Link
                  key={t.id}
                  href={t.href}
                  aria-current={active ? "page" : undefined}
                  className={`flex h-16 items-center border-b-2 px-3 font-sans text-[13px] font-medium transition-colors duration-150 ease-out ${
                    active
                      ? "border-white text-white"
                      : "border-transparent text-[#A8A8A8] hover:text-white"
                  }`}
                >
                  {t.label}
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="flex items-center gap-3">
          {activeJob ? (
            <Link
              href={`/admin?tab=processing&jobId=${activeJob.id}`}
              className="sr-focusable relative flex h-9 items-center gap-2.5 overflow-hidden rounded-md border border-[#333333] bg-[#181818] px-3 transition-colors duration-150 ease-out hover:border-[#333333] hover:bg-[#222222]"
              title={`Open job in admin`}
            >
              <span className="h-2 w-2 shrink-0 rounded-full bg-[#E50914]" />
              <span className="max-w-[140px] truncate font-sans text-xs font-medium text-white sm:max-w-[180px]">
                {activeJob.title}
              </span>
              <span className="tnum font-sans text-[11px] font-semibold text-white">
                {getStageTitle(activeJob.currentStage)} {Math.round(activeJob.progressPercent)}%
              </span>
              {activeJob.etaSeconds ? (
                <span className="tnum hidden font-sans text-[11px] text-[#888888] sm:inline">
                  {formatDuration(activeJob.etaSeconds)}
                </span>
              ) : null}
              <span
                aria-hidden="true"
                className="absolute bottom-0 left-0 right-0 h-[2px] origin-left bg-white transition-transform duration-150 ease-linear"
                style={{ transform: `scaleX(${Math.max(0, Math.min(100, activeJob.progressPercent)) / 100})` }}
              />
            </Link>
          ) : (
            <div className="tnum hidden h-9 items-center gap-1.5 rounded-md border border-[#222222] bg-[#181818] px-2.5 font-sans text-[11px] text-[#888888] lg:flex">
              <span className="h-1.5 w-1.5 rounded-full bg-[#888888]" />
              <span>Idle</span>
            </div>
          )}

          <div className="relative">
            <button
              type="button"
              onClick={() => setShowStatusPopover((prev) => !prev)}
              className="sr-focusable flex h-9 items-center gap-2 rounded-md border border-[#222222] bg-[#181818] px-2.5 font-sans text-xs text-[#A8A8A8] transition-colors duration-150 ease-out hover:border-[#333333] hover:text-white"
              aria-expanded={showStatusPopover}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  isServerHealthy ? "bg-[#33D17A]" : "bg-[#FF4D4D]"
                }`}
              />
              <span className="tnum hidden font-sans text-[11px] sm:inline">
                {isServerHealthy ? "Ready" : "Disconnected"}
              </span>
              <ChevronDown className="h-3 w-3" />
            </button>

            {showStatusPopover && (
              <div className="absolute right-0 z-50 mt-2 w-72 rounded-xl border border-[#333333] bg-[#2A2A2A] p-4 font-sans">
                <div className="flex items-center justify-between border-b border-[#333333] pb-2">
                  <span className="font-sans text-caption-uppercase uppercase text-[#888888]">Status</span>
                  <span className="tnum font-sans text-[11px] text-[#A8A8A8]">
                    {latencyMs !== null ? `${latencyMs} ms` : "Ready"}
                  </span>
                </div>
                <div className="mt-3 space-y-2.5 font-sans text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-[#A8A8A8]">Engine</span>
                    <span className="text-white">Ready</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[#A8A8A8]">Storage</span>
                    <span className="tnum text-white">
                      {systemStatus.storage.freeFormatted}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[#A8A8A8]">Worker</span>
                    <span className="tnum text-white">
                      {systemStatus.worker.claimedBy || "Active"}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      <nav className="flex items-center gap-1 overflow-x-auto px-5 md:hidden" aria-label="Admin sections mobile">
        {TABS.map((t) => (
          <Link
            key={t.id}
            href={t.href}
            aria-current={normalized === t.id ? "page" : undefined}
            className={`whitespace-nowrap border-b-2 px-3 py-2 font-sans text-[13px] font-medium transition-colors duration-150 ease-out ${
              normalized === t.id
                ? "border-white text-white"
                : "border-transparent text-[#A8A8A8]"
            }`}
          >
            {t.label}
          </Link>
        ))}
      </nav>
    </header>
  );
}
