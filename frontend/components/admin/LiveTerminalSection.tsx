"use client";

import React, { useEffect, useRef, useState, useMemo } from "react";
import { LogEntry } from "@/types/admin";
import {
  Terminal,
  ArrowDown,
  Trash2,
  Search,
  Pause,
  Play,
  Copy,
  Check,
  Filter,
  Download,
} from "lucide-react";

interface LiveTerminalSectionProps {
  logs: LogEntry[];
  connectionMode?: "sse" | "polling";
  isStreamPaused: boolean;
  onToggleStreamPause: () => void;
  onClearLogs: () => void;
}

export type LogCategory = "ALL" | "PACKAGING" | "AUDIO" | "SUBTITLES" | "VISUALS" | "ERRORS";

export const LiveTerminalSection: React.FC<LiveTerminalSectionProps> = ({
  logs,
  connectionMode = "sse",
  isStreamPaused,
  onToggleStreamPause,
  onClearLogs,
}) => {
  const terminalContainerRef = useRef<HTMLDivElement | null>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const [filterText, setFilterText] = useState("");
  const [selectedLevel, setSelectedLevel] = useState<string>("ALL");
  const [selectedCategory, setSelectedCategory] = useState<LogCategory>("ALL");
  const [hasCopied, setHasCopied] = useState(false);

  // Localized internal container scrolling - never touches or scrolls parent elements!
  useEffect(() => {
    if (autoScroll && terminalContainerRef.current) {
      terminalContainerRef.current.scrollTop = terminalContainerRef.current.scrollHeight;
    }
  }, [logs, autoScroll]);

  const filteredLogs = useMemo(() => {
    return logs.filter((l) => {
      const lvl = l?.level || "INFO";
      const matchesLevel = selectedLevel === "ALL" || lvl === selectedLevel;

      const stageStr = (l?.stage || "General").toLowerCase();
      const msgStr = (l?.message || "").toLowerCase();

      let matchesCategory = true;
      if (selectedCategory === "PACKAGING") {
        matchesCategory =
          stageStr.includes("packaging") ||
          stageStr.includes("zero-loss") ||
          msgStr.includes("[packaging]") ||
          msgStr.includes("remux") ||
          msgStr.includes("downsample") ||
          msgStr.includes("segment");
      } else if (selectedCategory === "AUDIO") {
        matchesCategory =
          stageStr.includes("audio") ||
          stageStr.includes("stem") ||
          msgStr.includes("[audio]") ||
          msgStr.includes("dialogue") ||
          msgStr.includes("atmosphere") ||
          msgStr.includes("dsp");
      } else if (selectedCategory === "SUBTITLES") {
        matchesCategory =
          stageStr.includes("subtitle") ||
          stageStr.includes("alignment") ||
          stageStr.includes("whisper") ||
          msgStr.includes("[subtitles]") ||
          msgStr.includes("caption");
      } else if (selectedCategory === "VISUALS") {
        matchesCategory =
          stageStr.includes("visuals") ||
          stageStr.includes("thumbnail") ||
          stageStr.includes("keyfram") ||
          stageStr.includes("ambient") ||
          msgStr.includes("[visuals]") ||
          msgStr.includes("[ambient]");
      } else if (selectedCategory === "ERRORS") {
        matchesCategory = lvl === "ERROR" || lvl === "WARN";
      }

      const query = filterText.trim().toLowerCase();
      const matchesQuery =
        query === "" ||
        msgStr.includes(query) ||
        stageStr.includes(query) ||
        lvl.toLowerCase().includes(query);

      return matchesLevel && matchesCategory && matchesQuery;
    });
  }, [logs, selectedLevel, selectedCategory, filterText]);

  const handleCopyLogs = () => {
    const formatted = filteredLogs
      .map((l) => `[${l?.timestamp || ""}] [${l?.stage || "General"}] [${l?.level || "INFO"}] ${l?.message || ""}`)
      .join("\n");
    navigator.clipboard.writeText(formatted).then(() => {
      setHasCopied(true);
      setTimeout(() => setHasCopied(false), 1500);
    });
  };

  const handleDownloadLog = () => {
    window.open("/api/pipeline/logs/export", "_blank");
  };

  const renderHighlightedMessage = (message: string, query: string) => {
    if (!query.trim()) return message;
    try {
      const parts = message.split(new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "gi"));
      return parts.map((part, i) =>
        part.toLowerCase() === query.toLowerCase() ? (
          <mark key={i} className="bg-amber-400/30 text-amber-200 px-0.5 rounded">
            {part}
          </mark>
        ) : (
          part
        )
      );
    } catch {
      return message;
    }
  };

  return (
    <div className="h-full flex flex-col space-y-4">
      {/* Console Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/70 p-4 shrink-0">
        {/* Stream Status & Title */}
        <div className="flex items-center space-x-3">
          <div className="flex items-center space-x-2">
            <Terminal className="h-4 w-4 text-zinc-300" />
            <h2 className="text-sm font-semibold tracking-tight text-white font-sans">
              Activity Log
            </h2>
          </div>
          <span className="inline-flex items-center space-x-1.5 px-2 py-0.5 rounded-md border border-zinc-800 bg-zinc-900 text-[10px] font-mono text-zinc-300">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isStreamPaused
                  ? "bg-amber-400"
                  : connectionMode === "polling"
                  ? "bg-amber-400"
                  : "bg-emerald-400"
              }`}
            />
            <span>
              {isStreamPaused
                ? "Paused"
                : connectionMode === "polling"
                ? "Polling (800ms)"
                : "Live SSE"}
            </span>
          </span>
        </div>

        {/* Action Controls */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Search Filter */}
          <div className="relative">
            <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-zinc-500" />
            <input
              type="text"
              placeholder="Search logs..."
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              className="w-44 sm:w-56 rounded-md border border-zinc-800 bg-zinc-900 pl-8 pr-3 py-1 text-xs font-mono text-white placeholder-zinc-500 focus:outline-none focus:border-zinc-600 transition-colors"
            />
          </div>

          {/* Pause / Resume Stream */}
          <button
            type="button"
            onClick={onToggleStreamPause}
            className="flex items-center space-x-1.5 rounded-md border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-xs font-mono text-zinc-300 hover:bg-zinc-700 hover:text-white transition-colors"
            title={isStreamPaused ? "Resume live streaming" : "Pause live streaming"}
          >
            {isStreamPaused ? (
              <>
                <Play className="h-3 w-3 text-emerald-400 fill-emerald-400" />
                <span>Resume</span>
              </>
            ) : (
              <>
                <Pause className="h-3 w-3 text-amber-400" />
                <span>Pause</span>
              </>
            )}
          </button>

          {/* Copy All Logs */}
          <button
            type="button"
            onClick={handleCopyLogs}
            disabled={filteredLogs.length === 0}
            className="flex items-center space-x-1.5 rounded-md border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-xs font-mono text-zinc-300 hover:bg-zinc-700 hover:text-white transition-colors disabled:opacity-40"
            title="Copy logs to clipboard"
          >
            {hasCopied ? (
              <>
                <Check className="h-3 w-3 text-emerald-400" />
                <span className="text-emerald-400 font-semibold">Copied!</span>
              </>
            ) : (
              <>
                <Copy className="h-3 w-3 text-zinc-400" />
                <span>Copy</span>
              </>
            )}
          </button>

          {/* Download Log File */}
          <button
            type="button"
            onClick={handleDownloadLog}
            className="flex items-center space-x-1.5 rounded-md border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-xs font-mono text-zinc-300 hover:bg-zinc-700 hover:text-white transition-colors"
            title="Download full pipeline.log file"
          >
            <Download className="h-3 w-3 text-zinc-400" />
            <span>Download</span>
          </button>

          {/* Clear Logs */}
          <button
            type="button"
            onClick={onClearLogs}
            disabled={logs.length === 0}
            className="flex items-center space-x-1.5 rounded-md border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-xs font-mono text-zinc-400 hover:text-red-400 hover:bg-zinc-700 transition-colors disabled:opacity-40"
            title="Clear logs"
          >
            <Trash2 className="h-3 w-3" />
            <span>Clear</span>
          </button>

          {/* Auto Scroll Toggle */}
          <button
            type="button"
            onClick={() => setAutoScroll(!autoScroll)}
            className={`flex items-center space-x-1.5 rounded-md border px-2.5 py-1 text-xs font-mono transition-colors ${
              autoScroll
                ? "border-zinc-600 bg-zinc-800 text-white"
                : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200"
            }`}
            title="Auto-scroll to bottom"
          >
            <ArrowDown className={`h-3 w-3 ${autoScroll ? "text-emerald-400" : "text-zinc-500"}`} />
            <span>Auto-scroll</span>
          </button>
        </div>
      </div>

      {/* Category Pills & Severity Filter Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        {/* Category Pills */}
        <div className="flex flex-wrap items-center gap-1">
          {(
            [
              { id: "ALL", label: "All" },
              { id: "PACKAGING", label: "[Packaging]" },
              { id: "AUDIO", label: "[Audio]" },
              { id: "SUBTITLES", label: "[Subtitles]" },
              { id: "VISUALS", label: "[Visuals]" },
              { id: "ERRORS", label: "[Errors/Warns]" },
            ] as const
          ).map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => setSelectedCategory(cat.id)}
              className={`px-2 py-0.5 rounded text-[11px] font-mono transition-colors border ${
                selectedCategory === cat.id
                  ? "bg-zinc-800 border-zinc-600 text-white font-semibold"
                  : "border-zinc-800/80 bg-zinc-900/50 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900"
              }`}
            >
              {cat.label}
            </button>
          ))}
        </div>

        {/* Severity Levels */}
        <div className="flex items-center gap-1">
          <span className="text-[11px] font-mono text-zinc-500 mr-1 flex items-center space-x-1">
            <Filter className="h-3 w-3" />
            <span>Level:</span>
          </span>
          {["ALL", "INFO", "WARN", "ERROR", "SUCCESS"].map((lvl) => (
            <button
              key={lvl}
              type="button"
              onClick={() => setSelectedLevel(lvl)}
              className={`px-2 py-0.5 rounded text-[11px] font-mono transition-colors ${
                selectedLevel === lvl
                  ? "bg-zinc-800 text-white font-semibold"
                  : "text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900"
              }`}
            >
              {lvl}
            </button>
          ))}
          <span className="text-[11px] font-mono text-zinc-500 ml-2">
            {filteredLogs.length} / {logs.length}
          </span>
        </div>
      </div>

      {/* Monospace Output Window (Internal scrolling ref) */}
      <div
        ref={terminalContainerRef}
        className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 font-mono text-xs flex-1 min-h-[380px] max-h-[560px] overflow-y-auto space-y-1 select-text scrollbar-thin scrollbar-thumb-zinc-800 shadow-inner"
      >
        {filteredLogs.length === 0 ? (
          <div className="h-full min-h-[200px] flex flex-col items-center justify-center text-zinc-600 space-y-2">
            <Terminal className="h-8 w-8 text-zinc-700" />
            <p className="text-xs">No activity logged matching current filters.</p>
          </div>
        ) : (
          filteredLogs.map((entry, idx) => {
            const lvl = entry?.level || "INFO";
            let textColor = "text-zinc-300";
            let levelColor = "text-zinc-400";
            if (lvl === "ERROR") {
              textColor = "text-red-400 font-medium";
              levelColor = "text-red-500 font-bold";
            } else if (lvl === "WARN") {
              textColor = "text-amber-300";
              levelColor = "text-amber-400 font-semibold";
            } else if (lvl === "SUCCESS") {
              textColor = "text-emerald-300 font-medium";
              levelColor = "text-emerald-400 font-semibold";
            }

            const stageStr = entry?.stage || "General";
            const isPackagingStage =
              stageStr.toLowerCase().includes("packaging") ||
              (entry?.message || "").includes("[Packaging]");

            return (
              <div
                key={entry?.id || idx}
                className="flex items-start space-x-2 py-0.5 px-1.5 rounded hover:bg-zinc-900/60 transition-colors leading-relaxed group"
              >
                <span className="text-zinc-600 select-none shrink-0 text-[11px]">
                  {entry?.timestamp || ""}
                </span>
                {isPackagingStage ? (
                  <span className="text-cyan-400 font-medium select-none shrink-0 text-[11px] px-1 bg-cyan-950/40 rounded border border-cyan-900/60">
                    [{stageStr}]
                  </span>
                ) : (
                  <span className="text-zinc-500 select-none shrink-0 text-[11px]">
                    [{stageStr}]
                  </span>
                )}
                <span className={`shrink-0 text-[11px] uppercase ${levelColor}`}>
                  [{lvl}]
                </span>
                <span className={`break-all ${textColor}`}>
                  {renderHighlightedMessage(entry?.message || "", filterText)}
                </span>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
