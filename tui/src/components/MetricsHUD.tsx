import React from 'react';
import { Box, Text } from 'ink';
import { Gauge, Cpu, Zap, Clock } from './Icons.js';
import type { ProcessingJob, TelemetryMetrics } from '../data/types.js';
import { formatBitrate, formatDuration, formatJobElapsed } from '../data/metrics.js';

interface MetricsHUDProps {
  columns: number;
  job: ProcessingJob | null;
  metrics: TelemetryMetrics;
}

export const MetricsHUD: React.FC<MetricsHUDProps> = ({ columns, job, metrics }) => {
  if (!job) {
    return (
      <Box borderStyle="round" borderColor="#333333" paddingX={1} width={columns}>
        <Text color="#737373">
          No active transcode job in progress. Ingest media in /admin to start processing.
        </Text>
      </Box>
    );
  }

  const isCompact = columns < 100;
  const isRunning = job.status === 'RUNNING';
  const isCompleted = job.status === 'COMPLETED';

  const speedStr = isRunning ? (metrics.speed || '1.00x') : '--';
  const fpsStr = isRunning && metrics.fps ? `${metrics.fps.toFixed(0)} fps` : '--';
  const codecStr = metrics.codec || 'H264';
  const resStr = metrics.width && metrics.height ? `${metrics.width}x${metrics.height}` : '1080p';
  const bitrateStr = isRunning ? formatBitrate(metrics.bitrate_kbps) : '--';
  const rungStr = metrics.rendition_index && metrics.rendition_total
    ? `[${metrics.rendition_index}/${metrics.rendition_total}]`
    : metrics.rung_index
    ? `[${metrics.rung_index}/4]`
    : '[1/4]';
  const elapsedStr = formatJobElapsed(job);
  const etaStr = isRunning ? formatDuration(metrics.eta_seconds ?? job.eta_seconds) : isCompleted ? 'Done' : '--';

  const colWidth = Math.max(14, Math.floor((columns - 6) / 4));

  return (
    <Box
      flexDirection="row"
      borderStyle="round"
      borderColor="#333333"
      paddingX={1}
      width={columns}
      justifyContent="space-between"
      flexWrap="nowrap"
    >
      {/* Col 1: Speed & Throughput */}
      <Box width={colWidth} flexDirection="row" gap={1} alignItems="center" flexWrap="nowrap">
        <Gauge />
        <Text color="cyanBright" bold>{speedStr}</Text>
        {!isCompact && <Text color="#737373">({fpsStr})</Text>}
      </Box>

      {/* Col 2: Engine & Resolution */}
      <Box width={colWidth} flexDirection="row" gap={1} alignItems="center" flexWrap="nowrap">
        <Cpu />
        <Text color="greenBright" bold>{resStr}</Text>
        <Text color="white">{codecStr}</Text>
      </Box>

      {/* Col 3: Bitrate & Ladder */}
      <Box width={colWidth} flexDirection="row" gap={1} alignItems="center" flexWrap="nowrap">
        <Zap />
        <Text color="yellowBright" bold>{bitrateStr}</Text>
        <Text color="#737373">{rungStr}</Text>
      </Box>

      {/* Col 4: Elapsed & ETA */}
      <Box width={colWidth} flexDirection="row" gap={1} alignItems="center" flexWrap="nowrap">
        <Clock />
        {!isCompact && <Text color="white">{elapsedStr} · </Text>}
        {isCompleted ? (
          <Text color="greenBright" bold>Done</Text>
        ) : isRunning ? (
          <Text color="magentaBright" bold>ETA {etaStr}</Text>
        ) : (
          <Text color="#737373">--</Text>
        )}
      </Box>
    </Box>
  );
};
