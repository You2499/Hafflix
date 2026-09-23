"use client";

import React, { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { Search, X } from "lucide-react";

interface MastheadProps {
  searchQuery: string;
  onSearchChange: (query: string) => void;
}

export function Masthead({ searchQuery, onSearchChange }: MastheadProps) {
  const [condensed, setCondensed] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = window.requestAnimationFrame(() => setCondensed(window.scrollY > 96));
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScroll);
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "/") return;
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
      e.preventDefault();
      setSearchOpen(true);
      window.requestAnimationFrame(() => searchInputRef.current?.focus());
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <header
      className={`sticky top-0 z-50 h-[72px] w-full transition-[background-color,border-color] duration-200 ${
        condensed
          ? "border-b border-white/[0.08] bg-[#0A0C10]/[.86] backdrop-blur-2xl"
          : "border-b border-transparent bg-transparent"
      }`}
    >
      <div className="mx-auto flex h-full max-w-[1440px] items-center justify-between gap-4 px-5 lg:px-16">
        <Link
          href="/"
          aria-label="Hafflix home"
          className="sr-focusable rounded-md transition-opacity hover:opacity-90"
        >
          <Image
            src="/hafflix-logo.png"
            alt="Hafflix"
            width={640}
            height={181}
            priority
            decoding="async"
            className={`w-auto transition-all duration-200 ${condensed ? "h-6" : "h-7"}`}
          />
        </Link>
        <div className="relative flex items-center" style={{ width: searchOpen ? 280 : 36 }}>
          {!searchOpen ? (
            <button
              type="button"
              aria-label="Open search"
              onClick={() => {
                setSearchOpen(true);
                window.requestAnimationFrame(() => searchInputRef.current?.focus());
              }}
              className="sr-focusable flex h-9 w-9 items-center justify-center rounded-full text-white/60 transition hover:text-white"
            >
              <Search className="h-5 w-5" aria-hidden="true" />
            </button>
          ) : (
            <>
              <Search className="pointer-events-none absolute left-3 h-4 w-4 text-white/50" aria-hidden="true" />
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
                    else {
                      setSearchOpen(false);
                      (e.target as HTMLElement).blur();
                    }
                  }
                }}
                onBlur={() => {
                  if (!searchQuery) setSearchOpen(false);
                }}
                placeholder="Search titles"
                className="sr-focusable h-9 w-full rounded-full border border-white/[0.12] bg-white/[0.08] pl-9 pr-9 text-sm text-white placeholder:text-white/40"
              />
              {searchQuery ? (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => onSearchChange("")}
                  className="sr-focusable absolute right-2 flex h-6 w-6 items-center justify-center rounded-full text-white/60 hover:text-white"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              ) : (
                <kbd aria-hidden="true" className="pointer-events-none absolute right-3 flex h-5 w-5 items-center justify-center rounded bg-white/[0.08] font-mono text-[11px] text-white/45">
                  /
                </kbd>
              )}
            </>
          )}
        </div>
      </div>
    </header>
  );
}
