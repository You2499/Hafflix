/* eslint-disable @next/next/no-img-element */
"use client";

import React, { useState, useEffect } from "react";
import {
  FileVideo,
  FolderSync,
  HardDrive,
  Image as ImageIcon,
  Play,
  Subtitles,
  UploadCloud,
  X,
  Zap,
} from "lucide-react";
import type { LocalFileCandidate } from "@/hooks/useAdminOperations";

interface IngestPanelProps {
  localFiles: LocalFileCandidate[];
  onRefreshLocal: () => void;
  onIngestLocal: (
    title: string,
    videoFilename: string,
    subtitleFilename?: string | null,
    posterFile?: File | null,
    posterFilename?: string | null
  ) => Promise<{ asset_id: string; job_id: string } | null>;
  onUploadBrowser: (
    title: string,
    videoFile: File,
    subtitleFile?: File | null,
    posterFile?: File | null
  ) => Promise<{ asset_id: string; job_id: string } | null>;
  isUploading: boolean;
  uploadProgress: number;
  uploadSpeed: string | null;
  statusMessage: string | null;
  onSwitchToProcessing?: () => void;
}

export const IngestPanel: React.FC<IngestPanelProps> = ({
  localFiles,
  onRefreshLocal,
  onIngestLocal,
  onUploadBrowser,
  isUploading,
  uploadProgress,
  uploadSpeed,
  statusMessage,
  onSwitchToProcessing,
}) => {
  const [activeMode, setActiveMode] = useState<"local" | "upload">("local");

  // Local file state
  const [selectedLocalFile, setSelectedLocalFile] = useState<string>(
    localFiles[0]?.filename ?? ""
  );
  const [localTitle, setLocalTitle] = useState<string>("");
  const [selectedLocalSub, setSelectedLocalSub] = useState<string>("");
  const [selectedLocalPoster, setSelectedLocalPoster] = useState<string>(
    localFiles[0]?.companion_poster ?? ""
  );
  const [localCustomPosterFile, setLocalCustomPosterFile] = useState<File | null>(null);
  const [localPosterPreviewUrl, setLocalPosterPreviewUrl] = useState<string | null>(null);
  const [isSubmittingLocal, setIsSubmittingLocal] = useState(false);

  // Upload state
  const [uploadTitle, setUploadTitle] = useState("");
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [subtitleFile, setSubtitleFile] = useState<File | null>(null);
  const [uploadPosterFile, setUploadPosterFile] = useState<File | null>(null);
  const [uploadPosterPreviewUrl, setUploadPosterPreviewUrl] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  // Clean preview URLs when files change or component unmounts
  useEffect(() => {
    if (!localCustomPosterFile) {
      setLocalPosterPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(localCustomPosterFile);
    setLocalPosterPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [localCustomPosterFile]);

  useEffect(() => {
    if (!uploadPosterFile) {
      setUploadPosterPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(uploadPosterFile);
    setUploadPosterPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [uploadPosterFile]);

  // Update selected local file defaults
  const activeCandidate = localFiles.find((f) => f.filename === selectedLocalFile) || localFiles[0];

  const handleSelectLocalFile = (filename: string) => {
    setSelectedLocalFile(filename);
    const candidate = localFiles.find((f) => f.filename === filename);
    if (candidate) {
      setLocalTitle(candidate.clean_title);
      setSelectedLocalSub(candidate.companion_subtitle || "");
      setSelectedLocalPoster(candidate.companion_poster || "");
      setLocalCustomPosterFile(null);
    }
  };

  const handleStartLocalIngest = async () => {
    const filename = selectedLocalFile || activeCandidate?.filename;
    if (!filename) return;
    const title = (localTitle || activeCandidate?.clean_title || filename).trim();

    setIsSubmittingLocal(true);
    try {
      const res = await onIngestLocal(
        title,
        filename,
        selectedLocalSub || undefined,
        localCustomPosterFile,
        selectedLocalPoster || activeCandidate?.companion_poster || undefined
      );
      if (res) {
        // Reset the form so a return visit starts clean for the next movie,
        // then refresh the folder listing (ingested file is consumed).
        setSelectedLocalFile("");
        setLocalTitle("");
        setSelectedLocalSub("");
        setSelectedLocalPoster("");
        setLocalCustomPosterFile(null);
        onRefreshLocal();
        if (onSwitchToProcessing) onSwitchToProcessing();
      }
    } finally {
      setIsSubmittingLocal(false);
    }
  };

  const handleStartUpload = async () => {
    if (!videoFile) return;
    const title = (uploadTitle || videoFile.name.replace(/\.[^/.]+$/, "")).trim();
    const res = await onUploadBrowser(title, videoFile, subtitleFile, uploadPosterFile);
    if (res) {
      // Reset the form so a return visit starts clean for the next movie.
      setUploadTitle("");
      setVideoFile(null);
      setSubtitleFile(null);
      setUploadPosterFile(null);
      if (onSwitchToProcessing) onSwitchToProcessing();
    }
  };

  return (
    <div className="space-y-6">
      {/* Mode Selector Tabs */}
      <div className="flex border-b border-cinema-border">
        <button
          type="button"
          onClick={() => setActiveMode("local")}
          className={`flex items-center gap-2 px-6 py-3 text-sm font-semibold border-b-2 transition ${
            activeMode === "local"
              ? "border-white text-white"
              : "border-transparent text-cinema-muted hover:text-white"
          }`}
        >
          <HardDrive className="h-4 w-4" />
          <span>Local Filesystem (data/input/)</span>
          <span className="rounded-full bg-status-running/20 px-2 py-0.5 font-mono text-[10px] text-status-running border border-status-running/40">
            Instant CoW
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveMode("upload")}
          className={`flex items-center gap-2 px-6 py-3 text-sm font-semibold border-b-2 transition ${
            activeMode === "upload"
              ? "border-white text-white"
              : "border-transparent text-cinema-muted hover:text-white"
          }`}
        >
          <UploadCloud className="h-4 w-4" />
          <span>Browser Upload</span>
        </button>
      </div>

      {/* MODE 1: LOCAL FILESYSTEM INGEST */}
      {activeMode === "local" && (
        <div className="rounded-xl border border-cinema-border bg-cinema-surface p-6 space-y-5">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-semibold text-lg text-white">
                Instant Local Intake
              </h3>
              <p className="mt-1 text-xs text-cinema-muted">
                Picks up files already placed in <code className="text-zinc-300 font-mono">data/input/</code> using zero-cost APFS Copy-on-Write without browser network transfer.
              </p>
            </div>
            <button
              type="button"
              onClick={onRefreshLocal}
              className="flex items-center gap-1.5 rounded-lg border border-cinema-border bg-cinema-black px-3 py-1.5 text-xs font-medium text-cinema-muted hover:text-white transition"
              title="Refresh Files in data/input/"
            >
              <FolderSync className="h-3.5 w-3.5" />
              <span>Scan Folder</span>
            </button>
          </div>

          {localFiles.length === 0 ? (
            <div className="rounded-lg border border-cinema-border/60 bg-cinema-black p-8 text-center">
              <FileVideo className="h-8 w-8 text-cinema-muted/50 mx-auto mb-2" />
              <p className="text-sm text-cinema-muted">No video files discovered in data/input/</p>
              <p className="mt-1 text-xs text-cinema-muted/70">
                Drop .mkv, .mp4, or .mov files into the <code className="font-mono text-zinc-300">data/input/</code> directory, or switch to the Browser Upload tab.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {/* File Selector Dropdown */}
              <div>
                <label className="block text-xs font-mono uppercase text-cinema-muted mb-1.5">
                  Select Source Movie File
                </label>
                <select
                  value={selectedLocalFile || activeCandidate?.filename || ""}
                  onChange={(e) => handleSelectLocalFile(e.target.value)}
                  className="w-full rounded-lg border border-cinema-border bg-cinema-black px-4 py-3 font-mono text-sm text-white outline-none focus:border-white/40"
                >
                  {localFiles.map((file) => (
                    <option key={file.filename} value={file.filename}>
                      {file.filename} ({file.size_formatted}) {file.already_ingested ? "[Already Ingested]" : ""}
                    </option>
                  ))}
                </select>
              </div>

              {/* Title Input */}
              <div>
                <label className="block text-xs font-mono uppercase text-cinema-muted mb-1.5">
                  Movie Title (Auto-Cleaned)
                </label>
                <input
                  type="text"
                  value={localTitle || activeCandidate?.clean_title || ""}
                  onChange={(e) => setLocalTitle(e.target.value)}
                  placeholder="e.g. Project Hail Mary"
                  className="w-full rounded-lg border border-cinema-border bg-cinema-black px-4 py-3 text-sm text-white outline-none focus:border-white/40"
                />
              </div>

              {/* Companion Subtitle */}
              <div>
                <label className="block text-xs font-mono uppercase text-cinema-muted mb-1.5">
                  Companion Subtitle (.srt / .vtt)
                </label>
                <select
                  value={selectedLocalSub || activeCandidate?.companion_subtitle || ""}
                  onChange={(e) => setSelectedLocalSub(e.target.value)}
                  className="w-full rounded-lg border border-cinema-border bg-cinema-black px-4 py-2.5 font-mono text-xs text-white outline-none focus:border-white/40"
                >
                  <option value="">No external subtitle (or use embedded stream)</option>
                  {activeCandidate?.all_subtitles_found.map((sub) => (
                    <option key={sub} value={sub}>
                      {sub} {sub === activeCandidate.companion_subtitle ? "(Auto-Paired)" : ""}
                    </option>
                  ))}
                </select>
              </div>

              {/* Poster Artwork Section */}
              <div>
                <label className="block text-xs font-mono uppercase text-cinema-muted mb-1.5">
                  Poster Artwork (Shows immediately during processing)
                </label>
                <div className="flex flex-col sm:flex-row items-start gap-3.5 rounded-lg border border-cinema-border bg-cinema-black p-3.5">
                  {/* Poster Thumbnail */}
                  <div className="relative aspect-video w-28 shrink-0 overflow-hidden rounded border border-cinema-border bg-cinema-surface flex items-center justify-center">
                    {localCustomPosterFile && localPosterPreviewUrl ? (
                      <img
                        src={localPosterPreviewUrl}
                        alt="Custom Poster"
                        className="h-full w-full object-cover"
                      />
                    ) : selectedLocalPoster ? (
                      <img
                        src={`/api/v3/ingest/input-preview/${encodeURIComponent(selectedLocalPoster)}`}
                        alt="Companion Poster"
                        className="h-full w-full object-cover"
                        onError={(e) => {
                          (e.currentTarget as HTMLElement).style.display = "none";
                        }}
                      />
                    ) : (
                      <ImageIcon className="h-6 w-6 text-cinema-muted/40" />
                    )}
                  </div>

                  {/* Poster Metadata & Selector */}
                  <div className="flex-1 min-w-0 space-y-1.5">
                    {localCustomPosterFile ? (
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="rounded bg-status-running/20 px-1.5 py-0.5 font-mono text-[10px] text-status-running border border-status-running/40">
                            Custom Upload
                          </span>
                          <span className="truncate text-xs font-medium text-white">
                            {localCustomPosterFile.name}
                          </span>
                        </div>
                        <p className="text-[11px] text-cinema-muted mt-0.5">
                          {(localCustomPosterFile.size / 1024).toFixed(0)} KB · Will be assigned as primary poster
                        </p>
                      </div>
                    ) : selectedLocalPoster ? (
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300 border border-white/20">
                            Auto-Detected
                          </span>
                          <span className="truncate text-xs font-medium text-white">
                            {selectedLocalPoster}
                          </span>
                        </div>
                        <p className="text-[11px] text-cinema-muted mt-0.5">
                          Discovered in data/input/ matching video filename
                        </p>
                      </div>
                    ) : (
                      <p className="text-xs text-cinema-muted">
                        No companion poster discovered. Upload a poster image now to show on the movie card as soon as processing starts.
                      </p>
                    )}

                    <div className="flex items-center gap-2 pt-1">
                      <label className="cursor-pointer rounded border border-cinema-border bg-cinema-surface px-2.5 py-1 text-xs font-medium text-white hover:bg-cinema-elevated transition">
                        {localCustomPosterFile || selectedLocalPoster ? "Replace Poster" : "Choose Poster"}
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) {
                              setLocalCustomPosterFile(f);
                            }
                          }}
                          className="hidden"
                        />
                      </label>
                      {(localCustomPosterFile || selectedLocalPoster) && (
                        <button
                          type="button"
                          onClick={() => {
                            setLocalCustomPosterFile(null);
                            setSelectedLocalPoster("");
                          }}
                          className="rounded border border-cinema-border px-2.5 py-1 text-xs text-cinema-muted hover:text-white transition"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* Metadata Preview */}
              {activeCandidate?.media_info && (
                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-cinema-border/60">
                  <span className="font-mono text-xs text-cinema-muted">Probed Specs:</span>
                  <span className="rounded bg-cinema-black px-2 py-0.5 font-mono text-[11px] text-white border border-cinema-border">
                    {activeCandidate.media_info.width}x{activeCandidate.media_info.height}
                  </span>
                  <span className="rounded bg-cinema-black px-2 py-0.5 font-mono text-[11px] text-white border border-cinema-border uppercase">
                    {activeCandidate.media_info.video_codec}
                  </span>
                  {activeCandidate.media_info.fps && (
                    <span className="rounded bg-cinema-black px-2 py-0.5 font-mono text-[11px] text-white border border-cinema-border">
                      {activeCandidate.media_info.fps.toFixed(1)} fps
                    </span>
                  )}
                  {activeCandidate.media_info.audio_tracks?.length ? (
                    <span className="rounded bg-cinema-black px-2 py-0.5 font-mono text-[11px] text-white border border-cinema-border">
                      {activeCandidate.media_info.audio_tracks[0].channels}ch {activeCandidate.media_info.audio_tracks[0].codec.toUpperCase()}
                    </span>
                  ) : null}
                  {activeCandidate.media_info.dolby_vision && (
                    <span className="rounded bg-status-pending/20 px-2 py-0.5 font-mono text-[11px] text-status-pending border border-status-pending/40 font-semibold">
                      Dolby Vision
                    </span>
                  )}
                </div>
              )}

              {/* Submit Button */}
              <button
                type="button"
                disabled={isSubmittingLocal}
                onClick={() => void handleStartLocalIngest()}
                className="mt-4 flex items-center justify-center gap-2 rounded-lg bg-white px-6 py-3 font-semibold text-cinema-black hover:bg-zinc-200 transition disabled:opacity-50"
              >
                <Zap className="h-4 w-4 fill-cinema-black" />
                <span>{isSubmittingLocal ? "Staging File…" : "Queue & Start Hardware Pipeline"}</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* MODE 2: BROWSER DRAG-AND-DROP UPLOAD */}
      {activeMode === "upload" && (
        <div className="rounded-xl border border-cinema-border bg-cinema-surface p-6 space-y-5">
          <div>
            <h3 className="font-semibold text-lg text-white">Browser Direct Upload</h3>
            <p className="mt-1 text-xs text-cinema-muted">
              Streams chunks directly to the Cinema backend with single-pass SHA-256 calculation.
            </p>
          </div>

          <div className="space-y-4">
            <div>
              <label className="block text-xs font-mono uppercase text-cinema-muted mb-1.5">
                Movie Title
              </label>
              <input
                type="text"
                value={uploadTitle}
                onChange={(e) => setUploadTitle(e.target.value)}
                placeholder="e.g. Blade Runner 2049"
                className="w-full rounded-lg border border-cinema-border bg-cinema-black px-4 py-3 text-sm text-white outline-none focus:border-white/40"
              />
            </div>

            {/* Dropzone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                const files = Array.from(e.dataTransfer.files);
                const vid = files.find((f) => f.type.startsWith("video/") || /\.(mkv|mp4|mov|webm)$/i.test(f.name));
                const sub = files.find((f) => /\.(srt|vtt|ass)$/i.test(f.name));
                const img = files.find((f) => f.type.startsWith("image/") || /\.(jpg|jpeg|png|webp)$/i.test(f.name));
                if (vid) {
                  setVideoFile(vid);
                  if (!uploadTitle) setUploadTitle(vid.name.replace(/\.[^/.]+$/, ""));
                }
                if (sub) setSubtitleFile(sub);
                if (img) setUploadPosterFile(img);
              }}
              className={`flex flex-col items-center justify-center rounded-xl border-2 border-dashed p-8 transition ${
                isDragging
                  ? "border-white bg-white/5"
                  : "border-cinema-border bg-cinema-black hover:border-cinema-muted"
              }`}
            >
              <UploadCloud className="h-10 w-10 text-cinema-muted mb-2" />
              <p className="font-medium text-sm text-white">
                Drag & drop your movie, subtitle, and poster files here
              </p>
              <p className="text-xs text-cinema-muted mt-1">
                Supports MKV, MP4, MOV, WebM, companion SRT/VTT, and JPG/PNG/WebP posters
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
                <label className="cursor-pointer rounded-lg bg-cinema-surface border border-cinema-border px-3 py-1.5 text-xs font-medium text-white hover:bg-cinema-elevated transition">
                  Choose Video
                  <input
                    type="file"
                    accept="video/*,.mkv"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) {
                        setVideoFile(f);
                        if (!uploadTitle) setUploadTitle(f.name.replace(/\.[^/.]+$/, ""));
                      }
                    }}
                    className="hidden"
                  />
                </label>
                <label className="cursor-pointer rounded-lg bg-cinema-surface border border-cinema-border px-3 py-1.5 text-xs font-medium text-white hover:bg-cinema-elevated transition">
                  Choose Subtitle
                  <input
                    type="file"
                    accept=".srt,.vtt,.ass"
                    onChange={(e) => setSubtitleFile(e.target.files?.[0] || null)}
                    className="hidden"
                  />
                </label>
                <label className="cursor-pointer rounded-lg bg-cinema-surface border border-cinema-border px-3 py-1.5 text-xs font-medium text-white hover:bg-cinema-elevated transition">
                  Choose Poster
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={(e) => setUploadPosterFile(e.target.files?.[0] || null)}
                    className="hidden"
                  />
                </label>
              </div>
            </div>

            {/* Selected File Badges */}
            {(videoFile || subtitleFile || uploadPosterFile) && (
              <div className="flex flex-wrap items-center gap-3 pt-2">
                {videoFile && (
                  <div className="flex items-center gap-2 rounded bg-cinema-black border border-cinema-border px-3 py-1.5 text-xs text-white">
                    <FileVideo className="h-4 w-4 text-status-running" />
                    <span className="font-medium">{videoFile.name}</span>
                    <span className="text-cinema-muted">({(videoFile.size / (1024 * 1024)).toFixed(1)} MB)</span>
                  </div>
                )}
                {subtitleFile && (
                  <div className="flex items-center gap-2 rounded bg-cinema-black border border-cinema-border px-3 py-1.5 text-xs text-white">
                    <Subtitles className="h-4 w-4 text-status-pending" />
                    <span className="font-medium">{subtitleFile.name}</span>
                    <button
                      type="button"
                      onClick={() => setSubtitleFile(null)}
                      className="ml-1 text-cinema-muted hover:text-white"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )}
                {uploadPosterFile && (
                  <div className="flex items-center gap-2 rounded bg-cinema-black border border-cinema-border px-2.5 py-1 text-xs text-white">
                    <div className="h-6 w-10 overflow-hidden rounded bg-cinema-surface shrink-0">
                      {uploadPosterPreviewUrl ? (
                        <img
                          src={uploadPosterPreviewUrl}
                          alt="Poster"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <ImageIcon className="h-4 w-4 text-cinema-muted" />
                      )}
                    </div>
                    <span className="font-medium">{uploadPosterFile.name}</span>
                    <span className="text-cinema-muted">({(uploadPosterFile.size / 1024).toFixed(0)} KB)</span>
                    <button
                      type="button"
                      onClick={() => setUploadPosterFile(null)}
                      className="ml-1 text-cinema-muted hover:text-white"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Upload Progress Bar */}
            {isUploading && (
              <div className="space-y-2 rounded-lg border border-cinema-border bg-cinema-black p-4">
                <div className="flex items-center justify-between text-xs font-mono">
                  <span className="text-white">Uploading: {uploadProgress}%</span>
                  <span className="text-cinema-muted">{uploadSpeed || "Streaming…"}</span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-cinema-surface">
                  <div
                    className="h-full w-full bg-status-running origin-left will-change-transform transition-transform duration-200 ease-linear"
                    style={{ transform: `scaleX(${Math.max(0, Math.min(100, uploadProgress)) / 100})` }}
                  />
                </div>
              </div>
            )}

            {/* Upload Button */}
            <button
              type="button"
              disabled={!videoFile || isUploading}
              onClick={() => void handleStartUpload()}
              className="flex items-center justify-center gap-2 rounded-lg bg-white px-6 py-3 font-semibold text-cinema-black hover:bg-zinc-200 transition disabled:opacity-50"
            >
              <Play className="h-4 w-4 fill-cinema-black" />
              <span>{isUploading ? "Uploading Chunks…" : "Start Direct Upload & Ingest"}</span>
            </button>
          </div>
        </div>
      )}

      {/* Status Alert */}
      {statusMessage && (
        <div className="rounded-lg border border-cinema-border bg-cinema-surface/90 px-4 py-3 font-mono text-xs text-cinema-muted">
          {statusMessage}
        </div>
      )}
    </div>
  );
};
