"use client";

import React from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Clapperboard, ArrowLeft, Users } from "lucide-react";
import { useAuth } from "./AuthProvider";

interface AdminNotFoundProps {
  reason: "signed-out" | "viewer";
}

/**
 * Designed 404 for /admin.
 * Rendered in place of the admin console when the current browser session
 * is not an administrator — flat canvas, 16px card geometry, and red
 * primary CTA matching the rest of Hafflix. No native elements.
 */
export function AdminNotFound({ reason }: AdminNotFoundProps) {
  const { session, logout } = useAuth();
  const router = useRouter();

  const handleSwitchProfile = () => {
    logout();
    router.push("/");
    router.refresh();
  };

  return (
    <div className="hx-full-height flex min-h-screen flex-col bg-[#0F0F0F] font-sans text-white select-none">
      {/* Minimal admin chrome — logo lockup only, no section nav */}
      <div className="flex h-16 w-full items-center px-6 lg:px-8 xl:px-10">
        <div className="flex items-center gap-2.5">
          <Image
            src="/hafflix-logo.png"
            unoptimized
            alt="Hafflix"
            width={640}
            height={181}
            priority
            className="h-6 w-auto"
          />
          <span className="font-sans text-[13px] font-semibold tracking-wide text-white">
            ADMIN
          </span>
        </div>
      </div>

      <main className="flex flex-1 items-center justify-center px-6 pb-16">
        <section
          role="region"
          aria-label="Admin page not found"
          className="flex w-full max-w-[500px] flex-col items-center px-6 py-14 text-center"
        >
          <p
            aria-hidden="true"
            className="tnum font-sans text-[70px] font-semibold leading-none tracking-[-1.2px] text-white"
          >
            404
          </p>

          <div className="mt-6 flex h-16 w-16 items-center justify-center rounded-[16px] bg-[#141414] text-[#8E8E8E] shadow-lg ring-1 ring-inset ring-white/[0.06]">
            <Clapperboard className="h-8 w-8 stroke-[1.5]" aria-hidden="true" />
          </div>

          <h1 className="mt-6 font-sans text-[22px] font-semibold tracking-[-0.3px] text-white">
            This reel is restricted.
          </h1>
          <p className="mt-2.5 max-w-[40ch] font-sans text-sm leading-relaxed text-[#8E8E8E]">
            {reason === "viewer" ? (
              <>
                Signed in as{" "}
                <span className="font-semibold capitalize text-[#D4D4D4]">
                  {session?.username ?? "viewer"}
                </span>{" "}
                (Viewer). The admin console is only visible to administrator
                sessions in this browser.
              </>
            ) : (
              <>
                No administrator session was found in this browser. Sign in with
                an admin profile to enter the console.
              </>
            )}
          </p>

          <div className="mt-8 flex w-full flex-col items-center gap-2.5 sm:flex-row sm:justify-center">
            <Link
              href="/"
              className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-md bg-[#E60023] px-4 font-sans text-[13px] font-semibold text-white transition-colors duration-150 ease-out outline-none hover:bg-[#CC001F] focus-visible:bg-[#CC001F] sm:w-auto sm:min-w-[160px]"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              Back to Cinema
            </Link>
            <button
              type="button"
              onClick={handleSwitchProfile}
              className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-md border border-[#333333] bg-[#1C1C1C] px-4 font-sans text-[13px] font-semibold text-white transition-colors duration-150 ease-out outline-none hover:bg-[#2A2A2A] focus-visible:bg-[#2A2A2A] sm:w-auto sm:min-w-[160px]"
            >
              <Users className="h-4 w-4 text-[#A3A3A3]" aria-hidden="true" />
              {reason === "viewer" ? "Switch Profile" : "View Profiles"}
            </button>
          </div>
        </section>
      </main>
    </div>
  );
}
