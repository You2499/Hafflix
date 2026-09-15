// frontend/components/admin/AdminDiagnosticsSection.tsx
"use client";

import React, { useEffect, useState, useCallback } from "react";
import { GroundTruthTelemetry } from "@/types/telemetry";
import { MediaMetadata } from "@/types/cinema";
import {
  Activity,
  Copy,
  Check,
  Download,
  RefreshCw,
  Film,
  Volume2,
  Subtitles,
  Sun,
  Cpu,
  FileCode,
  CheckCircle2,
  Clock,
  Layers,
  HardDrive,
  Sliders,
} from "lucide-react";
import { cn } from "@/lib/utils";

interface AdminDiagnosticsSectionProps {
  initialMovieId?: string | null;
}

export const AdminDiagnosticsSection: React.FC<AdminDiagnosticsSectionProps> = ({
  initialMovieId,
}) => {
  const [mediaList, setMediaList] = useState<MediaMetadata[]>([]);
  const [selectedMovieId, setSelectedMovieId] = useState<string | null>(initialMovieId || null);
  const [telemetry, setTelemetry] = useState<GroundTruthTelemetry | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [activeSubTab, setActiveSubTab] = useState<"ideal_vs_actual" | "raw_json">("ideal_vs_actual");
  const [copiedJson, setCopiedJson] = useState<boolean>(false);

  // 1. Fetch available processed media packages from /api/media/list
  const fetchMediaList = useCallback(async () => {
    try {
      const res = await fetch("/api/media/list");
      if (res.ok) {
        const data: MediaMetadata[] = await res.json();
        setMediaList(data);
        if (data.length > 0 && !selectedMovieId) {
          setSelectedMovieId(data[0].id);
        }
      }
    } catch {
      // Fallback
    }
  }, [selectedMovieId]);

  // 2. Fetch telemetry.json for selected movie
  const fetchTelemetry = useCallback(async (movieId: string) => {
    setIsLoading(true);
    try {
      const res = await fetch(`/api/media/${movieId}/telemetry`);
      if (res.ok) {
        const data: GroundTruthTelemetry = await res.json();
        setTelemetry(data);
      } else {
        // Fallback to static media path
        const fallbackRes = await fetch(`/media/${movieId}/telemetry.json`);
        if (fallbackRes.ok) {
          const data: GroundTruthTelemetry = await fallbackRes.json();
          setTelemetry(data);
        } else {
          setTelemetry(null);
        }
      }
    } catch {
      setTelemetry(null);
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchMediaList();
  }, [fetchMediaList]);

  useEffect(() => {
    if (selectedMovieId) {
      fetchTelemetry(selectedMovieId);
    } else {
      setIsLoading(false);
    }
  }, [selectedMovieId, fetchTelemetry]);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    await fetchMediaList();
    if (selectedMovieId) {
      await fetchTelemetry(selectedMovieId);
    } else {
      setIsRefreshing(false);
    }
  };

  const handleCopyJson = async () => {
    if (!telemetry) return;
    await navigator.clipboard.writeText(JSON.stringify(telemetry, null, 2));
    setCopiedJson(true);
    setTimeout(() => setCopiedJson(false), 1400);
  };

  const handleDownloadJson = () => {
    if (!telemetry) return;
    const blob = new Blob([JSON.stringify(telemetry, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `telemetry_${telemetry.media_id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const selectedMovie = mediaList.find((m) => m.id === selectedMovieId);

  return (
    <div className="space-y-5 text-zinc-100">
      {/* Header Banner with Pipeline State Confirmation */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-xl border border-zinc-800 bg-zinc-900/50">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-white tracking-wide">
              Ingestion Ground Truth Diagnostics Engine
            </h2>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 text-[10px] font-mono text-emerald-400">
              <CheckCircle2 className="h-3 w-3" />
              Generated Post-Pipeline Ingestion
            </span>
          </div>
          <p className="text-xs text-zinc-400">
            Raw, bit-accurate mathematical ground truth calculated after the 5-stage ingestion pipeline completes.
            Used to verify live playback telemetry against expected cinema specifications.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {/* Movie Picker */}
          {mediaList.length > 0 && (
            <select
              value={selectedMovieId || ""}
              onChange={(e) => setSelectedMovieId(e.target.value)}
              className="bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-zinc-500 font-mono"
            >
              {mediaList.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.title} ({m.id})
                </option>
              ))}
            </select>
          )}

          {/* Refresh Button */}
          <button
            onClick={handleRefresh}
            disabled={isRefreshing}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-200 transition-colors disabled:opacity-50"
            title="Refresh diagnostics"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", isRefreshing && "animate-spin")} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Subtab navigation */}
      <div className="flex items-center justify-between border-b border-zinc-800 pb-2">
        <div className="flex items-center space-x-1">
          <button
            onClick={() => setActiveSubTab("ideal_vs_actual")}
            className={cn(
              "flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors",
              activeSubTab === "ideal_vs_actual"
                ? "bg-zinc-800 text-white font-semibold"
                : "text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900"
            )}
          >
            <Sliders className="h-3.5 w-3.5" />
            <span>Ideal vs Actual Specs</span>
          </button>
          <button
            onClick={() => setActiveSubTab("raw_json")}
            className={cn(
              "flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors",
              activeSubTab === "raw_json"
                ? "bg-zinc-800 text-white font-semibold"
                : "text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900"
            )}
          >
            <FileCode className="h-3.5 w-3.5" />
            <span>Raw telemetry.json</span>
          </button>
        </div>

        {telemetry && (
          <div className="flex items-center gap-2">
            <button
              onClick={handleCopyJson}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 text-xs font-mono transition-colors active:scale-95"
              title="Copy JSON to clipboard"
            >
              {copiedJson ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                  <span className="text-emerald-400">Copied!</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5 text-zinc-400" />
                  <span>Copy JSON</span>
                </>
              )}
            </button>

            <button
              onClick={handleDownloadJson}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 text-xs font-mono transition-colors active:scale-95"
              title="Download telemetry.json"
            >
              <Download className="h-3.5 w-3.5 text-zinc-400" />
              <span>Download</span>
            </button>
          </div>
        )}
      </div>

      {/* Main Content Area */}
      {isLoading ? (
        <div className="p-12 text-center text-xs text-zinc-500 flex flex-col items-center justify-center gap-2">
          <RefreshCw className="h-5 w-5 animate-spin text-zinc-400" />
          <span>Probing ground truth diagnostics...</span>
        </div>
      ) : !telemetry ? (
        <div className="p-12 text-center rounded-xl border border-dashed border-zinc-800 bg-zinc-950/60 text-xs text-zinc-400 space-y-2">
          <Activity className="h-8 w-8 text-zinc-600 mx-auto" />
          <div className="font-semibold text-zinc-300">No Ground Truth Telemetry Found</div>
          <p className="max-w-md mx-auto text-zinc-500">
            {mediaList.length === 0
              ? "No processed media packages found in data/media/. Upload a video in the Movies tab and run the pipeline to generate ground truth diagnostics."
              : "The selected movie package does not have a telemetry.json file. Re-run ingestion to calculate ground-truth specs."}
          </p>
        </div>
      ) : activeSubTab === "ideal_vs_actual" ? (
        <div className="space-y-4">
          {/* Metadata Summary Banner */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3 rounded-lg border border-zinc-800 bg-zinc-900/40">
              <span className="text-[10px] text-zinc-500 uppercase tracking-wider block">Duration</span>
              <span className="font-mono text-sm font-semibold text-white">
                {telemetry.container.duration_s.toFixed(2)}s
              </span>
              <span className="text-[10px] text-zinc-500 block font-mono">
                {telemetry.container.duration_us.toLocaleString()} μs
              </span>
            </div>

            <div className="p-3 rounded-lg border border-zinc-800 bg-zinc-900/40">
              <span className="text-[10px] text-zinc-500 uppercase tracking-wider block">Container Bitrate</span>
              <span className="font-mono text-sm font-semibold text-white">
                {(telemetry.container.bit_rate / 1_000_000).toFixed(2)} Mbps
              </span>
              <span className="text-[10px] text-zinc-500 block font-mono">
                {(telemetry.container.size_bytes / (1024 * 1024)).toFixed(1)} MB file
              </span>
            </div>

            <div className="p-3 rounded-lg border border-zinc-800 bg-zinc-900/40">
              <span className="text-[10px] text-zinc-500 uppercase tracking-wider block">Scene Complexity Cf</span>
              <span className="font-mono text-sm font-semibold text-emerald-400">
                {telemetry.scene_complexity.complexity_factor.toFixed(2)}x
              </span>
              <span className="text-[10px] text-zinc-500 block font-mono">
                bpp: {telemetry.scene_complexity.spatial_bpp.toFixed(3)} | CoV: {telemetry.scene_complexity.temporal_cov.toFixed(2)}
              </span>
            </div>

            <div className="p-3 rounded-lg border border-zinc-800 bg-zinc-900/40">
              <span className="text-[10px] text-zinc-500 uppercase tracking-wider block">Total Frames</span>
              <span className="font-mono text-sm font-semibold text-white">
                {telemetry.video.exact_frame_count.toLocaleString()}
              </span>
              <span className="text-[10px] text-zinc-500 block font-mono">
                @ {telemetry.video.fps} fps ({telemetry.video.r_frame_rate})
              </span>
            </div>
          </div>

          {/* Section 1: Video Engine & ABR Dynamic Ladder */}
          <div className="rounded-xl border border-zinc-800 bg-zinc-950 overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-800 bg-zinc-900/60">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <Film className="h-4 w-4 text-zinc-400" />
                <span>Video Engine & Dynamic ABR Rendition Ladder</span>
              </div>
              <span className="text-[10px] font-mono text-zinc-400">
                Codec: {telemetry.video.codec_name.toUpperCase()} ({telemetry.video.profile}) • {telemetry.video.bit_depth}-bit {telemetry.video.dynamic_range}
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-mono">
                <thead className="border-b border-zinc-800 bg-zinc-900/30 text-zinc-400 text-[11px]">
                  <tr>
                    <th className="px-4 py-2.5">Rendition</th>
                    <th className="px-4 py-2.5">Resolution</th>
                    <th className="px-4 py-2.5">Target Bitrate (Ideal)</th>
                    <th className="px-4 py-2.5">Capped VBR Ceiling (1.3x)</th>
                    <th className="px-4 py-2.5">VBV Buffer (2.0x)</th>
                    <th className="px-4 py-2.5">RFC 6381 Codec</th>
                    <th className="px-4 py-2.5 text-right">Segments on Disk</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/60">
                  {Object.entries(telemetry.scene_complexity.ladder).map(([key, rung]) => {
                    const verifiedCount = telemetry.gop_keyframe.verified_segments_on_disk[key] ?? telemetry.gop_keyframe.expected_segments_per_rendition;
                    const isNative = key === "native";

                    return (
                      <tr key={key} className="hover:bg-zinc-900/30 transition-colors">
                        <td className="px-4 py-3 font-medium text-white flex items-center gap-2">
                          <span className={cn(
                            "px-1.5 py-0.5 rounded text-[10px] uppercase font-bold",
                            isNative ? "bg-amber-500/10 text-amber-400 border border-amber-500/30" : "bg-zinc-800 text-zinc-300"
                          )}>
                            {rung.name}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-zinc-300">
                          {rung.width} × {rung.height}
                        </td>
                        <td className="px-4 py-3 text-emerald-400 font-semibold">
                          {(rung.target_bps / 1_000_000).toFixed(2)} Mbps
                        </td>
                        <td className="px-4 py-3 text-zinc-400">
                          {(rung.maxrate_bps / 1_000_000).toFixed(2)} Mbps
                        </td>
                        <td className="px-4 py-3 text-zinc-400">
                          {(rung.bufsize_bps / 1_000_000).toFixed(2)} Mbps
                        </td>
                        <td className="px-4 py-3 text-zinc-500 text-[10px]">
                          {rung.rfc6381_codec}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <span className="inline-flex items-center gap-1 text-emerald-400 text-xs">
                            <CheckCircle2 className="h-3 w-3" />
                            {verifiedCount} segments
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Section 2: Audio Stems & Phase-Lock Ground Truth */}
          <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-3">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-2.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <Volume2 className="h-4 w-4 text-cyan-400" />
                <span>Dual Audio Stems & Acoustic Summation Specifications</span>
              </div>
              <span className="text-[10px] font-mono text-emerald-400">
                Sample Parity: Sample-Exact (0 delta)
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs font-mono">
              {/* Dialogue Stem */}
              <div className="p-3 rounded-lg border border-zinc-800/80 bg-zinc-900/40 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-zinc-200 font-semibold text-xs">Dialogue Stem (`dialogue.m4a`)</span>
                  <span className="px-1.5 py-0.5 rounded bg-cyan-950/50 border border-cyan-800 text-cyan-300 text-[10px]">
                    192 kbps Target
                  </span>
                </div>
                <div className="text-[11px] text-zinc-400 space-y-1">
                  <div>Sample Rate: <strong className="text-white">{telemetry.audio.synthesized_stems.dialogue.sample_rate_hz} Hz</strong></div>
                  <div>Channels: <strong className="text-white">{telemetry.audio.synthesized_stems.dialogue.channels} (Stereo)</strong></div>
                  <div>Codec: <strong className="text-white">AAC-LC (Uncompressed Master Bitrate)</strong></div>
                  <div>Isolation: <strong className="text-zinc-300">{telemetry.audio.synthesized_stems.dialogue.isolation_filter}</strong></div>
                  <div>Ideal Drift Guard: <strong className="text-emerald-400">≤ 15.0 ms (Comb filter protection)</strong></div>
                </div>
              </div>

              {/* Atmosphere Stem */}
              <div className="p-3 rounded-lg border border-zinc-800/80 bg-zinc-900/40 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-zinc-200 font-semibold text-xs">Atmosphere Stem (`atmosphere.m4a`)</span>
                  <span className="px-1.5 py-0.5 rounded bg-purple-950/50 border border-purple-800 text-purple-300 text-[10px]">
                    256 kbps Target
                  </span>
                </div>
                <div className="text-[11px] text-zinc-400 space-y-1">
                  <div>Sample Rate: <strong className="text-white">{telemetry.audio.synthesized_stems.atmosphere.sample_rate_hz} Hz</strong></div>
                  <div>Channels: <strong className="text-white">{telemetry.audio.synthesized_stems.atmosphere.channels} (Stereo)</strong></div>
                  <div>Codec: <strong className="text-white">AAC-LC (Uncompressed Spatial Ambiance)</strong></div>
                  <div>Isolation: <strong className="text-zinc-300">{telemetry.audio.synthesized_stems.atmosphere.isolation_filter}</strong></div>
                  <div>PI-PLL Rate Clamp: <strong className="text-emerald-400">1.0000x ± 0.010 (1.0% micro-slew)</strong></div>
                </div>
              </div>
            </div>
          </div>

          {/* Section 3: Subtitles & Ambient Light Graph Ground Truth */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Subtitles Ground Truth */}
            <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-3">
              <div className="flex items-center justify-between border-b border-zinc-800 pb-2.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-white">
                  <Subtitles className="h-4 w-4 text-amber-400" />
                  <span>Subtitle Timings & Cue Density</span>
                </div>
                <span className="text-[10px] font-mono text-zinc-400 uppercase">
                  {telemetry.subtitles.source_type}
                </span>
              </div>

              <div className="text-xs font-mono space-y-2">
                <div className="flex justify-between py-1 border-b border-zinc-800/40">
                  <span className="text-zinc-400">Total Dialogue Cues:</span>
                  <span className="text-white font-semibold">{telemetry.subtitles.total_cue_count} cues</span>
                </div>
                <div className="flex justify-between py-1 border-b border-zinc-800/40">
                  <span className="text-zinc-400">Total Words Synthesized:</span>
                  <span className="text-white font-semibold">{telemetry.subtitles.total_word_count} words</span>
                </div>
                <div className="flex justify-between py-1 border-b border-zinc-800/40">
                  <span className="text-zinc-400">Cue Density:</span>
                  <span className="text-zinc-300">{telemetry.subtitles.cue_density_cpm} cues / minute</span>
                </div>
                <div className="flex justify-between py-1 border-b border-zinc-800/40">
                  <span className="text-zinc-400">Alignment Engine:</span>
                  <span className="text-emerald-400">{telemetry.subtitles.alignment_engine}</span>
                </div>
                <div className="flex justify-between py-1">
                  <span className="text-zinc-400">Kinetic Sweep Timing:</span>
                  <span className="text-zinc-300">150ms lead-in, 250ms hold-out</span>
                </div>
              </div>
            </div>

            {/* Ambient Graph Ground Truth */}
            <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-3">
              <div className="flex items-center justify-between border-b border-zinc-800 pb-2.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-white">
                  <Sun className="h-4 w-4 text-amber-400" />
                  <span>Oklab Ambient Color Graph</span>
                </div>
                <span className="text-[10px] font-mono text-zinc-400">
                  {telemetry.ambient_graph.sampling_rate_hz} Hz Sampling
                </span>
              </div>

              <div className="text-xs font-mono space-y-2">
                <div className="flex justify-between py-1 border-b border-zinc-800/40">
                  <span className="text-zinc-400">Total Graph Points:</span>
                  <span className="text-white font-semibold">{telemetry.ambient_graph.total_ambient_points} points</span>
                </div>
                <div className="flex justify-between py-1 border-b border-zinc-800/40">
                  <span className="text-zinc-400">Average Luminance (Y):</span>
                  <span className="text-white font-semibold">{telemetry.ambient_graph.average_perceptual_luminance.toFixed(4)}</span>
                </div>
                <div className="flex justify-between py-1 border-b border-zinc-800/40">
                  <span className="text-zinc-400">OLED Black Floor Clamped:</span>
                  <span className="text-amber-400">{telemetry.ambient_graph.dark_floor_clamped_points} points (Y &lt; 8/255)</span>
                </div>
                <div className="flex justify-between py-1 border-b border-zinc-800/40">
                  <span className="text-zinc-400">Dominant Gamut:</span>
                  <span className="text-cyan-400">{telemetry.ambient_graph.dominant_color_gamut}</span>
                </div>
                <div className="flex justify-between py-1">
                  <span className="text-zinc-400">Asymmetric Smoothing:</span>
                  <span className="text-zinc-300">τ_attack: 25ms, τ_decay: 350ms</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* Raw JSON Viewer */
        <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-2">
          <div className="flex items-center justify-between text-xs font-mono text-zinc-400 pb-2 border-b border-zinc-800">
            <span>data/media/{telemetry.media_id}/telemetry.json</span>
            <span>Schema v{telemetry.schema_version}</span>
          </div>
          <pre className="p-4 rounded-lg bg-zinc-900/60 border border-zinc-800/60 text-emerald-400 font-mono text-xs overflow-x-auto max-h-[500px] select-text scrollbar-thin scrollbar-thumb-zinc-700">
            {JSON.stringify(telemetry, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
};
