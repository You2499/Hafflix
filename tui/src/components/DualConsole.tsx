import React from 'react';
import { Box, Text } from 'ink';
import { Terminal, Radio } from './Icons.js';
import type { JobLog, NetworkLogEntry } from '../data/types.js';

interface DualConsoleProps {
  columns: number;
  rows: number;
  workerLogs: JobLog[];
  networkLogs: NetworkLogEntry[];
  isPaused: boolean;
  activePane: 'worker' | 'network';
  maxLines?: number;
  // Full-width single pane (tab 3 = worker only, tab 4 = network only).
  // Without it, wide terminals split worker|network side by side.
  only?: 'worker' | 'network';
}

export const DualConsole: React.FC<DualConsoleProps> = ({
  columns,
  rows,
  workerLogs,
  networkLogs,
  isPaused,
  activePane,
  maxLines = 8,
  only,
}) => {
  const isSplit = !only && columns >= 110;
  const paneWidth = only ? columns : isSplit ? Math.floor((columns - 4) / 2) : columns - 2;

  // Use the explicit maxLines budget, clamped safely
  const visibleLineCount = Math.max(3, maxLines);

  const visibleWorker = (workerLogs || []).slice(-visibleLineCount);
  const visibleNetwork = (networkLogs || []).slice(-visibleLineCount);

  const formatWorkerLine = (log: JobLog, width: number, fallbackIdx: number) => {
    const time = (log?.created_at || '').split(' ')[1]?.slice(0, 8) || '--:--:--';
    let levelColor = '#888888';
    if (log?.level === 'ERROR') levelColor = 'redBright';
    else if (log?.level === 'WARN') levelColor = 'yellowBright';
    else if (log?.level === 'SUCCESS') levelColor = 'greenBright';
    else if (log?.level === 'INFO') levelColor = 'white';

    const stageTag = `[${log?.stage || 'PIPE'}]`;
    // Stage names run long ([QUALITY_SEARCH] is 16 chars) — padEnd never
    // truncates, so the old 9-wide assumption overflowed every worker row
    // into 2-3 wrapped lines and blew the height budget (TopBar scrolled
    // clean off). Fixed 13-wide field: truncate the name, never the row.
    const stageField = stageTag.length > 13
      ? `${stageTag.slice(0, 12)}…`
      : stageTag.padEnd(13);
    const prefixLen = 9 + 13;
    const avail = Math.max(10, width - prefixLen - 3);
    const rawMsg = log?.message || '';
    const msg = rawMsg.length > avail ? `${rawMsg.slice(0, avail - 1)}…` : rawMsg;
    // Stable key: shifting slice windows + random fallbacks remount every
    // row on each tick (full-pane flicker). Content-anchored instead.
    const rowKey = log?.id ?? `noidx-${fallbackIdx}-${time}-${stageTag.trim()}`;

    return (
      <Box key={rowKey} width={width} flexDirection="row" flexWrap="nowrap">
        <Text color="#555555">{time} </Text>
        <Text color="cyan">{stageField} </Text>
        <Text color={levelColor as any}>{msg}</Text>
      </Box>
    );
  };

  const formatNetworkLine = (entry: NetworkLogEntry, idx: number, width: number) => {
    let sourceColor = '#888888';
    const source = entry?.source || 'HTTP';
    if (source === 'FUNNEL' || source === 'TUNNEL') sourceColor = 'cyanBright';
    else if (source === 'HLS VIDEO') sourceColor = 'greenBright';
    else if (source === 'HLS AUDIO') sourceColor = 'magentaBright';
    else if (source === 'HLS MANIFEST') sourceColor = 'yellowBright';
    else if (source === 'API') sourceColor = 'blueBright';

    const tag = `[${source}]`.padEnd(14);
    const time = (entry?.timestamp || '').includes('T')
      ? entry.timestamp.split('T')[1]?.slice(0, 8) || '--:--:--'
      : (entry?.timestamp || '').slice(0, 8) || '--:--:--';
    const prefixLen = 9 + 15;
    const avail = Math.max(10, width - prefixLen - 3);
    const rawMsg =
      entry?.message ||
      (entry?.method && entry?.path
        ? `${entry.status || 200} ${entry.method} ${entry.path} (${entry.ip || ''})`
        : entry?.raw || '');
    const msg = rawMsg.length > avail ? `${rawMsg.slice(0, avail - 1)}…` : rawMsg;
    // Content-anchored key: the visible window is slice(-N), so positional
    // indices shift on every append and repaint the whole pane. Key on the
    // entry payload instead so React appends one row per tick.
    const rowKey = `${time}|${source}|${entry?.method || ''}|${entry?.path || entry?.message || entry?.raw || ''}|${entry?.status || ''}|${idx}`;

    return (
      <Box key={rowKey} width={width} flexDirection="row" flexWrap="nowrap">
        <Text color="#555555">{time} </Text>
        <Text color={sourceColor as any}>{tag} </Text>
        <Text color="white">{msg}</Text>
      </Box>
    );
  };

  return (
    <Box
      flexDirection="row"
      width={columns}
      justifyContent="space-between"
      flexWrap="nowrap"
    >
      {/* Pane 1: Worker Telemetry */}
      {(!only || only === 'worker') && (isSplit || only || activePane === 'worker') && (
        <Box
          flexDirection="column"
          borderStyle="round"
          borderColor={activePane === 'worker' ? 'redBright' : '#333333'}
          paddingX={1}
          width={isSplit ? paneWidth : columns}
        >
          {/* Header (1 line) */}
          <Box justifyContent="space-between" width="100%" flexDirection="row">
            <Box gap={1} alignItems="center" flexDirection="row">
              <Terminal />
              <Text color="white" bold>
                WORKER TELEMETRY (node-01)
              </Text>
            </Box>
            <Text color={isPaused ? 'yellowBright' : '#737373'}>
              {isPaused ? '⏸ PAUSED' : '● LIVE'}
            </Text>
          </Box>

          {/* Log Lines */}
          <Box flexDirection="column" marginTop={0}>
            {visibleWorker.length === 0 ? (
              <Text color="#555555">No logs captured yet from active pipeline stage.</Text>
            ) : (
              visibleWorker.map((l, i) => formatWorkerLine(l, paneWidth - 2, i))
            )}
          </Box>
        </Box>
      )}

      {/* Pane 2: Network & Access Stream */}
      {(!only || only === 'network') && (isSplit || only || activePane === 'network') && (
        <Box
          flexDirection="column"
          borderStyle="round"
          borderColor={activePane === 'network' ? 'cyanBright' : '#333333'}
          paddingX={1}
          width={isSplit ? paneWidth : columns}
        >
          {/* Header (1 line) */}
          <Box justifyContent="space-between" width="100%" flexDirection="row">
            <Box gap={1} alignItems="center" flexDirection="row">
              <Radio />
              <Text color="white" bold>
                NETWORK & ACCESS LOGS
              </Text>
            </Box>
            <Text color={isPaused ? 'yellowBright' : 'cyanBright'}>
              {isPaused ? '⏸ PAUSED' : '● LIVE'}
            </Text>
          </Box>

          {/* Log Lines */}
          <Box flexDirection="column" marginTop={0}>
            {visibleNetwork.length === 0 ? (
              <Text color="#555555">Listening for HLS & access traffic…</Text>
            ) : (
              visibleNetwork.map((e, idx) => formatNetworkLine(e, idx, paneWidth - 2))
            )}
          </Box>
        </Box>
      )}
    </Box>
  );
};
