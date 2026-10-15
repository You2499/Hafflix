"use client";

import React, { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useAuth } from "@/components/auth/AuthProvider";
import { DialogShell } from "@/components/screenroom/primitives/DialogShell";
import { apiFetch } from "@/lib/api-client";

/**
 * Advanced embedding maintenance. Clearing a vector drops the title back to
 * Pending on the next radar fetch (votes in Convex are untouched — demand
 * signal is independent of vectors). Wipe clears everything at once.
 */
export function TunerClearModal({
  open,
  onClose,
  ranked,
  onCleared,
}: {
  open: boolean;
  onClose: () => void;
  ranked: Array<{ tmdb_id: number; title: string }>;
  onCleared: () => void;
}) {
  const [busyId, setBusyId] = useState<number | "wipe" | "reset" | null>(null);
  const [wipeArmed, setWipeArmed] = useState(false);
  const [resetArmed, setResetArmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resetDone, setResetDone] = useState(false);
  const { token } = useAuth();
  const preview = useQuery(api.tuner.purgePreview, token ? { authToken: token } : "skip");
  const purgeVotes = useMutation(api.tuner.purgeAll);

  const clearOne = async (tmdbId: number) => {
    if (busyId !== null) return;
    setBusyId(tmdbId);
    setError(null);
    try {
      await apiFetch(
        `/api/v3/assets/tuner/embeddings/${tmdbId}`,
        { method: "DELETE", cache: "no-store" },
        1,
        250,
        30_000,
      );
      onCleared();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Clear failed");
    } finally {
      setBusyId(null);
    }
  };

  const wipeAll = async () => {
    if (busyId !== null) return;
    if (!wipeArmed) {
      setWipeArmed(true);
      return;
    }
    setBusyId("wipe");
    setError(null);
    try {
      const res = await apiFetch<{ cleared: number }>(
        "/api/v3/assets/tuner/embeddings",
        { method: "DELETE", cache: "no-store" },
        1,
        250,
        60_000,
      );
      setWipeArmed(false);
      onCleared();
      if (res.cleared === 0) setError("Nothing stored — pool already empty.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Wipe failed");
    } finally {
      setBusyId(null);
    }
  };

  const fullReset = async () => {
    if (busyId !== null || !token) return;
    if (!resetArmed) {
      setResetArmed(true);
      return;
    }
    setBusyId("reset");
    setError(null);
    try {
      // Votes first (Convex demand signal), then pool rows (backend vectors).
      // Live useQuery subscriptions (votes, summary, Taste tab) update on
      // the mutation; onCleared re-derives pool + radar on top.
      await purgeVotes({ authToken: token });
      await apiFetch(
        "/api/v3/assets/tuner/pool",
        { method: "DELETE", cache: "no-store" },
        1,
        250,
        60_000,
      );
      setResetArmed(false);
      setResetDone(true);
      onCleared();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Full reset failed");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <DialogShell
      open={open}
      labelledBy="tuner-clear-title"
      width="sm"
      onClose={() => {
        setWipeArmed(false);
        setResetArmed(false);
        setResetDone(false);
        setError(null);
        onClose();
      }}
      className="max-h-[82vh] p-0 overflow-hidden"
    >
      <div className="flex max-h-[82vh] flex-col px-6 py-5 sm:px-8">
        <h2 id="tuner-clear-title" className="text-lg font-bold tracking-tight text-white">
          Clear embeddings
        </h2>
        <p className="mt-1 font-sans text-xs leading-relaxed text-[#888888]">
          Cleared titles fall back to Pending with their votes intact. Nothing here touches viewer votes.
        </p>

        <div className="scrollbar-none mt-4 min-h-0 flex-1 overflow-y-auto">
          {ranked.length === 0 ? (
            <p className="rounded-[8px] border border-[#2A2A2A] bg-[#1A1A1A] p-3 text-center font-sans text-[13px] text-[#888888]">
              Nothing ranked — pool is already empty.
            </p>
          ) : (
            <ul className="space-y-2">
              {ranked.map((r) => (
                <li
                  key={r.tmdb_id}
                  className="flex items-center gap-3 rounded-[10px] border border-[#2A2A2A] bg-[#1A1A1A] px-3 py-2"
                >
                  <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-white" title={r.title}>
                    {r.title}
                  </span>
                  <span className="tnum shrink-0 text-[11px] text-[#666666]">TMDB {r.tmdb_id}</span>
                  <button
                    type="button"
                    disabled={busyId !== null}
                    onClick={() => void clearOne(r.tmdb_id)}
                    className="h-8 shrink-0 rounded-[8px] border border-[#333333] bg-[#242424] px-3 font-sans text-[12px] font-medium text-white hover:bg-[#2A2A2A] disabled:opacity-40"
                  >
                    {busyId === r.tmdb_id ? "Clearing…" : "Remove"}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {error && <p className="mt-3 font-sans text-[12px] text-rose-300">{error}</p>}

        <div className="mt-4 border-t border-[#242424] pt-4">
          <button
            type="button"
            disabled={busyId !== null || ranked.length === 0}
            onClick={() => void wipeAll()}
            className={`h-10 w-full rounded-[8px] font-sans text-[13px] font-semibold transition-colors disabled:opacity-40 ${
              wipeArmed
                ? "bg-[#E60023] text-white hover:bg-[#CC001F]"
                : "border border-red-500/40 bg-red-500/10 text-red-300 hover:bg-red-500/20"
            }`}
          >
            {busyId === "wipe"
              ? "Wiping…"
              : wipeArmed
                ? `Click again to wipe all ${ranked.length} vectors`
                : "Wipe all embeddings"}
          </button>
        </div>

        <div className="mt-4 border-t border-[#242424] pt-4">
          <p className="font-sans text-[12px] font-semibold text-red-300">Full reset</p>
          <p className="mt-1 font-sans text-[11px] leading-relaxed text-[#888888]">
            Deletes every stored vector AND every viewer vote, so the next exploration feed starts from a
            clean dataset.{" "}
            {preview ? `${preview.votes} votes · ${preview.titles} titles on record.` : "Counting votes…"}
          </p>
          <button
            type="button"
            disabled={busyId !== null || !token}
            onClick={() => void fullReset()}
            className={`mt-2 h-10 w-full rounded-[8px] font-sans text-[13px] font-semibold transition-colors disabled:opacity-40 ${
              resetArmed
                ? "bg-[#E60023] text-white hover:bg-[#CC001F]"
                : "border border-red-500/40 bg-red-500/10 text-red-300 hover:bg-red-500/20"
            }`}
          >
            {busyId === "reset"
              ? "Resetting…"
              : resetDone
                ? "Reset done — dataset is clean"
                : resetArmed
                  ? "Click again to delete vectors + votes"
                  : "Reset vectors + votes"}
          </button>
        </div>
      </div>
    </DialogShell>
  );
}
