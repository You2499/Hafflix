"use client";

import React, { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  Check,
  Copy,
  Download,
  Filter,
  Pause,
  Play,
  Search,
  Terminal,
  Trash2,
} from "lucide-react";
import type { LogEntry } from "@/hooks/useJobLogs";

interface LiveTerminalConsoleProps {
  logs: LogEntry[];
  isStreamPaused: boolean;
  onTogglePause: () => void;
  onClearLogs: () => void;
  jobTitle?: string;
}

export type CategoryFilter = "ALL" | "VIDEO" | "AUDIO" | "VMAF" | "QC" | "ERRORS";

const MAX_RENDERED_LINES = 300;

export const LiveTerminalConsole: React.FC<LiveTerminalConsoleProps> = memo(function LiveTerminalConsole({
  logs,
  isStreamPaused,
  onTogglePause,
  onClearLogs,
  jobTitle,
}) {
  const terminalRef = useRef<HTMLDivElement | null>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const [filterText, setFilterText] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<CategoryFilter>("ALL");
  const [hasCopied, setHasCopied] = useState(false);

  // Asynchronous auto-scroll using requestAnimationFrame (eliminates synchronous layout thrashing)
  useEffect(() => {
    if (autoScroll && terminalRef.current) {
      const rafId = requestAnimationFrame(() => {
        if (terminalRef.current) {
          terminalRef.current.scrollTop = terminalRef.current.scrollHeight;
        }
      });
      return () => cancelAnimationFrame(rafId);
    }
  }, [logs.length, autoScroll]);

  const handleScroll = () => {
    if (!terminalRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = terminalRef.current;
    const isAtBottom = scrollHeight - scrollTop - clientHeight < 50;
    setAutoScroll(isAtBottom);
  };

  const scrollToBottom = () => {
    if (terminalRef.current) {
      terminalRef.current.scrollTop = terminalRef.current.scrollHeight;
      setAutoScroll(true);
    }
  };

  // High-performance filter over logs with tokenization
  const filteredLogs = useMemo(() => {
    const query = filterText.trim().toLowerCase();
    const category = selectedCategory;

    return logs.filter((entry) => {
      // 1. Category Filter
      if (category === "ERRORS") {
        if (entry.level !== "ERROR" && entry.level !== "WARN") return false;
      } else if (category !== "ALL") {
        const stageStr = (entry.stage || "").toUpperCase();
        if (!stageStr.includes(category)) return false;
      }

      // 2. Search Text
      if (query) {
        const text = `${entry.stage} ${entry.message}`.toLowerCase();
        return text.includes(query);
      }
      return true;
    });
  }, [logs, selectedCategory, filterText]);

  // Windowed display: while keeping 100% of logs in memory for export/search,
  // render the latest 300 active lines in the DOM to eliminate GC churn and 60fps drops
  const visibleLogs = useMemo(() => {
    if (filteredLogs.length <= MAX_RENDERED_LINES) {
      return filteredLogs;
    }
    return filteredLogs.slice(-MAX_RENDERED_LINES);
  }, [filteredLogs]);

  const copyLogs = () => {
    const text = filteredLogs
      .map((l) => `[${l.timestamp}] [${l.stage}] [${l.level}] ${l.message}`)
      .join("\n");
    navigator.clipboard.writeText(text).then(() => {
      setHasCopied(true);
      setTimeout(() => setHasCopied(false), 2000);
    });
  };

  const downloadLogs = () => {
    const text = logs
      .map((l) => `[${l.timestamp}] [${l.stage}] [${l.level}] ${l.message}`)
      .join("\n");
    const blob = new Blob([text], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `cinema-pipeline-${Date.now()}.log`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex flex-col rounded-xl border border-cinema-border bg-cinema-black overflow-hidden shadow-2xl">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cinema-border bg-cinema-surface px-4 py-3">
        <div className="flex items-center gap-2">
          <Terminal className="h-4 w-4 text-status-running" />
          <span className="font-mono text-xs font-semibold text-white">
            {jobTitle ? `Live Pipeline Terminal — ${jobTitle}` : "Live Pipeline Terminal"}
          </span>
          <span className="rounded bg-cinema-black px-2 py-0.5 font-mono text-[11px] text-cinema-muted border border-cinema-border tabular-nums">
            {logs.length} lines {filteredLogs.length !== logs.length && `(${filteredLogs.length} filtered)`}
          </span>
          {isStreamPaused && (
            <span className="rounded bg-status-pending/20 px-2 py-0.5 font-mono text-[10px] font-semibold text-status-pending border border-status-pending/40">
              BUFFERING (PAUSED)
            </span>
          )}
        </div>

        {/* Controls */}
        <div className="flex items-center gap-2">
          {/* Pause / Resume */}
          <button
            type="button"
            onClick={onTogglePause}
            className={`flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium border transition ${
              isStreamPaused
                ? "border-status-running bg-status-running/10 text-status-running hover:bg-status-running/20"
                : "border-cinema-border bg-cinema-black text-cinema-muted hover:text-white"
            }`}
            title={isStreamPaused ? "Resume Live Stream" : "Pause Stream"}
          >
            {isStreamPaused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
            <span>{isStreamPaused ? "Resume" : "Pause"}</span>
          </button>

          {/* Copy */}
          <button
            type="button"
            onClick={copyLogs}
            className="flex items-center gap-1 rounded border border-cinema-border bg-cinema-black px-2.5 py-1 text-xs font-medium text-cinema-muted hover:text-white transition"
            title="Copy Filtered Logs"
          >
            {hasCopied ? <Check className="h-3 w-3 text-status-success" /> : <Copy className="h-3 w-3" />}
            <span>{hasCopied ? "Copied!" : "Copy"}</span>
          </button>

          {/* Download */}
          <button
            type="button"
            onClick={downloadLogs}
            className="flex items-center gap-1 rounded border border-cinema-border bg-cinema-black px-2.5 py-1 text-xs font-medium text-cinema-muted hover:text-white transition"
            title="Download Full Log File"
          >
            <Download className="h-3 w-3" />
            <span className="hidden sm:inline">Export</span>
          </button>

          {/* Clear */}
          <button
            type="button"
            onClick={onClearLogs}
            className="rounded border border-cinema-border bg-cinema-black p-1 text-cinema-muted hover:text-status-error hover:border-status-error/40 transition"
            title="Clear Display"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cinema-border/60 bg-cinema-surface/50 px-4 py-2">
        {/* Search */}
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-cinema-muted" />
          <input
            type="text"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Search logs (regex/text)..."
            className="w-full rounded border border-cinema-border bg-cinema-black pl-8 pr-3 py-1 font-mono text-xs text-white placeholder-cinema-muted outline-none focus:border-cinema-muted"
          />
        </div>

        {/* Category Pills */}
        <div className="flex items-center gap-1.5 overflow-x-auto">
          <Filter className="h-3.5 w-3.5 text-cinema-muted" />
          {(["ALL", "VIDEO", "AUDIO", "VMAF", "QC", "ERRORS"] as CategoryFilter[]).map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCategory(cat)}
              className={`rounded px-2 py-0.5 font-mono text-[10px] font-medium border transition ${
                selectedCategory === cat
                  ? "border-white bg-white text-cinema-black font-semibold"
                  : "border-cinema-border bg-cinema-black text-cinema-muted hover:text-white"
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      {/* Terminal Viewport */}
      <div className="relative">
        <div
          ref={terminalRef}
          onScroll={handleScroll}
          className="h-[460px] overflow-y-auto p-3 font-mono text-xs select-text space-y-0.5 scrollbar-thin scrollbar-thumb-cinema-border scrollbar-track-cinema-black"
        >
          {visibleLogs.length === 0 ? (
            <div className="flex h-full items-center justify-center text-cinema-muted">
              <span>{logs.length === 0 ? "Awaiting worker pipeline events…" : "No logs match current filter."}</span>
            </div>
          ) : (
            visibleLogs.map((entry) => {
              const lvl = (entry.level || "INFO").toUpperCase();
              let lvlColor = "text-cinema-muted";
              let msgColor = "text-zinc-300";

              if (lvl === "ERROR") {
                lvlColor = "text-status-error font-bold";
                msgColor = "text-status-error font-medium bg-status-error/10 px-1 rounded";
              } else if (lvl === "WARN") {
                lvlColor = "text-status-pending font-semibold";
                msgColor = "text-status-pending";
              } else if (lvl === "SUCCESS") {
                lvlColor = "text-status-success font-semibold";
                msgColor = "text-status-success";
              }

              const stageColor =
                entry.stage.includes("VIDEO")
                  ? "text-status-running border-status-running/30 bg-status-running/10"
                  : entry.stage.includes("AUDIO")
                  ? "text-status-pending border-status-pending/30 bg-status-pending/10"
                  : entry.stage.includes("QC")
                  ? "text-status-success border-status-success/30 bg-status-success/10"
                  : "text-cinema-muted border-cinema-border bg-cinema-surface";

              return (
                <div
                  key={entry.id ? `log-${entry.id}` : `log-${entry.timestamp}-${entry.message.slice(0, 20)}`}
                  className="flex items-start gap-2 py-0.5 px-1.5 rounded hover:bg-cinema-surface/60 transition group leading-relaxed"
                >
                  <span className="text-zinc-600 shrink-0 text-[11px] select-none">
                    {entry.timestamp || "00:00:00"}
                  </span>
                  <span className={`shrink-0 text-[10px] px-1 py-0.2 rounded border ${stageColor} select-none font-semibold`}>
                    [{entry.stage}]
                  </span>
                  <span className={`shrink-0 text-[11px] font-mono ${lvlColor} select-none`}>
                    [{lvl}]
                  </span>
                  <span className={`break-all ${msgColor}`}>
                    {entry.message}
                  </span>
                </div>
              );
            })
          )}
        </div>

        {/* Scroll To Bottom Button */}
        {!autoScroll && (
          <button
            type="button"
            onClick={scrollToBottom}
            className="absolute bottom-3 right-4 flex items-center gap-1.5 rounded-full border border-cinema-border bg-cinema-surface/90 px-3 py-1 text-xs font-medium text-white shadow-lg backdrop-blur hover:bg-cinema-elevated transition"
          >
            <ArrowDown className="h-3.5 w-3.5 text-status-running" />
            <span>Scroll to bottom</span>
          </button>
        )}
      </div>
    </div>
  );
});
