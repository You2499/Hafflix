"use client";

import React from "react";
import Image from "next/image";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { useGlobalTelemetry } from "@/hooks/useGlobalTelemetry";
import { getStageTitle } from "@/lib/stage-descriptors";
import { formatDuration } from "@/lib/formatters";

const TABS = [
  { id: "ingest", label: "Ingest", href: "/admin?tab=ingest" },
  { id: "processing", label: "Processing", href: "/admin?tab=processing" },
  { id: "library", label: "Library", href: "/admin?tab=library" },
  { id: "database", label: "Database", href: "/admin?tab=database" },
  { id: "users", label: "Users", href: "/admin?tab=users" },
  { id: "intelligence", label: "Intelligence", href: "/admin?tab=intelligence" },
  { id: "flags", label: "Flags", href: "/admin?tab=flags" },
] as const;

export function AdminTopBar() {
  const searchParams = useSearchParams();
  const currentTab = searchParams.get("tab") || "ingest";
  const { activeJob } = useGlobalTelemetry();

  const normalized =
    currentTab === "queue" || currentTab === "processing"
      ? "processing"
      : currentTab === "metadata" || currentTab === "library"
        ? "library"
        : currentTab === "database"
          ? "database"
          : currentTab === "users"
            ? "users"
            : currentTab === "intelligence"
              ? "intelligence"
              : currentTab === "flags"
              ? "flags"
              : "ingest";

  return (
    <header
      className="sticky top-0 z-50 w-full bg-[#0F0F0F]"
      style={{ backgroundColor: "#0F0F0F", isolation: "isolate" }}
    >
      <div className="flex h-16 w-full items-center justify-between gap-4 px-6 lg:px-8 xl:px-10">
        <div className="flex min-w-0 items-center gap-6">
          <Link href="/admin?tab=ingest" aria-label="Hafflix admin home" className="flex shrink-0 items-center gap-2.5 rounded-md">
            <Image
              src="/hafflix-logo.png"
              unoptimized
              alt="Hafflix"
              width={640}
              height={181}
              priority
              decoding="async"
              className="h-6 w-auto"
            />
            <span className="font-sans text-[13px] font-semibold text-white">ADMIN</span>
          </Link>

          <nav className="hidden min-w-0 items-center gap-1 md:flex" aria-label="Admin sections">
            {TABS.map((t) => {
              const active = normalized === t.id;
              return (
                <Link
                  key={t.id}
                  href={t.href}
                  aria-current={active ? "page" : undefined}
                  className={`rounded-[8px] px-3.5 py-1.5 font-sans text-xs transition-colors duration-150 ${
                    active
                      ? "bg-white/10 font-semibold text-white"
                      : "font-medium text-[#A3A3A3] hover:bg-white/[0.06] hover:text-white"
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
              className="sr-focusable relative flex h-9 items-center gap-2.5 overflow-hidden rounded-[8px] border border-[#333333] bg-[#181818] px-3.5 transition-colors duration-150 ease-out hover:border-[#444444] hover:bg-[#222222]"
              title={`Open job in admin`}
            >
              <span className="h-2 w-2 shrink-0 rounded-full bg-[#E50914]" />
              <span className="max-w-[120px] truncate font-sans text-xs font-medium text-white sm:max-w-[160px]">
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
            <div className="tnum hidden h-9 items-center gap-1.5 rounded-[8px] border border-[#222222] bg-[#181818] px-3 font-sans text-[11px] text-[#888888] lg:flex">
              <span className="h-1.5 w-1.5 rounded-full bg-[#888888]" />
              <span>Idle</span>
            </div>
          )}

          <Link
            href="/"
            aria-label="Back to frontend"
            className="group flex h-9 items-center gap-1.5 rounded-[8px] border border-[#333333] bg-[#1A1A1A] px-3.5 font-sans text-xs font-semibold text-white transition-all duration-150 ease-out hover:border-[#555555] hover:bg-[#262626] hover:text-white shrink-0"
          >
            <ArrowLeft className="h-3.5 w-3.5 text-[#A8A8A8] transition-transform duration-150 group-hover:-translate-x-0.5" />
            <span>BACK</span>
          </Link>
        </div>
      </div>
      <nav className="flex items-center gap-1 overflow-x-auto px-6 md:hidden" aria-label="Admin sections mobile">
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
