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

const MAX_RENDERED_LINES = 1000;

export const LiveTerminalConsole: React.FC<LiveTerminalConsoleProps> = memo(function LiveTerminalConsole({
  logs,
  isStreamPaused,
  onTogglePause,
  onClearLogs,
  jobTitle,
}) {
  const terminalRef = useRef<HTMLDivElement | null>(null);
  const lastScrollTopRef = useRef<number>(0);
  const [autoScroll, setAutoScroll] = useState(true);
  const [filterText, setFilterText] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<CategoryFilter>("ALL");
  const [hasCopied, setHasCopied] = useState(false);

  // Identity of the newest row drives follow
  const lastLog = logs.length > 0 ? logs[logs.length - 1] : undefined;
  const lastLogId = lastLog?.id ?? null;

  // Asynchronous auto-scroll using requestAnimationFrame
  useEffect(() => {
    if (autoScroll && terminalRef.current) {
      const rafId = requestAnimationFrame(() => {
        if (terminalRef.current) {
          terminalRef.current.scrollTop = terminalRef.current.scrollHeight;
          lastScrollTopRef.current = terminalRef.current.scrollTop;
        }
      });
      return () => cancelAnimationFrame(rafId);
    }
  }, [autoScroll, lastLogId, logs.length]);

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (e.deltaY < 0) {
      // User scrolled up with wheel/trackpad
      setAutoScroll(false);
    }
  };

  const handleScroll = () => {
    if (!terminalRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = terminalRef.current;
    const isAtBottom = scrollHeight - scrollTop - clientHeight < 100;

    if (isAtBottom) {
      setAutoScroll(true);
    } else if (scrollTop < lastScrollTopRef.current - 10) {
      // User scrolled upwards
      setAutoScroll(false);
    }

    lastScrollTopRef.current = scrollTop;
  };

  const scrollToBottom = () => {
    if (terminalRef.current) {
      terminalRef.current.scrollTop = terminalRef.current.scrollHeight;
      lastScrollTopRef.current = terminalRef.current.scrollTop;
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
    <div className="flex flex-col overflow-hidden rounded-[14px] border border-[#262626] bg-[#0A0A0A] font-sans">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#222222] bg-[#181818] px-4 py-3">
        <div className="flex items-center gap-2">
          <Terminal className="h-4 w-4 text-white" />
          <span className="font-sans text-xs font-semibold text-white">
            {jobTitle ? `Logs — ${jobTitle}` : "Logs"}
          </span>
          <span className="tnum rounded-[4px] bg-[#000000] border border-[#222222] px-2 py-0.5 font-sans text-[11px] text-[#A8A8A8]">
            {logs.length} lines {filteredLogs.length !== logs.length && `(${filteredLogs.length} filtered)`}
          </span>
          {isStreamPaused && (
            <span className="rounded-[4px] bg-[#222222] px-2 py-0.5 font-sans text-[10px] font-semibold text-[#A8A8A8]">
              Paused
            </span>
          )}
        </div>

        {/* Controls */}
        <div className="flex items-center gap-2">
          {/* Pause / Resume */}
          <button
            type="button"
            onClick={onTogglePause}
            className={`sr-focusable flex h-8 items-center gap-1 rounded-[8px] border px-2.5 font-sans text-xs font-medium transition-colors duration-150 ease-out ${
              isStreamPaused
                ? "border-[#333333] bg-[#222222] text-white hover:bg-[#2A2A2A]"
                : "border-[#333333] bg-[#000000] text-[#A8A8A8] hover:text-white"
            }`}
            title={isStreamPaused ? "Resume" : "Pause"}
          >
            {isStreamPaused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
            <span>{isStreamPaused ? "Resume" : "Pause"}</span>
          </button>

          {/* Copy */}
          <button
            type="button"
            onClick={copyLogs}
            className="sr-focusable flex h-8 items-center gap-1 rounded-[8px] border border-[#333333] bg-[#000000] px-2.5 font-sans text-xs font-medium text-[#A8A8A8] transition-colors duration-150 ease-out hover:text-white"
          >
            {hasCopied ? <Check className="h-3 w-3 text-[#33D17A]" /> : <Copy className="h-3 w-3" />}
            <span>{hasCopied ? "Copied" : "Copy"}</span>
          </button>

          {/* Download */}
          <button
            type="button"
            onClick={downloadLogs}
            className="sr-focusable flex h-8 items-center gap-1 rounded-[8px] border border-[#333333] bg-[#000000] px-2.5 font-sans text-xs font-medium text-[#A8A8A8] transition-colors duration-150 ease-out hover:text-white"
          >
            <Download className="h-3 w-3" />
            <span className="hidden sm:inline">Export</span>
          </button>

          {/* Clear */}
          <button
            type="button"
            onClick={onClearLogs}
            className="sr-focusable rounded-[8px] border border-[#333333] bg-[#000000] p-2 text-[#A8A8A8] transition-colors duration-150 ease-out hover:text-[#FF5C5C]"
            aria-label="Clear logs"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#222222] bg-[#181818] px-4 py-2">
        {/* Search */}
        <div className="relative min-w-[200px] max-w-sm flex-1">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#888888]" />
          <input
            type="text"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Search logs"
            className="sr-focusable h-8 w-full rounded-[8px] border border-[#333333] bg-[#000000] py-1 pl-8 pr-3 font-sans text-xs text-white placeholder:text-[#666666]"
          />
        </div>

        {/* Category Pills */}
        <div className="flex items-center gap-1.5 overflow-x-auto">
          <Filter className="h-3.5 w-3.5 text-[#888888]" />
          {(["ALL", "VIDEO", "AUDIO", "VMAF", "QC", "ERRORS"] as CategoryFilter[]).map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCategory(cat)}
              className={`sr-focusable h-7 rounded-[6px] border px-2 font-sans text-[10px] font-medium transition-colors duration-150 ease-out ${
                selectedCategory === cat
                  ? "border-white bg-white font-semibold text-black"
                  : "border-[#333333] bg-[#000000] text-[#A8A8A8] hover:text-white"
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
          onWheel={handleWheel}
          className="terminal h-[380px] select-text space-y-0.5 overflow-y-auto p-3 text-xs"
        >
          {visibleLogs.length === 0 ? (
            <div className="flex h-full items-center justify-center font-sans text-[#888888]">
              <span>{logs.length === 0 ? "Waiting for logs…" : "No matches. Clear search."}</span>
            </div>
          ) : (
            visibleLogs.map((entry) => {
              const lvl = (entry.level || "INFO").toUpperCase();
              let lvlColor = "text-cinema-muted";
              let msgColor = "text-[#D4D4D4]";

              if (lvl === "ERROR") {
                lvlColor = "text-status-failed font-bold";
                msgColor = "text-status-failed font-medium bg-status-failed/10 px-1 rounded-[4px]";
              } else if (lvl === "WARN") {
                lvlColor = "text-[#F59E0B] font-semibold";
                msgColor = "text-[#F59E0B]";
              } else if (lvl === "SUCCESS") {
                lvlColor = "text-status-completed font-semibold";
                msgColor = "text-status-completed";
              }

              const stageColor =
                entry.stage.includes("VIDEO")
                  ? "text-white border-[#333333] bg-[#222222]"
                  : entry.stage.includes("AUDIO")
                  ? "text-[#F59E0B] border-[#F59E0B]/30 bg-[#F59E0B]/10"
                  : entry.stage.includes("QC")
                  ? "text-[#33D17A] border-[#33D17A]/30 bg-[#33D17A]/10"
                  : "text-[#A8A8A8] border-[#222222] bg-[#181818]";

              return (
                <div
                  key={entry.id ? `log-${entry.id}` : `log-${entry.timestamp}-${entry.message.slice(0, 20)}`}
                  className="flex items-start gap-2 rounded-[4px] px-1.5 py-0.5 leading-relaxed"
                >
                  <span className="shrink-0 select-none font-sans text-[11px] text-[#666666]">
                    {entry.timestamp || "00:00:00"}
                  </span>
                  <span className={`shrink-0 select-none rounded-[4px] border px-1 py-0.5 font-sans text-[10px] font-semibold ${stageColor}`}>
                    [{entry.stage}]
                  </span>
                  <span className={`shrink-0 select-none font-sans text-[11px] ${lvlColor}`}>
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
            className="sr-focusable absolute bottom-3 right-4 flex items-center gap-1.5 rounded-[8px] border border-[#333333] bg-[#222222] px-3 py-1 font-sans text-xs font-medium text-white transition-colors duration-150 ease-out hover:bg-[#2A2A2A]"
          >
            <ArrowDown className="h-3.5 w-3.5 text-white" />
            <span>Jump to latest</span>
          </button>
        )}
      </div>
    </div>
  );
});
