"use client";

import React, { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { Bookmark, History, LogOut, Search, Settings, Sparkles, X } from "lucide-react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { getViewerId } from "@/core/playback/watchState";
import { useAuth } from "@/components/auth/AuthProvider";
import { getAvatarInitial, getAvatarPalette } from "@/components/auth/ProfileAvatar";
import { useFeatureFlag } from "@/hooks/useFeatureFlag";

interface MastheadProps {
  searchQuery: string;
  onSearchChange: (query: string) => void;
  onOpenWatchlist?: () => void;
  onOpenHistory?: () => void;
  onOpenSettings?: () => void;
  onOpenTaste?: () => void;
  activeTab: GuideTab;
  onTabChange: (tab: GuideTab) => void;
}

export type GuideTab = "home" | "shows" | "movies";

const TABS: { id: GuideTab; label: string }[] = [
  { id: "home", label: "Home" },
  { id: "shows", label: "Shows" },
  { id: "movies", label: "Movies" },
];

function formatTenure(createdAt: number): string {
  const date = new Date(createdAt);
  const month = date.toLocaleDateString("en-US", { month: "long" });
  return `Member since ${month} ${date.getFullYear()}`;
}

export function Masthead({
  searchQuery,
  onSearchChange,
  onOpenWatchlist,
  onOpenHistory,
  onOpenSettings,
  onOpenTaste,
  activeTab,
  onTabChange,
}: MastheadProps) {
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const viewerId = getViewerId();
  const watchlistCount = useQuery(api.watchlist.count, { userId: viewerId });
  const { session, logout } = useAuth();
  const users = useQuery(api.users.list);
  const [menuOpen, setMenuOpen] = useState(false);
  // Mobile (<sm): the search field collapses to an icon per the responsive
  // spec and expands into a full-width row on tap — the bar itself never
  // scrolls horizontally.
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);

  const username = session?.username ?? "";
  const avatarPalette = getAvatarPalette(username || "?");
  // Hafflix Intelligence flag (Flags tab → hafflix-intelligence, realtime).
  // Default true while loading so the entry never flickers for enabled profiles.
  const intelligenceEnabled = useFeatureFlag("hafflix-intelligence", true);
  const avatarInitial = getAvatarInitial(username || "?");
  const liveUser = session
    ? users?.find(
        (u) =>
          String(u._id) === String(session.userId) ||
          u.username.toLowerCase() === session.username.toLowerCase(),
      )
    : undefined;
  const tenure = liveUser ? formatTenure(liveUser.createdAt) : null;

  // Escape closes the profile menu
  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [menuOpen]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable) ||
        target?.closest("dialog")
      ) {
        return;
      }

      if (e.key === "/") {
        e.preventDefault();
        if (window.matchMedia("(max-width: 639px)").matches) {
          // Icon-collapsed search on mobile: expand the full-width row
          // (its input autofocuses on mount) instead of focusing nothing.
          setMobileSearchOpen(true);
        } else {
          searchInputRef.current?.focus();
        }
      } else if ((e.key === "w" || e.key === "W") && onOpenWatchlist) {
        e.preventDefault();
        onOpenWatchlist();
      } else if ((e.key === "h" || e.key === "H") && onOpenHistory) {
        e.preventDefault();
        onOpenHistory();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onOpenWatchlist, onOpenHistory]);

  return (
    <header
      // Scrolls away with the page (never sticks). No resting gradient —
      // the ambient wash fills edge to edge, including behind this bar.
      className="relative top-0 z-40 w-full -mb-[72px] pt-4"
      style={{ isolation: "isolate" }}
    >
      <div className="flex h-16 w-full items-center justify-between gap-3 px-5 sm:gap-4 sm:px-8 md:px-10 lg:px-12 xl:px-14">
        {/* Brand Logo */}
        <Link
          href="/"
          aria-label="Hafflix home"
          className="rounded-md transition-opacity hover:opacity-85 shrink-0 outline-none"
        >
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
        </Link>

        {/* Section tabs (desktop: inline next to brand · no icons) */}
        <nav aria-label="Sections" className="hidden min-w-0 flex-1 items-center gap-1 lg:flex">
          {TABS.map((tab) => {
            const active = tab.id === activeTab;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onTabChange(tab.id)}
                aria-current={active ? "page" : undefined}
                className={`rounded-[8px] px-3.5 py-1.5 font-sans text-sm transition-colors duration-150 outline-none ${
                  active
                    ? "bg-white/10 font-semibold text-white"
                    : "font-medium text-[#A3A3A3] hover:bg-white/[0.06] hover:text-white"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </nav>

        {/* Action Cluster: Watchlist, Viewing History, Search, Profile */}

        {/* Action Cluster: Watchlist, Viewing History, Search, Profile */}
        <div className="flex items-center gap-2.5 sm:gap-3.5">
          {/* 1. Watchlist Button */}
          <button
            type="button"
            onClick={onOpenWatchlist}
            aria-label="Open Watchlist"
            aria-keyshortcuts="w"
            className="relative flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-full border border-[#2E2E2E] bg-[#141414] text-[#A3A3A3] transition-all duration-150 outline-none hover:bg-[#1C1C1C] hover:text-white focus-visible:bg-[#1C1C1C] focus-visible:text-white"
          >
            <Bookmark className="h-4 w-4" />
            {watchlistCount !== undefined && watchlistCount > 0 && (
              <span
                aria-hidden="true"
                className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-[#E60023] ring-2 ring-[#0A0A0A]"
              />
            )}
          </button>

          {/* 2. Viewing History Button */}
          <button
            type="button"
            onClick={onOpenHistory}
            aria-label="Open Viewing History"
            aria-keyshortcuts="h"
            className="flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-full border border-[#2E2E2E] bg-[#141414] text-[#A3A3A3] transition-all duration-150 outline-none hover:bg-[#1C1C1C] hover:text-white focus-visible:bg-[#1C1C1C] focus-visible:text-white"
          >
            <History className="h-4 w-4" />
          </button>

          {/* 3. Search Box (sm+: inline pill · mobile: icon that expands below) */}
          <div className="relative hidden items-center sm:flex md:w-72 lg:w-80 sm:w-60">
            <Search
              className="pointer-events-none absolute left-3.5 h-4 w-4 text-[#8E8E8E]"
              aria-hidden="true"
            />
            <input
              ref={searchInputRef}
              type="search"
              role="searchbox"
              aria-label="Search titles"
              aria-keyshortcuts="/"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  if (searchQuery) onSearchChange("");
                  else (e.target as HTMLElement).blur();
                }
              }}
              placeholder="Search titles..."
              className="h-10 w-full rounded-full border border-[#2E2E2E] bg-[#141414] pl-10 pr-10 font-sans text-base text-white placeholder:text-[#8E8E8E] transition-colors duration-150 outline-none hover:border-[#3A3A3A] focus:border-[#3A3A3A] focus:bg-[#1C1C1C]"
            />
            {searchQuery ? (
              <button
                type="button"
                aria-label="Reset query"
                onClick={() => {
                  onSearchChange("");
                  searchInputRef.current?.focus();
                }}
                className="absolute right-3 flex h-5 w-5 items-center justify-center rounded-[6px] text-[#8E8E8E] outline-none hover:text-white"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            ) : (
              <kbd
                aria-hidden="true"
                className="tnum pointer-events-none absolute right-3 flex h-4 w-4 items-center justify-center rounded border border-[#3A3A3A] bg-[#242424] font-mono text-[10px] text-[#8E8E8E]"
              >
                /
              </kbd>
            )}
          </div>

          {/* 3b. Mobile search icon (expands to full-width row below) */}
          <button
            type="button"
            onClick={() => setMobileSearchOpen((open) => !open)}
            aria-label="Search titles"
            aria-expanded={mobileSearchOpen}
            className="flex h-9 w-9 items-center justify-center rounded-full border border-[#2E2E2E] bg-[#141414] text-[#A3A3A3] transition-all duration-150 outline-none hover:border-[#444] hover:bg-[#1C1C1C] hover:text-white focus-visible:border-[#444] focus-visible:bg-[#1C1C1C] focus-visible:text-white sm:hidden"
          >
            <Search className="h-4 w-4" />
          </button>

          {/* 4. Profile avatar + account popover */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen((open) => !open)}
              aria-label={username ? `Account menu for ${username}` : "Account menu"}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              className="flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-full font-sans text-sm font-bold transition-all duration-150 outline-none hover:brightness-110 focus-visible:brightness-110"
              style={{ background: avatarPalette.gradient, color: avatarPalette.text }}
            >
              <span aria-hidden="true">{avatarInitial}</span>
            </button>

            {menuOpen && (
              <>
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label="Close account menu"
                  onClick={() => setMenuOpen(false)}
                  className="fixed inset-0 z-40 cursor-default bg-transparent outline-none"
                />
                <div
                  role="menu"
                  aria-label="Account"
                  className="absolute right-0 top-[calc(100%+8px)] z-50 w-64 overflow-hidden rounded-[14px] border border-[#2C2C2C] bg-[#141414] p-1.5 shadow-[0_20px_50px_rgba(0,0,0,0.95)] space-y-0.5"
                >
                  {/* Profile head */}
                  <div className="flex items-center gap-3 px-3.5 py-3 border-b border-[#242424] mb-1">
                    <div
                      aria-hidden="true"
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full font-sans text-xs font-bold"
                      style={{ background: avatarPalette.gradient, color: avatarPalette.text }}
                    >
                      {avatarInitial}
                    </div>
                    <div className="min-w-0">
                      <p className="truncate font-sans text-[13px] font-semibold capitalize text-white">
                        {username || "Profile"}
                      </p>
                      {tenure && (
                        <p className="mt-0.5 font-sans text-[11px] text-[#8E8E8E]">{tenure}</p>
                      )}
                    </div>
                  </div>

                  {/* Menu actions */}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenSettings?.();
                    }}
                    className="flex w-full items-center gap-2.5 rounded-[8px] px-3.5 py-2.5 text-left font-sans text-[13px] font-medium text-[#D4D4D4] transition-colors duration-150 ease-out outline-none hover:bg-[#1C1C1C] hover:text-white"
                  >
                    <Settings className="h-4 w-4 text-[#8E8E8E]" aria-hidden="true" />
                    Settings
                  </button>
                  {intelligenceEnabled && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        onOpenTaste?.();
                      }}
                      className="flex w-full items-center gap-2.5 rounded-[8px] px-3.5 py-2.5 text-left font-sans text-[13px] font-medium text-[#D4D4D4] transition-colors duration-150 ease-out outline-none hover:bg-[#1C1C1C] hover:text-white"
                    >
                      <Sparkles className="h-4 w-4 text-[#8E8E8E]" aria-hidden="true" />
                      Hafflix Intelligence
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      logout();
                    }}
                    className="flex w-full items-center gap-2.5 rounded-[8px] px-3.5 py-2.5 text-left font-sans text-[13px] font-medium text-[#A3A3A3] transition-colors duration-150 ease-out outline-none hover:bg-[#E60023]/10 hover:text-[#FF5C5C]"
                  >
                    <LogOut className="h-4 w-4" aria-hidden="true" />
                    Log out
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
      {/* Section tabs — second row below the bar (< lg · centered · no icons) */}
      <nav aria-label="Sections" className="flex items-center justify-center gap-1 px-5 pb-2.5 sm:px-8 md:px-10 lg:hidden">
        {TABS.map((tab) => {
          const active = tab.id === activeTab;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onTabChange(tab.id)}
              aria-current={active ? "page" : undefined}
              className={`rounded-[8px] px-3.5 py-1.5 font-sans text-sm transition-colors duration-150 outline-none ${
                active
                  ? "bg-white/10 font-semibold text-white"
                  : "font-medium text-[#A3A3A3] hover:bg-white/[0.06] hover:text-white"
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </nav>
      {/* Mobile full-width search row (icon-toggled, autofocused) */}
      {mobileSearchOpen && (
        <div className="px-5 pb-3 sm:hidden">
          <div className="relative flex items-center">
            <Search
              className="pointer-events-none absolute left-3.5 h-4 w-4 text-[#8E8E8E]"
              aria-hidden="true"
            />
            <input
              type="search"
              role="searchbox"
              aria-label="Search titles"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  if (searchQuery) onSearchChange("");
                  else setMobileSearchOpen(false);
                }
              }}
              placeholder="Search titles..."
              autoFocus
              className="h-10 w-full rounded-full border border-[#2E2E2E] bg-[#141414] pl-10 pr-10 font-sans text-base text-white placeholder:text-[#8E8E8E] transition-colors duration-150 outline-none hover:border-[#3A3A3A] focus:border-[#3A3A3A] focus:bg-[#1C1C1C]"
            />
            <button
              type="button"
              aria-label={searchQuery ? "Reset query" : "Close search"}
              onClick={() => {
                if (searchQuery) onSearchChange("");
                else setMobileSearchOpen(false);
              }}
              className="absolute right-3 flex h-5 w-5 items-center justify-center rounded-[6px] text-[#8E8E8E] outline-none hover:text-white"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
    </header>
  );
}
