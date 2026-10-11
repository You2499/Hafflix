"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Clapperboard, X } from "lucide-react";
import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useAuth } from "@/components/auth/AuthProvider";
import { apiFetch } from "@/lib/api-client";
import { PlayerShell } from "@/components/player/PlayerShell";
import type { TimelineMarker } from "@/components/player/SeekTimeline";
import type { LibraryAsset, PlaybackSource } from "@/types/v3";

interface CreditsSuggestion {
  suggested_start_seconds: number | null;
  confidence: string;
  reason: string;
  tail_run_seconds: number;
  scenes_analyzed: number;
  post_credit_candidate_seconds: number | null;
  stinger_spans: Array<{ start_seconds: number; end_seconds: number }>;
}

interface CreditsState {
  credits_start_seconds: number | null;
  has_post_credits: boolean;
  post_credit_stingers: Array<{ start_seconds: number; end_seconds: number | null }>;
  suggestion: CreditsSuggestion;
}

function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  return `${h > 0 ? `${h}:` : ""}${mm}:${String(sec).padStart(2, "0")}`;
}

export function CreditRollSection({
  library,
  selectedId,
}: {
  library: LibraryAsset[];
  selectedId: string | null;
}) {
  const selected = library.find((a) => a.id === selectedId) ?? null;
  const playable = selected && selected.masterManifestUrl ? selected : null;

  const { token } = useAuth();
  const createPlaybackTicket = useMutation(api.playback.createTicket);

  const [state, setState] = useState<CreditsState | null>(null);
  const [loading, setLoading] = useState(false);
  const [field, setField] = useState("");
  const [stingerRows, setStingerRows] = useState<Array<{ start: string; end: string }>>([]);
  const [postCredits, setPostCredits] = useState(false);
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState<"saved" | "cleared" | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [source, setSource] = useState<PlaybackSource | null>(null);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [seekTarget, setSeekTarget] = useState<number | null>(null);
  const [playbackTicket, setPlaybackTicket] = useState<string | null>(null);

  const savedTimer = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (savedTimer.current) window.clearTimeout(savedTimer.current);
    };
  }, []);

  const flashSaved = (kind: "saved" | "cleared") => {
    setJustSaved(kind);
    if (savedTimer.current) window.clearTimeout(savedTimer.current);
    savedTimer.current = window.setTimeout(() => setJustSaved(null), 2200);
  };

  const handleSeekTo = (seconds: number) => {
    const val = Math.round(seconds * 100) / 100;
    setField(String(val));
    setSeekTarget(val);
  };

  const load = useCallback(async (assetId: string) => {
    setLoading(true);
    setState(null);
    setStatus(null);
    try {
      const res = await apiFetch<CreditsState>(`/api/v3/assets/${assetId}/credits`);
      setState(res);
      setField(res.credits_start_seconds != null ? String(res.credits_start_seconds) : "");
      setStingerRows(
        res.post_credit_stingers.map((s) => ({
          start: String(s.start_seconds),
          end: s.end_seconds != null ? String(s.end_seconds) : "",
        })),
      );
      setPostCredits(res.has_post_credits);
    } catch {
      setStatus("Failed to load.");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadSource = useCallback(
    async (assetId: string) => {
      setSourceLoading(true);
      setSource(null);
      setPlaybackTicket(null);
      try {
        let authHeaders: Record<string, string> = {};
        let ticket: string | null = null;
        if (typeof sessionStorage !== "undefined") {
          ticket = sessionStorage.getItem(`hafflix_ticket_${assetId}`);
        }
        if (token) {
          try {
            const ticketRes = await createPlaybackTicket({ authToken: token, assetId });
            ticket = ticketRes.ticket;
            if (typeof sessionStorage !== "undefined") {
              sessionStorage.setItem(`hafflix_ticket_${assetId}`, ticket);
            }
          } catch (ticketErr) {
            console.warn("[CreditRollSection] Failed to mint playback ticket:", ticketErr);
          }
        }
        if (ticket) {
          setPlaybackTicket(ticket);
          authHeaders = {
            Authorization: `Bearer ${ticket}`,
            "x-playback-ticket": ticket,
          };
        }
        const res = await apiFetch<PlaybackSource>(
          `/api/v3/playback/${assetId}`,
          { headers: authHeaders, credentials: "include" },
          1,
          250,
          15000,
        );
        setSource(res);
      } catch {
        setStatus("Player failed to load.");
      } finally {
        setSourceLoading(false);
      }
    },
    [token, createPlaybackTicket],
  );

  useEffect(() => {
    if (playable) {
      void load(playable.id);
      void loadSource(playable.id);
    } else {
      setState(null);
      setSource(null);
      setPlaybackTicket(null);
      setSeekTarget(null);
      setField("");
      setStingerRows([]);
      setPostCredits(false);
    }
  }, [playable?.id, load, loadSource]);

  const save = async (clear = false) => {
    if (!playable) return;
    setSaving(true);
    setStatus(null);
    try {
      const stingerPairs = postCredits
        ? stingerRows
            .map((row) => {
              const start = Number(row.start);
              const endRaw = row.end.trim();
              if (!Number.isFinite(start) || start < 0) return null;
              const end = endRaw === "" ? null : Number(endRaw);
              if (end !== null && (!Number.isFinite(end) || end < 0)) return null;
              return end === null ? { start_seconds: start } : { start_seconds: start, end_seconds: end };
            })
            .filter((p): p is { start_seconds: number; end_seconds?: number } => p !== null)
        : [];
      const body = clear
        ? { credits_start_seconds: null, has_post_credits: false, post_credit_stingers: [] }
        : {
            credits_start_seconds: field.trim() === "" ? null : Number(field),
            has_post_credits: postCredits,
            post_credit_stingers: stingerPairs,
          };
      const res = await apiFetch<CreditsState>(`/api/v3/assets/${playable.id}/credits`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      setState(res);
      setField(res.credits_start_seconds != null ? String(res.credits_start_seconds) : "");
      setStingerRows(
        res.post_credit_stingers.map((s) => ({
          start: String(s.start_seconds),
          end: s.end_seconds != null ? String(s.end_seconds) : "",
        })),
      );
      setPostCredits(res.has_post_credits);
      flashSaved(clear ? "cleared" : "saved");
    } catch {
      setStatus("Save failed.");
    } finally {
      setSaving(false);
    }
  };

  const capture = useCallback(
    (seconds: number, kind: "credits" | "stinger") => {
      const value = String(Math.max(0, Math.round(seconds)));
      if (kind === "stinger") {
        setPostCredits(true);
        setStingerRows((prev) => {
          if (prev.some((r) => r.start.trim() !== "" && Math.abs(Number(r.start) - Number(value)) < 2)) {
            return prev;
          }
          return [...prev, { start: value, end: "" }];
        });
      } else {
        setField(value);
      }
    },
    [],
  );

  const suggestion = state?.suggestion;
  const fieldNum = field.trim() === "" ? null : Number(field);
  const stingerNums = stingerRows
    .map((r) => Number(r.start))
    .filter((n) => Number.isFinite(n) && n >= 0);

  // Markers mirror the working form — what you see on the bar is what saves.
  const markers: TimelineMarker[] = [];
  const placed: number[] = [];
  const place = (time: number | null, color: string, label: string) => {
    if (time == null || !Number.isFinite(time) || time < 0) return;
    if (placed.some((t) => Math.abs(t - time) < 2)) return;
    placed.push(time);
    markers.push({ time, color, label });
  };

  // 1. Marked credits: Green
  if (fieldNum != null) {
    const isNearSuggested =
      suggestion?.suggested_start_seconds != null &&
      Math.abs(fieldNum - suggestion.suggested_start_seconds) < 2;
    place(
      fieldNum,
      "#10B981",
      isNearSuggested
        ? `Credits ${formatClock(fieldNum)} (Suggested)`
        : `Credits ${formatClock(fieldNum)}`,
    );
  }

  // 2. AI Suggested credits: Amber (placed if field is empty or differs by >= 2s)
  if (suggestion?.suggested_start_seconds != null) {
    const isCoveredByField =
      fieldNum != null && Math.abs(fieldNum - suggestion.suggested_start_seconds) < 2;
    if (!isCoveredByField) {
      place(
        suggestion.suggested_start_seconds,
        "#F59E0B",
        `Suggested ${formatClock(suggestion.suggested_start_seconds)}`,
      );
    }
  }

  // 3. Stingers: Pink (only when postCredits is enabled)
  if (postCredits) {
    for (const s of stingerNums) {
      place(s, "#F472B6", `Stinger ${formatClock(s)}`);
    }
  }

  const startAt =
    fieldNum ?? suggestion?.suggested_start_seconds ?? state?.credits_start_seconds ?? null;

  return (
    <div className="space-y-4">
      <p className="font-sans text-caption-uppercase uppercase text-[#888888]">Credit roll detection</p>

      {!playable && (
        <p className="font-sans text-xs text-[#525252]">
          {selectedId ? "Selected title is not playable yet." : "Select a title above."}
        </p>
      )}
      {loading && <p className="font-sans text-xs text-[#8E8E8E]">Analyzing scenes…</p>}
      {status && <p className="font-sans text-xs text-[#A3A3A3]">{status}</p>}

      {playable && state && !loading && (
        <div className="space-y-3 rounded-[10px] border border-[#242424] bg-[#161616] p-4">
          <div className="flex items-center gap-2.5">
            <Clapperboard className="h-4 w-4 shrink-0 text-[#8E8E8E]" />
            <span className="min-w-0 flex-1 truncate font-sans text-sm font-semibold text-white">
              {playable.title}
            </span>
            <span
              className={`shrink-0 rounded-[6px] px-2 py-0.5 font-sans text-[11px] font-medium ${
                state.credits_start_seconds != null
                  ? "bg-emerald-500/10 text-emerald-400"
                  : "bg-white/[0.06] text-[#8E8E8E]"
              }`}
            >
              {state.credits_start_seconds != null
                ? `${formatClock(state.credits_start_seconds)}${state.has_post_credits ? " · Post" : ""}`
                : "Unmarked"}
            </span>
          </div>

          {state.suggestion.scenes_analyzed === 0 && (
            <p className="rounded-[8px] border border-amber-500/40 bg-amber-500/10 px-3 py-2 font-sans text-xs text-amber-300">
              No scene analysis for this title — detection can’t run. Re-process it first.
            </p>
          )}

          <div className="preview-player-frame relative aspect-video w-full overflow-hidden rounded-[10px] border border-[#262626] bg-black isolate">
            {sourceLoading && (
              <p className="absolute inset-0 flex items-center justify-center font-sans text-xs text-[#8E8E8E]">
                Loading player…
              </p>
            )}
            {source && (
              <PlayerShell
                key={playable.id}
                source={source}
                preview
                initialPositionSeconds={startAt}
                seekToSeconds={seekTarget}
                playbackTicket={playbackTicket ?? undefined}
                previewMarkers={markers}
                onPreviewCapture={capture}
                showStingerCapture={postCredits}
              />
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="font-sans text-xs text-[#8E8E8E]" htmlFor="credits-start-field">
              Credits start (s)
            </label>
            <input
              id="credits-start-field"
              value={field}
              onChange={(e) => setField(e.target.value)}
              inputMode="decimal"
              placeholder="e.g. 5871"
              className="tnum w-28 rounded-[6px] border border-[#333333] bg-[#0A0A0A] px-2.5 py-1.5 font-mono text-xs text-white outline-none focus:border-[#E60023]/60"
            />
            {suggestion?.suggested_start_seconds != null && (
              <button
                type="button"
                onClick={() => handleSeekTo(suggestion.suggested_start_seconds!)}
                title={`Seek and mark suggested credits at ${formatClock(suggestion.suggested_start_seconds)}`}
                className="tnum inline-flex items-center gap-1.5 rounded-[6px] border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 font-mono text-xs text-amber-300 hover:bg-amber-500/20 active:scale-95 transition-transform"
              >
                <span className="inline-block h-2 w-2 rounded-full bg-amber-400" />
                Suggested {formatClock(suggestion.suggested_start_seconds)}
              </button>
            )}
            <label className="flex cursor-pointer items-center gap-1.5 font-sans text-xs text-[#A3A3A3]">
              <input
                type="checkbox"
                checked={postCredits}
                onChange={(e) => setPostCredits(e.target.checked)}
                className="h-3.5 w-3.5 accent-[#E60023]"
              />
              Post-credit scene
            </label>
            {postCredits && (
              <button
                type="button"
                onClick={() => setStingerRows((prev) => [...prev, { start: "", end: "" }])}
                className="rounded-[6px] border border-[#333333] px-2.5 py-1.5 font-sans text-xs font-medium text-[#A3A3A3] hover:text-white"
              >
                + Stinger
              </button>
            )}
            <div className="ml-auto flex items-center gap-2">
              <button
                type="button"
                onClick={() => void save(true)}
                disabled={saving}
                className={`rounded-[6px] border px-2.5 py-1.5 font-sans text-xs font-medium disabled:opacity-50 ${
                  justSaved === "cleared"
                    ? "border-emerald-500/50 text-emerald-300"
                    : "border-[#333333] text-[#A3A3A3] hover:text-white"
                }`}
              >
                {saving ? "Saving…" : justSaved === "cleared" ? "Cleared ✓" : "Clear"}
              </button>
              <button
                type="button"
                onClick={() => void save(false)}
                disabled={saving}
                className={`rounded-[6px] px-3 py-1.5 font-sans text-xs font-semibold disabled:opacity-50 ${
                  justSaved === "saved"
                    ? "bg-emerald-500 text-white"
                    : "bg-white text-black hover:bg-[#E8E8E8]"
                }`}
              >
                {saving ? "Saving…" : justSaved === "saved" ? "Saved ✓" : "Save"}
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 pt-0.5 font-sans text-[11px] text-[#8E8E8E]">
            <div className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-[#10B981]" />
              <span>Marked credits</span>
            </div>
            {suggestion?.suggested_start_seconds != null && (
              <div className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-[#F59E0B]" />
                <span>AI Suggested credits</span>
              </div>
            )}
            {postCredits && (
              <div className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-[#F472B6]" />
                <span>Stinger</span>
              </div>
            )}
          </div>

          {postCredits && (
            <div className="space-y-2">
              {stingerRows.map((row, index) => {
                const savedEnd = state?.post_credit_stingers.find(
                  (s) => Math.abs(s.start_seconds - Number(row.start)) < 0.01,
                )?.end_seconds;
                const derivedEnd =
                  row.end.trim() !== ""
                    ? null
                    : (savedEnd ??
                      suggestion?.stinger_spans.find(
                        (sp) =>
                          Math.abs(sp.start_seconds - Number(row.start)) < 2 &&
                          Number(row.start) >= sp.start_seconds &&
                          Number(row.start) <= sp.end_seconds,
                      )?.end_seconds ??
                      null);
                return (
                <div key={index} className="flex items-center gap-2">
                  <label
                    className="font-sans text-xs text-[#8E8E8E]"
                    htmlFor={`stinger-field-${index}`}
                  >
                    Stinger {stingerRows.length > 1 ? index + 1 + " " : ""}(s)
                  </label>
                  <input
                    id={`stinger-field-${index}`}
                    value={row.start}
                    onChange={(e) =>
                      setStingerRows((prev) => prev.map((r, i) => (i === index ? { ...r, start: e.target.value } : r)))
                    }
                    inputMode="decimal"
                    placeholder="e.g. 6300"
                    className="tnum w-28 rounded-[6px] border border-[#333333] bg-[#0A0A0A] px-2.5 py-1.5 font-mono text-xs text-white outline-none focus:border-[#E60023]/60"
                  />
                  <span className="font-sans text-xs text-[#525252]">→</span>
                  <input
                    value={row.end}
                    onChange={(e) =>
                      setStingerRows((prev) => prev.map((r, i) => (i === index ? { ...r, end: e.target.value } : r)))
                    }
                    inputMode="decimal"
                    placeholder={derivedEnd != null ? formatClock(derivedEnd) : "auto"}
                    aria-label={`Stinger ${index + 1} end seconds`}
                    className="tnum w-28 rounded-[6px] border border-[#333333] bg-[#0A0A0A] px-2.5 py-1.5 font-mono text-xs text-white outline-none focus:border-[#E60023]/60"
                  />
                  <button
                    type="button"
                    onClick={() => setStingerRows((prev) => prev.filter((_, i) => i !== index))}
                    aria-label="Remove stinger"
                    className="flex h-7 w-7 items-center justify-center rounded-[6px] border border-[#2E2E2E] text-[#737373] hover:border-red-500/40 hover:text-red-400"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                );
              })}
              {suggestion?.post_credit_candidate_seconds != null && (
                <button
                  type="button"
                  onClick={() => {
                    const stingerSec = suggestion.post_credit_candidate_seconds!;
                    setStingerRows((prev) => [
                      ...prev,
                      { start: String(stingerSec), end: "" },
                    ]);
                    setSeekTarget(stingerSec);
                  }}
                  className="tnum rounded-[6px] border border-violet-500/40 bg-violet-500/10 px-2.5 py-1.5 font-mono text-xs text-violet-300 hover:bg-violet-500/20 active:scale-95 transition-transform"
                >
                  Possible stinger {formatClock(suggestion.post_credit_candidate_seconds)} — mark it
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
