"use client";

import React, { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { Bookmark, History, LogOut, Search, Settings, X } from "lucide-react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { getViewerId } from "@/core/playback/watchState";
import { useAuth } from "@/components/auth/AuthProvider";
import { getAvatarInitial, getAvatarPalette } from "@/components/auth/ProfileAvatar";

interface MastheadProps {
  searchQuery: string;
  onSearchChange: (query: string) => void;
  onOpenWatchlist?: () => void;
  onOpenHistory?: () => void;
  onOpenSettings?: () => void;
}

function formatTenure(createdAt: number): string {
  const days = Math.max(1, Math.floor((Date.now() - createdAt) / 86400000));
  if (days < 30) return `Member for ${days} day${days === 1 ? "" : "s"}`;
  const months = Math.floor(days / 30);
  if (months < 12) return `Member for ${months} month${months === 1 ? "" : "s"}`;
  const years = Math.floor(months / 12);
  return `Member for ${years} year${years === 1 ? "" : "s"}`;
}

export function Masthead({
  searchQuery,
  onSearchChange,
  onOpenWatchlist,
  onOpenHistory,
  onOpenSettings,
}: MastheadProps) {
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const viewerId = getViewerId();
  const watchlistCount = useQuery(api.watchlist.count, { userId: viewerId });
  const { session, logout } = useAuth();
  const users = useQuery(api.users.list);
  const [menuOpen, setMenuOpen] = useState(false);

  const username = session?.username ?? "";
  const avatarPalette = getAvatarPalette(username || "?");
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
        searchInputRef.current?.focus();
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

  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const handleScroll = () => {
      setScrolled(window.scrollY > 20);
    };
    handleScroll();
    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  return (
    <header
      className={`sticky top-0 z-40 h-16 w-full -mb-16 transition-all duration-300 ${
        scrolled
          ? "bg-[#0A0A0A]/90 shadow-[0_4px_24px_rgba(0,0,0,0.7)] backdrop-blur-md"
          : "bg-gradient-to-b from-black/85 via-black/35 to-transparent"
      }`}
      style={{ isolation: "isolate" }}
    >
      <div className="flex h-full w-full items-center justify-between gap-4 px-5 sm:px-8 md:px-10 lg:px-12 xl:px-14">
        {/* Brand Logo */}
        <Link
          href="/"
          aria-label="Hafflix home"
          className="rounded-md transition-opacity hover:opacity-85 shrink-0 outline-none"
        >
          <Image
            src="/hafflix-logo.png"
            alt="Hafflix"
            width={640}
            height={181}
            priority
            decoding="async"
            className="h-6 w-auto"
          />
        </Link>

        {/* Action Cluster: Watchlist, Viewing History, Search, Profile */}
        <div className="flex items-center gap-2.5 sm:gap-3.5">
          {/* 1. Watchlist Button */}
          <button
            type="button"
            onClick={onOpenWatchlist}
            aria-label="Open Watchlist"
            aria-keyshortcuts="w"
            title="Watchlist (W)"
            className="relative flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-full border border-[#2E2E2E] bg-[#141414] text-[#A3A3A3] transition-all duration-150 outline-none hover:border-[#444] hover:bg-[#1C1C1C] hover:text-white focus-visible:border-[#444] focus-visible:bg-[#1C1C1C] focus-visible:text-white"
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
            title="Viewing History (H)"
            className="flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-full border border-[#2E2E2E] bg-[#141414] text-[#A3A3A3] transition-all duration-150 outline-none hover:border-[#444] hover:bg-[#1C1C1C] hover:text-white focus-visible:border-[#444] focus-visible:bg-[#1C1C1C] focus-visible:text-white"
          >
            <History className="h-4 w-4" />
          </button>

          {/* 3. Search Box */}
          <div className="relative flex items-center w-40 sm:w-60 md:w-72 lg:w-80">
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
              className="h-9 sm:h-10 w-full rounded-full border border-[#2E2E2E] bg-[#141414] pl-9 sm:pl-10 pr-9 sm:pr-10 font-sans text-xs sm:text-sm text-white placeholder:text-[#8E8E8E] transition-all duration-150 outline-none hover:border-[#3A3A3A] focus:border-[#3A3A3A] focus:bg-[#1C1C1C]"
            />
            {searchQuery ? (
              <button
                type="button"
                aria-label="Reset query"
                onClick={() => {
                  onSearchChange("");
                  searchInputRef.current?.focus();
                }}
                className="absolute right-2.5 sm:right-3 flex h-5 w-5 items-center justify-center rounded-full text-[#8E8E8E] outline-none hover:text-white"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            ) : (
              <kbd
                aria-hidden="true"
                className="tnum pointer-events-none absolute right-3 hidden sm:flex h-4 w-4 items-center justify-center rounded border border-[#3A3A3A] bg-[#242424] font-mono text-[10px] text-[#8E8E8E]"
              >
                /
              </kbd>
            )}
          </div>

          {/* 4. Profile avatar + account popover */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen((open) => !open)}
              aria-label={username ? `Account menu for ${username}` : "Account menu"}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              title={username || "Account"}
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
                  className="absolute right-0 top-[calc(100%+10px)] z-50 w-64 overflow-hidden rounded-[16px] border border-[#262626] bg-[#141414] shadow-[0_24px_64px_rgba(0,0,0,0.85)]"
                >
                  {/* Profile head */}
                  <div className="flex items-center gap-3 px-4 py-4">
                    <div
                      aria-hidden="true"
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full font-sans text-sm font-bold"
                      style={{ background: avatarPalette.gradient, color: avatarPalette.text }}
                    >
                      {avatarInitial}
                    </div>
                    <div className="min-w-0">
                      <p className="truncate font-sans text-sm font-semibold capitalize text-white">
                        {username || "Profile"}
                      </p>
                      {tenure && (
                        <p className="mt-0.5 font-sans text-xs text-[#8E8E8E]">{tenure}</p>
                      )}
                    </div>
                  </div>

                  <div className="h-px bg-[#1E1E1E]" />

                  {/* Menu actions */}
                  <div className="p-2">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        onOpenSettings?.();
                      }}
                      className="flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left font-sans text-[13px] font-medium text-[#D4D4D4] transition-colors duration-150 ease-out outline-none hover:bg-white/5 hover:text-white"
                    >
                      <Settings className="h-4 w-4 text-[#8E8E8E]" aria-hidden="true" />
                      Settings
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        logout();
                      }}
                      className="flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left font-sans text-[13px] font-medium text-[#A3A3A3] transition-colors duration-150 ease-out outline-none hover:bg-[#E60023]/10 hover:text-[#FF5C5C]"
                    >
                      <LogOut className="h-4 w-4" aria-hidden="true" />
                      Log out
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}
