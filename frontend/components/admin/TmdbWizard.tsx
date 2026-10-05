"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Clapperboard, Loader2, X } from "lucide-react";
import { CheckRow } from "@/components/primitives/CheckRow";

interface TmdbWizardProps {
  assetId: string;
  assetTitle: string;
  assetYear: number | null;
  isOpen: boolean;
  onClose: () => void;
  onImported: () => void;
}

interface SearchHit {
  tmdb_id: number;
  title: string;
  release_date: string | null;
  overview: string;
  poster_preview_url: string | null;
  backdrop_preview_url: string | null;
  vote_average: number;
  vote_count: number;
}

interface PreviewData {
  tmdb_id: number;
  title: string;
  tagline: string;
  overview: string;
  release_date: string | null;
  runtime_min: number | null;
  genres: string[];
  vote_average: number;
  vote_count: number;
  poster_preview_url: string | null;
  backdrop_preview_url: string | null;
  cast: Array<{ name: string; character: string; profile_preview_url: string | null; order: number }>;
  crew: Array<{ name: string; job: string }>;
}

const SECTIONS = [
  { id: "details", label: "Details", hint: "Title, year, runtime, genres, rating" },
  { id: "synopsis", label: "Synopsis", hint: "Overview text" },
  { id: "cast", label: "Cast", hint: "Top billed with headshots" },
  { id: "poster", label: "Poster", hint: "Replaces cover art" },
  { id: "backdrop", label: "Backdrop", hint: "Background" },
] as const;

/** TMDB import wizard (Metadata tab only): find → preview → choose → import. */
export function TmdbWizard({ assetId, assetTitle, assetYear, isOpen, onClose, onImported }: TmdbWizardProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [query, setQuery] = useState(assetTitle);
  const [year, setYear] = useState(assetYear ? String(assetYear) : "");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [checked, setChecked] = useState<Record<string, boolean>>({
    details: true,
    synopsis: true,
    cast: true,
    poster: false,
    backdrop: false,
  });
  const [busy, setBusy] = useState<"search" | "preview" | "import" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ applied: string[]; warnings: string[] } | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const previewDialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (isOpen && !dialog.open) {
      setQuery(assetTitle);
      setYear(assetYear ? String(assetYear) : "");
      setHits([]);
      setSelectedId(null);
      setPreview(null);
      setResult(null);
      setError(null);
      dialog.showModal();
    }
    if (!isOpen && dialog.open) dialog.close();
  }, [isOpen, assetTitle, assetYear]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const onCancel = (e: Event) => {
      e.preventDefault();
      onClose();
    };
    const onClick = (e: MouseEvent) => {
      if (e.target === dialog) onClose();
    };
    dialog.addEventListener("cancel", onCancel);
    dialog.addEventListener("click", onClick);
    return () => {
      dialog.removeEventListener("cancel", onCancel);
      dialog.removeEventListener("click", onClick);
    };
  }, [onClose]);

  const handleSearch = useCallback(async () => {
    setBusy("search");
    setError(null);
    setPreview(null);
    setSelectedId(null);
    try {
      let q = query.trim();
      let y = year.trim();
      const parenMatch = q.match(/\((\d{4})\)/) || q.match(/\b(19\d{2}|20\d{2})\b/);
      if (parenMatch && !y) {
        y = parenMatch[1];
        q = q.replace(parenMatch[0], "").replace(/\(\s*\)/, "").trim();
        setQuery(q);
        setYear(y);
      }
      const params = new URLSearchParams({ query: q });
      if (/^\d{4}$/.test(y)) params.set("year", y);
      const res = await fetch(`/api/v3/assets/${assetId}/tmdb/search?${params.toString()}`, { cache: "no-store" });
      if (res.status === 503) throw new Error("TMDB is not configured on the server");
      if (!res.ok) throw new Error(`Search failed: HTTP ${res.status}`);
      setHits((await res.json()) as SearchHit[]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Search failed");
    } finally {
      setBusy(null);
    }
  }, [assetId, query, year]);

  const handlePreview = useCallback(async (tmdbId: number) => {
    setSelectedId(tmdbId);
    setResult(null);
    setPreviewOpen(true);
    setBusy("preview");
    setError(null);
    try {
      const res = await fetch(`/api/v3/assets/${assetId}/tmdb/preview?tmdb_id=${tmdbId}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`Preview failed: HTTP ${res.status}`);
      setPreview((await res.json()) as PreviewData);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Preview failed");
    } finally {
      setBusy(null);
    }
  }, [assetId]);

  // Inner preview dialog lifecycle (nested modal inside the wizard).
  useEffect(() => {
    const dialog = previewDialogRef.current;
    if (!dialog) return;
    if (previewOpen && !dialog.open) dialog.showModal();
    if (!previewOpen && dialog.open) dialog.close();
  }, [previewOpen]);

  useEffect(() => {
    const dialog = previewDialogRef.current;
    if (!dialog) return;
    const onCancel = (e: Event) => {
      e.preventDefault();
      setPreviewOpen(false);
    };
    const onClick = (e: MouseEvent) => {
      if (e.target === dialog) setPreviewOpen(false);
    };
    dialog.addEventListener("cancel", onCancel);
    dialog.addEventListener("click", onClick);
    return () => {
      dialog.removeEventListener("cancel", onCancel);
      dialog.removeEventListener("click", onClick);
    };
  }, []);

  const handleImport = useCallback(async () => {
    if (selectedId == null) return;
    const fields = SECTIONS.map((s) => s.id).filter((id) => checked[id]);
    if (fields.length === 0) {
      setError("Choose at least one section to import");
      return;
    }
    setBusy("import");
    setError(null);
    try {
      const res = await fetch(`/api/v3/assets/${assetId}/tmdb/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tmdb_id: selectedId, fields }),
      });
      if (!res.ok) throw new Error(`Import failed: HTTP ${res.status}`);
      const data = (await res.json()) as { applied: string[]; warnings: string[] };
      setResult(data);
      onImported();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Import failed");
    } finally {
      setBusy(null);
    }
  }, [assetId, selectedId, checked, onImported]);

  const toggle = (id: string) => setChecked((prev) => ({ ...prev, [id]: !prev[id] }));

  return (
    <>
    <dialog
      ref={dialogRef}
      aria-labelledby="hx-tmdb-title"
      className="open:animate-sr-dialog m-auto w-full max-w-[720px] rounded-[16px] border border-[#222222] bg-[#181818] text-white backdrop:bg-black/70"
    >
      <div className="flex max-h-[86vh] flex-col overflow-hidden">
        <div className="flex items-center justify-between border-b border-[#222222] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <Clapperboard className="h-4 w-4 text-white" aria-hidden="true" />
            <h2 id="hx-tmdb-title" className="font-sans text-[15px] font-semibold text-white">
              Import from TMDB
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close TMDB import"
            className="sr-focusable flex h-8 w-8 items-center justify-center rounded-[8px] border border-[#2C2C2C] bg-[#1A1A1A] text-[#A8A8A8] transition-colors duration-150 ease-out hover:border-[#383838] hover:bg-[#222222] hover:text-white"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-4 overflow-y-auto p-5">
          {error && (
            <p className="rounded-[8px] border border-[#FF4D4D]/40 bg-[#FF4D4D]/10 px-3 py-2 font-sans text-xs text-white">{error}</p>
          )}

          <div className="flex gap-2">
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleSearch();
              }}
              placeholder="Movie title"
              aria-label="Movie title to search"
              className="h-10 flex-1 rounded-[8px] border border-[#333333] bg-[#000000] px-3 font-sans text-[13px] text-white placeholder:text-[#666666]"
            />
            <input
              type="text"
              inputMode="numeric"
              value={year}
              onChange={(e) => setYear(e.target.value.replace(/\D/g, "").slice(0, 4))}
              placeholder="Year"
              aria-label="Release year"
              className="h-10 w-20 rounded-[8px] border border-[#333333] bg-[#000000] px-3 font-sans tnum text-[13px] text-white placeholder:text-[#666666]"
            />
            <button
              type="button"
              disabled={busy === "search" || !query.trim()}
              onClick={() => void handleSearch()}
              className="sr-focusable flex h-10 items-center gap-2 rounded-[8px] bg-white px-4 font-sans text-[13px] font-semibold text-black transition-colors duration-150 ease-out hover:bg-[#E8E8E8] disabled:opacity-40"
            >
              {busy === "search" && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              Find
            </button>
          </div>

          {hits.length > 0 && (
            <div className="space-y-2" role="radiogroup" aria-label="Matching titles">
              {hits.map((hit) => (
                <button
                  key={hit.tmdb_id}
                  type="button"
                  role="radio"
                  aria-checked={selectedId === hit.tmdb_id}
                  onClick={() => void handlePreview(hit.tmdb_id)}
                  className={`sr-focusable flex w-full items-center gap-3 rounded-[10px] border p-3 text-left transition-colors duration-150 ease-out ${
                    selectedId === hit.tmdb_id
                      ? "border-white bg-white/5"
                      : "border-[#222222] bg-[#0F0F0F] hover:border-[#333333]"
                  }`}
                >
                  {hit.poster_preview_url ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={hit.poster_preview_url} alt="" className="h-20 w-[53px] shrink-0 rounded-[6px] object-cover" loading="lazy" />
                  ) : (
                    <div className="flex h-20 w-[53px] shrink-0 items-center justify-center rounded-[6px] bg-[#222222] p-1.5" aria-hidden="true">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src="/hafflix-logo.png"
                        alt=""
                        draggable={false}
                        className="max-h-5 max-w-full object-contain opacity-60"
                      />
                    </div>
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-bold text-white">
                      {hit.title}
                      {hit.release_date ? <span className="ml-2 font-sans tnum text-xs font-normal text-white/60">{hit.release_date.slice(0, 4)}</span> : null}
                    </span>
                    <span className="mt-1 line-clamp-2 block text-xs leading-relaxed text-white/60">{hit.overview || "No synopsis."}</span>
                    {hit.vote_average > 0 && (
                      <span className="tnum mt-1 block font-sans text-[11px] text-white">
                        {hit.vote_average.toFixed(1)} · {hit.vote_count} votes
                      </span>
                    )}
                  </span>
                  {busy === "preview" && selectedId === hit.tmdb_id && (
                    <Loader2 className="h-4 w-4 shrink-0 text-white/60 animate-spin" aria-hidden="true" />
                  )}
                </button>
              ))}
            </div>
          )}

          {preview && selectedId != null && (
            <p className="rounded-[8px] border border-[#222222] bg-[#0F0F0F] px-3 py-2 font-sans text-xs text-[#A8A8A8]">
              Choose sections, then import.
            </p>
          )}
        </div>
      </div>
    </dialog>

      <dialog
        ref={previewDialogRef}
        aria-labelledby="hx-tmdb-preview-title"
        className="open:animate-sr-dialog m-auto w-full max-w-[640px] rounded-[16px] border border-[#222222] bg-[#181818] text-white backdrop:bg-black/70"
      >
        <div className="max-h-[84vh] space-y-3 overflow-y-auto p-5">
          <div className="flex items-center justify-between">
            <h3 id="hx-tmdb-preview-title" className="font-sans text-[15px] font-semibold text-white">
              {preview?.title ?? "Preview"}
            </h3>
            <button
              type="button"
              onClick={() => setPreviewOpen(false)}
              aria-label="Back to results"
              className="sr-focusable flex h-8 w-8 items-center justify-center rounded-[8px] border border-[#2C2C2C] bg-[#1A1A1A] text-[#A8A8A8] transition-colors duration-150 ease-out hover:border-[#383838] hover:bg-[#222222] hover:text-white"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          {busy === "preview" && !preview ? (
            <p className="flex items-center gap-2 font-sans text-sm text-white/60">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              Loading…
            </p>
          ) : preview ? (
            <>
              <div>
                {preview.tagline && <p className="text-[13px] italic text-white/60">{preview.tagline}</p>}
                <p className="mt-1 font-sans tnum text-xs tabular-nums text-white/60">
                  {[preview.release_date?.slice(0, 4), preview.runtime_min ? `${preview.runtime_min} min` : null, preview.genres.join(" · ")].filter(Boolean).join(" · ")}
                </p>
                <p className="mt-2 line-clamp-3 text-[13px] leading-relaxed text-white/70">{preview.overview}</p>
              </div>
              {preview.cast.length > 0 && (
                <div>
                  <p className="font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-white/45">Cast</p>
                  <div className="scrollbar-none mt-2 flex gap-2.5 overflow-x-auto pb-1">
                    {preview.cast.slice(0, 8).map((member) => (
                      <div key={`${member.name}-${member.order}`} className="w-[68px] shrink-0 text-center">
                        {member.profile_preview_url ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={member.profile_preview_url} alt="" loading="lazy" className="h-[68px] w-[68px] rounded-full object-cover" />
                        ) : (
                          <div className="flex h-[68px] w-[68px] items-center justify-center rounded-full bg-[#222222] font-sans tnum text-sm text-white/45" aria-hidden="true">
                            {member.name.charAt(0)}
                          </div>
                        )}
                        <p className="mt-1 truncate text-[11px] font-semibold text-white">{member.name}</p>
                        <p className="truncate text-[10px] text-white/60">{member.character}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <div className="space-y-1.5 border-t border-[#222222] pt-3">
                <p className="font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-white/45">Import sections</p>
                {SECTIONS.map((section) => (
                  <CheckRow
                    key={section.id}
                    checked={!!checked[section.id]}
                    onToggle={() => toggle(section.id)}
                    title={section.label}
                    desc={section.hint}
                  />
                ))}
              </div>
              <button
                type="button"
                disabled={busy === "import" || selectedId == null}
                onClick={() => void handleImport()}
                className={`sr-focusable relative flex h-10 w-full items-center justify-center gap-2 overflow-hidden rounded-[8px] bg-white px-4 font-sans text-[13px] font-semibold text-black transition-all duration-150 ease-out ${
                  selectedId == null
                    ? "opacity-40 cursor-not-allowed"
                    : busy === "import"
                      ? "cursor-wait"
                      : "hover:bg-[#E8E8E8]"
                }`}
              >
                {busy === "import" && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-0 bg-black/15 animate-pulse"
                  />
                )}
                {busy === "import" && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-0 -translate-x-full animate-shimmer bg-gradient-to-r from-transparent via-black/20 to-transparent"
                  />
                )}
                <span className="relative z-10 flex items-center gap-2">
                  {busy === "import" && <Loader2 className="h-4 w-4 animate-spin text-black" aria-hidden="true" />}
                  {busy === "import" ? "Importing metadata & artwork…" : "Import"}
                </span>
              </button>
              {result && (
                <div className="rounded-[8px] border border-[#222222] bg-[#0F0F0F] p-3 text-xs">
                  <p className="font-sans font-semibold text-[#33D17A]">
                    Applied: {result.applied.length > 0 ? result.applied.join(", ") : "nothing"}
                  </p>
                  {result.warnings.map((warning) => (
                    <p key={warning} className="mt-1 font-sans text-[#F59E0B]">{warning}</p>
                  ))}
                </div>
              )}
            </>
          ) : null}
        </div>
      </dialog>
    </>
  );
}
