"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, ScanText, Trash2 } from "lucide-react";

interface TitleBand {
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
  method: string;
}

interface TitleTreatmentStudioProps {
  assetId: string;
  assetTitle: string;
  posterUrl: string | null;
  onSaved: (url: string | null) => void;
}

type Box = { x: number; y: number; w: number; h: number };

/**
 * Title-treatment studio (Metadata tab only): upload a vertical poster,
 * auto-detect the title band, adjust, key it out, save as overlay.
 */
export function TitleTreatmentStudio({ assetId, assetTitle, posterUrl, onSaved }: TitleTreatmentStudioProps) {
  const [verticalFile, setVerticalFile] = useState<File | null>(null);
  const [verticalPreview, setVerticalPreview] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [imgSize, setImgSize] = useState<{ w: number; h: number } | null>(null);
  const [bands, setBands] = useState<TitleBand[]>([]);
  const [box, setBox] = useState<Box>({ x: 0.1, y: 0.7, w: 0.8, h: 0.2 });
  const [mode, setMode] = useState<"keyed" | "flat">("keyed");
  const [feather, setFeather] = useState(1);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [currentUrl, setCurrentUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState<"detect" | "preview" | "save" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const previewTimer = useRef<number | null>(null);
  const verticalInputRef = useRef<HTMLInputElement | null>(null);

  const loadCurrent = useCallback(async () => {
    try {
      const res = await fetch(`/api/v3/assets/${assetId}/title-treatment`, { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { url: string | null };
      setCurrentUrl(data.url);
      onSaved(data.url);
    } catch {
      // ignore
    }
  }, [assetId, onSaved]);

  useEffect(() => {
    setVerticalFile(null);
    setVerticalPreview(null);
    setToken(null);
    setBands([]);
    setPreviewUrl(null);
    setError(null);
    void loadCurrent();
    return () => {
      if (previewTimer.current) window.clearTimeout(previewTimer.current);
    };
  }, [assetId, loadCurrent]);

  useEffect(() => {
    if (!verticalFile) {
      setVerticalPreview(null);
      return;
    }
    const url = URL.createObjectURL(verticalFile);
    setVerticalPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [verticalFile]);

  const handleDetect = useCallback(async () => {
    if (!verticalFile) return;
    setBusy("detect");
    setError(null);
    try {
      const form = new FormData();
      form.append("image", verticalFile);
      const res = await fetch(`/api/v3/assets/${assetId}/title-treatment/detect`, {
        method: "POST",
        body: form,
      });
      if (!res.ok) throw new Error(`Detect failed: HTTP ${res.status}`);
      const data = (await res.json()) as { token: string; width: number; height: number; bands: TitleBand[] };
      setToken(data.token);
      setImgSize({ w: data.width, h: data.height });
      setBands(data.bands);
      if (data.bands.length > 0) {
        const best = data.bands[0];
        setBox({ x: best.x, y: best.y, w: best.w, h: best.h });
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Detect failed");
    } finally {
      setBusy(null);
    }
  }, [verticalFile, assetId]);

  const refreshPreview = useCallback(async () => {
    if (!token) return;
    setBusy("preview");
    try {
      const res = await fetch(`/api/v3/assets/${assetId}/title-treatment/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, ...box, mode, feather, threshold: null }),
      });
      if (!res.ok) throw new Error(`Preview failed: HTTP ${res.status}`);
      const blob = await res.blob();
      setPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return URL.createObjectURL(blob);
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Preview failed");
    } finally {
      setBusy(null);
    }
  }, [token, assetId, box, mode, feather]);

  // Debounced live preview as the box/params change.
  useEffect(() => {
    if (!token) return;
    if (previewTimer.current) window.clearTimeout(previewTimer.current);
    previewTimer.current = window.setTimeout(() => void refreshPreview(), 450);
    return () => {
      if (previewTimer.current) window.clearTimeout(previewTimer.current);
    };
  }, [token, box, mode, feather, refreshPreview]);

  const handleSave = useCallback(async () => {
    if (!token) return;
    setBusy("save");
    setError(null);
    try {
      const res = await fetch(`/api/v3/assets/${assetId}/title-treatment/save`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, ...box, mode, feather, threshold: null }),
      });
      if (!res.ok) throw new Error(`Save failed: HTTP ${res.status}`);
      const data = (await res.json()) as { url: string };
      setCurrentUrl(data.url);
      onSaved(data.url);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Save failed");
    } finally {
      setBusy(null);
    }
  }, [token, assetId, box, mode, feather, onSaved]);

  const handleRemove = useCallback(async () => {
    try {
      await fetch(`/api/v3/assets/${assetId}/title-treatment`, { method: "DELETE" });
    } catch {
      // ignore
    }
    setCurrentUrl(null);
    onSaved(null);
  }, [assetId, onSaved]);

  const slider = (label: string, value: number, min: number, max: number, step: number, onChange: (v: number) => void, format: (v: number) => string) => (
    <label className="block">
      <span className="flex items-center justify-between font-mono text-[11px] text-text-secondary">
        <span>{label}</span>
        <span className="text-white">{format(value)}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="mt-1 w-full accent-white"
      />
    </label>
  );

  return (
    <div className="rounded-xl border border-architectural-subtle bg-surface p-5 sm:p-6 space-y-4">
      <div className="flex items-center gap-2 border-b border-architectural-subtle pb-3">
        <ScanText className="h-4 w-4 text-text-tertiary" />
        <h3 className="font-semibold text-sm text-white">Title Treatment Overlay</h3>
      </div>
      <p className="text-[11px] leading-relaxed text-text-secondary">
        Upload the vertical poster. The detector proposes the title band — pick a candidate,
        adjust the box, and save a transparent overlay that sits on the library card.
      </p>

      {error && (
        <p className="rounded-lg border border-red-500/40 bg-red-950/40 px-3 py-2 text-xs text-red-300">{error}</p>
      )}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="space-y-3">
          <input
            ref={verticalInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              setVerticalFile(f);
              setToken(null);
              setBands([]);
              setPreviewUrl(null);
            }}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => verticalInputRef.current?.click()}
            className="w-full rounded-lg border border-dashed border-architectural-subtle bg-obsidian/60 px-4 py-3 text-xs font-medium text-white transition hover:border-white/40"
          >
            {verticalFile ? verticalFile.name : "Choose vertical poster"}
          </button>
          {verticalPreview && (
            <div className="relative overflow-hidden rounded-lg border border-architectural-subtle">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={verticalPreview} alt="Vertical poster" className="max-h-80 w-full object-contain bg-black" />
              {imgSize && (
                <div
                  className="pointer-events-none absolute border-2 border-[#E50914]"
                  style={{
                    left: `${box.x * 100}%`,
                    top: `${box.y * 100}%`,
                    width: `${box.w * 100}%`,
                    height: `${box.h * 100}%`,
                  }}
                />
              )}
            </div>
          )}
          {bands.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {bands.map((band, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => setBox({ x: band.x, y: band.y, w: band.w, h: band.h })}
                  className="rounded-full border border-architectural-subtle px-2.5 py-1 font-mono text-[10px] text-text-secondary transition hover:border-white/40 hover:text-white"
                >
                  Candidate {i + 1} · {band.method}
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            disabled={!verticalFile || busy === "detect"}
            onClick={() => void handleDetect()}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-white px-4 py-2.5 text-xs font-semibold text-black transition hover:bg-zinc-200 disabled:opacity-50"
          >
            {busy === "detect" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Detect title band
          </button>
        </div>

        <div className="space-y-3">
          <div className="flex min-h-40 items-center justify-center overflow-hidden rounded-lg border border-architectural-subtle bg-black p-3">
            {previewUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={previewUrl} alt="Title treatment preview" className="max-h-48 object-contain" />
            ) : (
              <span className="font-mono text-[11px] text-text-tertiary">Preview appears here</span>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            {slider("Left", box.x, 0, 0.9, 0.005, (v) => setBox((b) => ({ ...b, x: v })), (v) => `${Math.round(v * 100)}%`)}
            {slider("Top", box.y, 0, 0.9, 0.005, (v) => setBox((b) => ({ ...b, y: v })), (v) => `${Math.round(v * 100)}%`)}
            {slider("Width", box.w, 0.05, 1, 0.005, (v) => setBox((b) => ({ ...b, w: v })), (v) => `${Math.round(v * 100)}%`)}
            {slider("Height", box.h, 0.02, 0.6, 0.005, (v) => setBox((b) => ({ ...b, h: v })), (v) => `${Math.round(v * 100)}%`)}
          </div>
          <div className="flex items-center gap-1.5">
            {(["keyed", "flat"] as const).map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={mode === m}
                onClick={() => setMode(m)}
                className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                  mode === m ? "bg-white text-black" : "border border-architectural-subtle text-text-secondary hover:text-white"
                }`}
              >
                {m === "keyed" ? "Transparent" : "Flat crop"}
              </button>
            ))}
            <span className="ml-auto font-mono text-[11px] text-text-tertiary">Feather</span>
            <input
              type="range"
              min={0}
              max={4}
              step={1}
              value={feather}
              onChange={(e) => setFeather(Number(e.target.value))}
              className="w-20 accent-white"
              aria-label="Edge feather"
            />
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!token || busy === "save"}
              onClick={() => void handleSave()}
              className="flex flex-1 items-center justify-center gap-2 rounded-lg bg-white px-4 py-2.5 text-xs font-semibold text-black transition hover:bg-zinc-200 disabled:opacity-50"
            >
              {busy === "save" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Save overlay
            </button>
            {currentUrl && (
              <button
                type="button"
                onClick={() => void handleRemove()}
                aria-label="Remove title treatment overlay"
                className="flex h-10 w-10 items-center justify-center rounded-lg border border-architectural-subtle text-text-secondary transition hover:border-red-500/50 hover:text-red-400"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </div>

      {(currentUrl || posterUrl) && (
        <div>
          <p className="font-mono text-[11px] text-text-secondary">Card preview</p>
          <div className="relative mx-auto mt-2 aspect-video w-full max-w-md overflow-hidden rounded-xl bg-black">
            {posterUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={posterUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />
            )}
            {(previewUrl || currentUrl) && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={previewUrl || currentUrl || ""}
                alt={`${assetTitle} title treatment`}
                className="absolute inset-x-0 bottom-[6%] mx-auto w-[84%] drop-shadow-[0_2px_8px_rgba(0,0,0,0.8)]"
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
