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
import { Dropdown } from "@/components/primitives/Dropdown";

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
  isLoading?: boolean;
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
  isLoading = false,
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
      <div className="flex gap-1 border-b border-[#222222]">
        <button
          type="button"
          onClick={() => setActiveMode("local")}
          className={`flex h-11 items-center gap-2 px-4 text-[13px] font-medium border-b-2 transition-colors duration-150 ease-out ${
            activeMode === "local"
              ? "border-white text-white"
              : "border-transparent text-[#A8A8A8] hover:text-white"
          }`}
        >
          <HardDrive className="h-4 w-4" />
          <span>Local files</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveMode("upload")}
          className={`flex h-11 items-center gap-2 px-4 text-[13px] font-medium border-b-2 transition-colors duration-150 ease-out ${
            activeMode === "upload"
              ? "border-white text-white"
              : "border-transparent text-[#A8A8A8] hover:text-white"
          }`}
        >
          <UploadCloud className="h-4 w-4" />
          <span>Upload</span>
        </button>
      </div>

      {isLoading ? (
        <div role="status" aria-busy="true" aria-label="Loading ingest" className="rounded-[14px] border border-[#222222] bg-[#161616] p-5">
          <p className="sr-only">Loading ingest…</p>
          <div aria-hidden="true" className="space-y-4">
            <div className="h-[13px] w-24 rounded-[4px] bg-[#222222]" />
            <div className="h-10 rounded-[8px] bg-[#222222]" />
            <div className="h-[13px] w-24 rounded-[4px] bg-[#222222]" />
            <div className="h-10 rounded-[8px] bg-[#222222]" />
            <div className="h-[110px] rounded-[8px] bg-[#222222]" />
            <div className="h-10 w-48 rounded-[8px] bg-[#222222]" />
          </div>
        </div>
      ) : (
      <>
      {/* MODE 1: LOCAL FILESYSTEM INGEST */}
      {activeMode === "local" && (
        <div className="rounded-[14px] border border-[#222222] bg-[#161616] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-sans text-[15px] font-semibold text-white">
                Local files
              </h3>
              <p className="mt-1 text-xs text-cinema-muted">
                Use files already in <code className="text-[#D4D4D4] font-sans tnum">data/input/</code>. No upload needed.
              </p>
            </div>
            <button
              type="button"
              onClick={onRefreshLocal}
              className="flex items-center gap-1.5 rounded-[8px] border border-cinema-border bg-cinema-black px-3 py-1.5 text-xs font-medium text-cinema-muted hover:text-white transition-colors duration-150 ease-out"
            >
              <FolderSync className="h-3.5 w-3.5" />
              <span>Scan folder</span>
            </button>
          </div>

          {localFiles.length === 0 ? (
            <div className="rounded-[10px] border border-[#222222] bg-cinema-black p-8 text-center">
              <FileVideo className="h-8 w-8 text-[#888888] mx-auto mb-2" />
              <p className="text-sm text-cinema-muted">No files in data/input/.</p>
              <p className="mt-1 text-xs text-[#888888]">
                Add .mkv, .mp4, or .mov files to data/input/.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {/* File Selector Dropdown */}
              <div>
                <label className="mb-1.5 block font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
                  File
                </label>
                <Dropdown
                  value={selectedLocalFile || activeCandidate?.filename || ""}
                  onChange={(next) => handleSelectLocalFile(next)}
                  ariaLabel="File"
                  placeholder="No files in data/input/."
                  options={localFiles.map((file) => ({
                    value: file.filename,
                    label: `${file.filename} (${file.size_formatted})${file.already_ingested ? " [Ingested]" : ""}`,
                  }))}
                />
              </div>

              {/* Title Input */}
              <div>
                <label className="mb-1.5 block font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
                  Title
                </label>
                <input
                  type="text"
                  value={localTitle || activeCandidate?.clean_title || ""}
                  onChange={(e) => setLocalTitle(e.target.value)}
                  placeholder="e.g. Project Hail Mary"
                  className="w-full h-10 rounded-[8px] border border-[#333333] bg-[#000000] px-3 font-sans text-[13px] text-white outline-none focus:border-[#3A3A3A]"
                />
              </div>

              {/* Subtitles */}
              <div>
                <label className="mb-1.5 block font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
                  Subtitles (.srt / .vtt)
                </label>
                <Dropdown
                  value={selectedLocalSub || activeCandidate?.companion_subtitle || ""}
                  onChange={(next) => setSelectedLocalSub(next)}
                  ariaLabel="Subtitles"
                  placeholder="No subtitles"
                  options={[
                    { value: "", label: "No subtitles" },
                    ...(activeCandidate?.all_subtitles_found ?? []).map((sub) => ({
                      value: sub,
                      label: `${sub}${sub === activeCandidate?.companion_subtitle ? " (Auto)" : ""}`,
                    })),
                  ]}
                />
              </div>

              {/* Poster Section */}
              <div>
                <label className="mb-1.5 block font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
                  Poster
                </label>
                <div className="flex flex-col sm:flex-row items-start gap-3 rounded-[10px] border border-cinema-border bg-cinema-black p-3">
                  {/* Poster Thumbnail */}
                  <div className="relative aspect-video w-28 shrink-0 overflow-hidden rounded-[8px] border border-[#222222] bg-[#181818] flex items-center justify-center">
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
                      <ImageIcon className="h-6 w-6 text-[#888888]" />
                    )}
                  </div>

                  {/* Poster Metadata & Selector */}
                  <div className="flex-1 min-w-0 space-y-1.5">
                    {localCustomPosterFile ? (
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="rounded-[6px] bg-[#222222] px-1.5 py-0.5 font-sans tnum text-[10px] text-[#A8A8A8] border border-[#333333]">
                            Custom Upload
                          </span>
                          <span className="truncate text-xs font-medium text-white">
                            {localCustomPosterFile.name}
                          </span>
                        </div>
                        <p className="text-[11px] text-cinema-muted mt-0.5">
                          {(localCustomPosterFile.size / 1024).toFixed(0)} KB · Used as poster
                        </p>
                      </div>
                    ) : selectedLocalPoster ? (
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="rounded-[6px] bg-[#222222] px-1.5 py-0.5 font-sans tnum text-[10px] text-[#D4D4D4] border border-[#333333]">
                            Auto-Detected
                          </span>
                          <span className="truncate text-xs font-medium text-white">
                            {selectedLocalPoster}
                          </span>
                        </div>
                        <p className="text-[11px] text-cinema-muted mt-0.5">
                          Found in data/input/.
                        </p>
                      </div>
                    ) : (
                      <p className="text-xs text-cinema-muted">
                        No poster found. Upload one now.
                      </p>
                    )}

                    <div className="flex items-center gap-2 pt-1">
                      <label className="cursor-pointer rounded-[6px] border border-cinema-border bg-cinema-surface px-2.5 py-1 text-xs font-medium text-white hover:bg-[#2A2A2A] transition-colors duration-150 ease-out">
                        {localCustomPosterFile || selectedLocalPoster ? "Replace" : "Choose file"}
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
                          className="sr-focusable flex h-8 items-center rounded-[6px] border border-[#333333] px-2.5 font-sans text-xs text-[#A8A8A8] transition-colors duration-150 ease-out hover:text-white"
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
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-sans tnum text-xs text-cinema-muted">Details:</span>
                  <span className="rounded-[6px] bg-cinema-black px-2 py-0.5 font-sans tnum text-[11px] text-white border border-cinema-border">
                    {activeCandidate.media_info.width}x{activeCandidate.media_info.height}
                  </span>
                  <span className="rounded-[6px] bg-cinema-black px-2 py-0.5 font-sans tnum text-[11px] text-white border border-cinema-border uppercase">
                    {activeCandidate.media_info.video_codec}
                  </span>
                  {activeCandidate.media_info.fps && (
                    <span className="rounded-[6px] bg-cinema-black px-2 py-0.5 font-sans tnum text-[11px] text-white border border-cinema-border">
                      {activeCandidate.media_info.fps.toFixed(1)} fps
                    </span>
                  )}
                  {activeCandidate.media_info.audio_tracks?.length ? (
                    <span className="rounded-[6px] bg-cinema-black px-2 py-0.5 font-sans tnum text-[11px] text-white border border-cinema-border">
                      {activeCandidate.media_info.audio_tracks[0].channels}ch {activeCandidate.media_info.audio_tracks[0].codec.toUpperCase()}
                    </span>
                  ) : null}
                  {activeCandidate.media_info.dolby_vision && (
                    <span className="rounded-[6px] bg-[#222222] px-2 py-0.5 font-sans tnum text-[11px] text-[#A8A8A8] border border-[#333333] font-semibold">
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
                className="mt-4 flex h-10 items-center justify-center gap-2 rounded-[8px] bg-white px-4 font-sans text-[13px] font-semibold text-black hover:bg-[#E8E8E8] transition-colors duration-150 ease-out disabled:opacity-40"
              >
                <Zap className="h-4 w-4 fill-cinema-black" />
                <span>{isSubmittingLocal ? "Ingesting…" : "Ingest"}</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* MODE 2: BROWSER DRAG-AND-DROP UPLOAD */}
      {activeMode === "upload" && (
        <div className="rounded-[14px] border border-[#222222] bg-[#161616] p-5 space-y-4">
          <div>
            <h3 className="font-sans text-[15px] font-semibold text-white">Upload</h3>
            <p className="mt-1 text-xs text-cinema-muted">
              Uploads directly to Hafflix.
            </p>
          </div>

          <div className="space-y-4">
            <div>
              <label className="mb-1.5 block font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]">
                Title
              </label>
              <input
                type="text"
                value={uploadTitle}
                onChange={(e) => setUploadTitle(e.target.value)}
                placeholder="e.g. Blade Runner 2049"
                className="w-full h-10 rounded-[8px] border border-[#333333] bg-[#000000] px-3 font-sans text-[13px] text-white outline-none focus:border-[#3A3A3A]"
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
              className={`flex flex-col items-center justify-center rounded-[12px] border border-dashed p-6 transition-colors duration-150 ease-out ${
                isDragging
                  ? "border-white bg-white/5"
                  : "border-[#222222] bg-[#000000] hover:border-[#333333]"
              }`}
            >
              <UploadCloud className="mb-2 h-6 w-6 text-[#888888]" />
              <p className="font-medium text-sm text-white">
                Drop files here
              </p>
              <p className="text-xs text-cinema-muted mt-1">
                MKV, MP4, MOV, SRT, VTT, JPG, PNG, WebP.
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
                <label className="sr-focusable flex h-9 cursor-pointer items-center rounded-[8px] border border-[#333333] bg-[#222222] px-3 font-sans text-[13px] font-medium text-white transition-colors duration-150 ease-out hover:bg-[#2A2A2A]">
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
                <label className="sr-focusable flex h-9 cursor-pointer items-center rounded-[8px] border border-[#333333] bg-[#222222] px-3 font-sans text-[13px] font-medium text-white transition-colors duration-150 ease-out hover:bg-[#2A2A2A]">
                  Choose Subtitle
                  <input
                    type="file"
                    accept=".srt,.vtt,.ass"
                    onChange={(e) => setSubtitleFile(e.target.files?.[0] || null)}
                    className="hidden"
                  />
                </label>
                <label className="sr-focusable flex h-9 cursor-pointer items-center rounded-[8px] border border-[#333333] bg-[#222222] px-3 font-sans text-[13px] font-medium text-white transition-colors duration-150 ease-out hover:bg-[#2A2A2A]">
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
                  <div className="flex items-center gap-2 rounded-[8px] border border-[#222222] bg-[#000000] px-3 py-1.5 font-sans text-xs text-white">
                    <FileVideo className="h-4 w-4 text-[#888888]" />
                    <span className="font-medium">{videoFile.name}</span>
                    <span className="text-cinema-muted">({(videoFile.size / (1024 * 1024)).toFixed(1)} MB)</span>
                  </div>
                )}
                {subtitleFile && (
                  <div className="flex items-center gap-2 rounded-[8px] border border-[#222222] bg-[#000000] px-3 py-1.5 font-sans text-xs text-white">
                    <Subtitles className="h-4 w-4 text-[#888888]" />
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
                  <div className="flex items-center gap-2 rounded-[8px] border border-[#222222] bg-[#000000] px-2.5 py-1 font-sans text-xs text-white">
                    <div className="h-6 w-10 overflow-hidden rounded-[4px] bg-cinema-surface shrink-0">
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
              <div className="space-y-2 rounded-[10px] border border-cinema-border bg-cinema-black p-4">
                <div className="flex items-center justify-between text-xs font-sans tnum">
                  <span className="text-white">Uploading {uploadProgress}%</span>
                  <span className="text-cinema-muted">{uploadSpeed || "Uploading…"}</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#222222]">
                  <div
                    className="h-full w-full bg-white origin-left will-change-transform transition-transform duration-150 ease-linear"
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
              className="flex h-10 items-center justify-center gap-2 rounded-[8px] bg-white px-4 font-sans text-[13px] font-semibold text-black hover:bg-[#E8E8E8] transition-colors duration-150 ease-out disabled:opacity-40"
            >
              <Play className="h-4 w-4 fill-cinema-black" />
              <span>{isUploading ? "Uploading…" : "Upload and ingest"}</span>
            </button>
          </div>
        </div>
      )}

      </>
      )}

      {/* Status Alert */}
      {statusMessage && (
        <div className="rounded-[8px] border border-[#222222] bg-[#181818] px-4 py-3 font-sans text-xs text-[#A8A8A8]">
          {statusMessage}
        </div>
      )}
    </div>
  );
};
