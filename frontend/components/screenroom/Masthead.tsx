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
  const searchInputRef = useRef<HTMLInputElement | null>(null);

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
      searchInputRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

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
        <Link
          href="/"
          aria-label="Hafflix home"
          className="sr-focusable rounded-md transition-opacity hover:opacity-85"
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

        {/* Always accessible searchbox */}
        <div className="relative flex items-center w-56 sm:w-72 md:w-80">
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
            className="h-10 w-full rounded-full border border-[#2E2E2E] bg-[#141414] pl-10 pr-10 font-sans text-xs sm:text-sm text-white placeholder:text-[#8E8E8E] transition-all duration-150 outline-none focus:outline-none focus:ring-0 focus-visible:outline-none focus:border-white/40 focus:bg-[#1C1C1C]"
          />
          {searchQuery ? (
            <button
              type="button"
              aria-label="Reset query"
              onClick={() => {
                onSearchChange("");
                searchInputRef.current?.focus();
              }}
              className="sr-focusable absolute right-3 flex h-5 w-5 items-center justify-center rounded-full text-[#8E8E8E] hover:text-white"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : (
            <kbd
              aria-hidden="true"
              className="tnum pointer-events-none absolute right-3.5 hidden sm:flex h-4 w-4 items-center justify-center rounded border border-[#3A3A3A] bg-[#242424] font-mono text-[10px] text-[#8E8E8E]"
            >
              /
            </kbd>
          )}
        </div>
      </div>
    </header>
  );
}
