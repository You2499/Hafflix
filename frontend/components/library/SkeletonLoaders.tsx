"use client";

import React from "react";

export function SkeletonHero() {
  return (
    <section className="relative w-full border-b border-architectural-subtle bg-surface px-4 py-12 sm:px-6 md:py-16 lg:px-10">
      <div className="mx-auto flex max-w-[1440px] flex-col gap-8 md:flex-row md:items-center md:justify-between">
        <div className="max-w-3xl space-y-4">
          <div className="flex gap-2">
            <div className="h-5 w-24 rounded bg-card" />
            <div className="h-5 w-16 rounded bg-card" />
            <div className="h-5 w-28 rounded bg-card" />
          </div>
          <div className="h-10 sm:h-12 w-3/4 max-w-lg rounded bg-card" />
          <div className="h-4 w-full max-w-md rounded bg-card" />
          <div className="pt-2">
            <div className="h-9 w-32 rounded bg-card" />
          </div>
        </div>
        <div className="hidden md:block h-72 w-48 shrink-0 rounded-card bg-card aspect-[2/3]" />
      </div>
    </section>
  );
}

export function SkeletonMovieCard() {
  return (
    <div className="card-architectural flex flex-col overflow-hidden">
      <div className="aspect-[2/3] w-full bg-surface border-b border-architectural-subtle" />
      <div className="p-3.5 space-y-2">
        <div className="h-4 w-4/5 rounded bg-surface" />
        <div className="h-3 w-1/2 rounded bg-surface" />
        <div className="border-t border-architectural-subtle pt-2 flex justify-between">
          <div className="h-2.5 w-16 rounded bg-surface" />
          <div className="h-2.5 w-10 rounded bg-surface" />
        </div>
      </div>
    </div>
  );
}
