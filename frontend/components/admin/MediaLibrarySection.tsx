"use client";

import React, { useRef, useState } from "react";
import { UploadedFile } from "@/types/admin";
import { StreamInspectorBadge } from "./StreamInspectorBadge";
import {
  UploadCloud,
  FileVideo,
  Play,
  Trash2,
  CheckCircle2,
  Clock,
  AlertCircle,
  FileText,
} from "lucide-react";

interface MediaLibrarySectionProps {
  uploads: UploadedFile[];
  uploadProgress: number | null;
  uploadSpeed: string | null;
  onUpload: (file: File, autoStart: boolean, targetMovie?: string) => Promise<any>;
  onDeleteUpload: (filename: string) => Promise<any>;
  onStartPipeline: (inputFile: string, subtitleFile?: string) => Promise<any>;
  isProcessing: boolean;
  onSwitchTab?: (tab: any) => void;
}

export const MediaLibrarySection: React.FC<MediaLibrarySectionProps> = ({
  uploads,
  uploadProgress,
  uploadSpeed,
  onUpload,
  onDeleteUpload,
  onStartPipeline,
  isProcessing,
  onSwitchTab,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const subtitleInputRef = useRef<HTMLInputElement | null>(null);
  const [targetMovieForSub, setTargetMovieForSub] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [autoStart, setAutoStart] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    await processFiles(files);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleSubtitleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0 || !targetMovieForSub) return;
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      await onUpload(files[0], false, targetMovieForSub);
      setSuccessMessage(`Attached subtitle file to ${targetMovieForSub}.`);
    } catch (err: any) {
      setErrorMessage(err.message || "Failed to attach companion subtitle");
    } finally {
      setTargetMovieForSub(null);
      if (subtitleInputRef.current) subtitleInputRef.current.value = "";
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const fileList = e.dataTransfer.files;
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    await processFiles(files);
  };

  const processFiles = async (files: File[]) => {
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const subRegex = /\.(srt|vtt|ass|ssa|sub)$/i;
      const subtitleFiles = files.filter((f) => subRegex.test(f.name));
      const videoFiles = files.filter((f) => !subRegex.test(f.name));

      // Upload subtitles first so they are present in data/input/ for auto-pairing
      for (const sub of subtitleFiles) {
        await onUpload(sub, false);
      }

      // Upload video file(s)
      for (const video of videoFiles) {
        await onUpload(video, autoStart);
      }

      if (videoFiles.length > 0) {
        const lead = videoFiles[0].name;
        setSuccessMessage(
          autoStart
            ? `Uploaded ${lead}. Processing started automatically.`
            : `Uploaded ${lead}. Ready in data/input/.`
        );
        if (autoStart && onSwitchTab) {
          setTimeout(() => onSwitchTab("pipeline"), 500);
        }
      } else if (subtitleFiles.length > 0) {
        setSuccessMessage(`Uploaded ${subtitleFiles.length} subtitle file(s).`);
      }
    } catch (err: any) {
      setErrorMessage(err.message || "Upload failed. Please check backend connectivity.");
    }
  };

  const triggerSubtitleUpload = (movieFilename: string) => {
    setTargetMovieForSub(movieFilename);
    subtitleInputRef.current?.click();
  };

  const formatFileSize = (mb: number) => {
    if (mb >= 1024) {
      return `${(mb / 1024).toFixed(2)} GB`;
    }
    return `${mb.toFixed(1)} MB`;
  };

  return (
    <div className="space-y-6">
      <input
        ref={subtitleInputRef}
        type="file"
        accept=".srt,.vtt,.ass,.ssa"
        className="hidden"
        onChange={handleSubtitleFileChange}
      />

      {/* Header Controls */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold text-zinc-100">Movies</h2>
          <p className="text-xs text-zinc-400 mt-0.5">
            Drop a single movie file (MKV, MP4, MOV) to auto-process at native resolution.
          </p>
        </div>

        <label className="flex items-center space-x-2 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-300 hover:border-zinc-700 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={autoStart}
            onChange={(e) => setAutoStart(e.target.checked)}
            className="rounded border-zinc-700 bg-zinc-800 text-white focus:ring-0"
          />
          <span>Auto-process upon upload</span>
        </label>
      </div>

      {/* Upload Dropzone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        onClick={() => fileInputRef.current?.click()}
        className={`relative flex flex-col items-center justify-center rounded-xl border border-dashed p-8 transition-colors cursor-pointer select-none ${
          isDragging
            ? "border-zinc-500 bg-zinc-900"
            : "border-zinc-800 bg-zinc-950/60 hover:border-zinc-700 hover:bg-zinc-900/40"
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="video/*,.mkv,.mp4,.mov,.webm,.avi,.srt,.vtt,.ass,.ssa"
          multiple
          className="hidden"
          onChange={handleFileChange}
        />

        <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-300 mb-3">
          <UploadCloud className="h-5 w-5" />
        </div>

        <div className="text-xs font-medium text-zinc-200">
          Drop single movie file (MKV, MP4, MOV) to auto-process, or <span className="underline text-white font-semibold">browse file</span>
        </div>
        <p className="mt-1 text-[11px] text-zinc-500 font-mono">
          Single file upload • Auto-detects embedded subtitles & companion SRT • Highest native resolution
        </p>

        {uploadProgress !== null && (
          <div className="mt-4 w-full max-w-sm space-y-1.5">
            <div className="flex justify-between font-mono text-xs text-zinc-300">
              <span>Uploading...</span>
              <span>
                {uploadProgress}% {uploadSpeed && `(${uploadSpeed})`}
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-zinc-800 overflow-hidden">
              <div
                className="h-full bg-zinc-100 transition-all duration-150"
                style={{ width: `${uploadProgress}%` }}
              />
            </div>
          </div>
        )}
      </div>

      {/* Alert Notifications */}
      {successMessage && (
        <div className="flex items-center space-x-2 rounded-lg border border-emerald-900/50 bg-emerald-950/20 p-3 text-xs text-emerald-400">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{successMessage}</span>
        </div>
      )}

      {errorMessage && (
        <div className="flex items-center space-x-2 rounded-lg border border-red-900/50 bg-red-950/20 p-3 text-xs text-red-400">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* Source Files Table */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-medium uppercase tracking-wider text-zinc-400">
            Source files in data/input/
          </h3>
          <span className="font-mono text-xs text-zinc-500">
            {uploads.length} {uploads.length === 1 ? "file" : "files"}
          </span>
        </div>

        <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 overflow-hidden">
          {uploads.length === 0 ? (
            <div className="p-8 text-center text-xs text-zinc-500">
              No files found in data/input/. Drop a video file above to get started.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-zinc-800 bg-zinc-900/60 font-medium text-zinc-400">
                  <tr>
                    <th className="px-4 py-2.5">File</th>
                    <th className="px-4 py-2.5">Size</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5">Streams</th>
                    <th className="px-4 py-2.5">Companion SRT</th>
                    <th className="px-4 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/60">
                  {uploads.map((file) => {
                    const subs = file.subtitles;
                    const hasExternal = subs?.has_external;

                    return (
                      <tr key={file.filename} className="hover:bg-zinc-900/30 transition-colors">
                        {/* File Name */}
                        <td className="px-4 py-3 font-medium text-zinc-100 flex items-center space-x-2">
                          <FileVideo className="h-4 w-4 text-zinc-400 shrink-0" />
                          <span className="truncate max-w-xs">{file.filename}</span>
                        </td>

                        {/* Size */}
                        <td className="px-4 py-3 font-mono text-zinc-400">
                          {formatFileSize(file.mb)}
                        </td>

                        {/* Status */}
                        <td className="px-4 py-3">
                          {file.is_processed ? (
                            <span className="inline-flex items-center space-x-1 text-emerald-400">
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              <span>Ready</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center space-x-1 text-amber-400">
                              <Clock className="h-3.5 w-3.5" />
                              <span>Pending</span>
                            </span>
                          )}
                        </td>

                        {/* Stream Badges */}
                        <td className="px-4 py-3">
                          <StreamInspectorBadge subtitles={file.subtitles} />
                        </td>

                        {/* Companion Subtitle */}
                        <td className="px-4 py-3">
                          {hasExternal ? (
                            <span className="inline-flex items-center space-x-1.5 rounded bg-zinc-900 border border-zinc-700 px-2 py-0.5 text-[11px] text-zinc-200">
                              <FileText className="h-3 w-3 text-zinc-400" />
                              <span className="truncate max-w-[120px]">{subs?.external_filename}</span>
                              <button
                                type="button"
                                onClick={() => {
                                  if (subs?.external_filename) onDeleteUpload(subs.external_filename);
                                }}
                                className="text-zinc-500 hover:text-red-400 ml-1"
                                title="Remove companion subtitle"
                              >
                                ×
                              </button>
                            </span>
                          ) : (
                            <span className="text-zinc-500 text-[11px]">None attached</span>
                          )}
                        </td>

                        {/* Actions */}
                        <td className="px-4 py-3 text-right">
                          <div className="flex items-center justify-end space-x-2">
                            {/* Attach SRT */}
                            <button
                              type="button"
                              onClick={() => triggerSubtitleUpload(file.filename)}
                              className="rounded border border-zinc-700 bg-zinc-800 px-2 py-1 text-[11px] text-zinc-300 hover:bg-zinc-700 hover:text-zinc-100 transition-colors"
                            >
                              {hasExternal ? "Replace SRT" : "Attach SRT"}
                            </button>

                            {/* View Diagnostics if processed */}
                            {file.is_processed && onSwitchTab && (
                              <button
                                type="button"
                                onClick={() => onSwitchTab("diagnostics")}
                                className="rounded border border-emerald-800/80 bg-emerald-950/50 px-2 py-1 text-[11px] text-emerald-300 hover:bg-emerald-900/60 transition-colors"
                                title="View Ingestion Ground Truth Diagnostics"
                              >
                                Diagnostics
                              </button>
                            )}

                            {/* Process video */}
                            <button
                              type="button"
                              onClick={async () => {
                                await onStartPipeline(file.filename, subs?.external_filename || undefined);
                                if (onSwitchTab) onSwitchTab("pipeline");
                              }}
                              disabled={isProcessing}
                              className="flex items-center space-x-1 rounded bg-zinc-100 hover:bg-white text-zinc-950 px-2.5 py-1 text-[11px] font-semibold transition-colors disabled:opacity-40"
                              title="Process video"
                            >
                              <Play className="h-3 w-3 fill-zinc-950" />
                              <span>Process video</span>
                            </button>

                            {/* Delete */}
                            <button
                              type="button"
                              onClick={() => onDeleteUpload(file.filename)}
                              className="rounded p-1 text-zinc-500 hover:text-red-400 hover:bg-zinc-800 transition-colors"
                              title="Delete source video"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
