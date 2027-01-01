import React from 'react';
import { Box, Text } from 'ink';
import { Clapperboard, CheckCircle2, AlertTriangle, Play, Hourglass } from './Icons.js';
import type { ProcessingJob } from '../data/types.js';
import { formatDuration, formatJobElapsed } from '../data/metrics.js';

interface JobsTableProps {
  columns: number;
  jobs: ProcessingJob[];
  selectedIndex: number;
  maxRows?: number;
}

export const JobsTable: React.FC<JobsTableProps> = ({
  columns,
  jobs,
  selectedIndex,
  maxRows = 3,
}) => {
  if (jobs.length === 0) {
    return (
      <Box borderStyle="round" borderColor="#333333" paddingX={1} width={columns}>
        <Text color="#737373">No jobs found in pipeline database.</Text>
      </Box>
    );
  }

  const isUltraCompact = columns < 85;
  const isCompact = columns < 110;

  const idWidth = 8;
  const statusWidth = 11;
  const stageWidth = isUltraCompact ? 0 : 10;
  const etaWidth = 8;
  const elapsedWidth = isUltraCompact ? 0 : 9;
  const barWidth = isUltraCompact ? 8 : isCompact ? 10 : 14;

  const staticCols = 3 + idWidth + statusWidth + stageWidth + (barWidth + 8) + etaWidth + elapsedWidth;
  const titleWidth = Math.max(12, columns - staticCols - 4);

  // Clamp visible jobs according to height budget
  const visibleLimit = Math.max(1, Math.min(jobs.length, maxRows));
  const startIndex = Math.max(0, Math.min(selectedIndex - Math.floor(visibleLimit / 2), jobs.length - visibleLimit));
  const visibleJobs = jobs.slice(startIndex, startIndex + visibleLimit);

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor="#333333"
      paddingX={1}
      width={columns}
      flexWrap="nowrap"
    >
      {/* 1. Header / Title Row (1 line) */}
      <Box justifyContent="space-between" width="100%" flexDirection="row" flexWrap="nowrap">
        <Box gap={1} alignItems="center" flexDirection="row" flexWrap="nowrap">
          <Clapperboard />
          <Text color="white" bold>
            PROCESSING QUEUE
          </Text>
          <Text color="#737373">
            ({jobs.length} jobs · {visibleLimit < jobs.length ? `showing ${startIndex + 1}-${startIndex + visibleLimit} · ` : ''}use j/k)
          </Text>
        </Box>
      </Box>

      {/* 2. Column Header Row (1 clean line) */}
      <Box width="100%" flexDirection="row" flexWrap="nowrap">
        <Box width={3}><Text color="#737373" bold> </Text></Box>
        <Box width={idWidth}><Text color="#737373" bold>ID</Text></Box>
        <Box width={titleWidth}><Text color="#737373" bold>TITLE</Text></Box>
        <Box width={statusWidth}><Text color="#737373" bold>STATUS</Text></Box>
        {!isUltraCompact && <Box width={stageWidth}><Text color="#737373" bold>STAGE</Text></Box>}
        <Box width={barWidth + 8}><Text color="#737373" bold>PROGRESS</Text></Box>
        <Box width={etaWidth}><Text color="#737373" bold>ETA</Text></Box>
        {!isUltraCompact && <Box width={elapsedWidth}><Text color="#737373" bold>ELAPSED</Text></Box>}
      </Box>

      {/* 3. Job Rows */}
      {visibleJobs.map((job, localIdx) => {
        const actualIdx = startIndex + localIdx;
        const isSelected = actualIdx === selectedIndex;
        const shortId = job.id.slice(0, 7);
        const titleRaw = job.title || 'Untitled Master';
        const displayTitle = titleRaw.length > titleWidth - 2
          ? `${titleRaw.slice(0, titleWidth - 3)}…`
          : titleRaw;

        const pct = Math.max(0, Math.min(100, job.progress_percent));
        const filled = Math.floor((pct / 100) * barWidth);
        const empty = Math.max(0, barWidth - filled);

        let statusIcon = <Hourglass />;
        let statusColor = 'gray';
        let statusBadge: string = job.status;
        if (job.status === 'RUNNING') {
          statusIcon = <Play />;
          statusColor = 'greenBright';
          statusBadge = 'RUNNING';
        } else if (job.status === 'COMPLETED') {
          statusIcon = <CheckCircle2 />;
          statusColor = 'green';
          statusBadge = 'DONE';
        } else if (job.status === 'FAILED') {
          statusIcon = <AlertTriangle />;
          statusColor = 'redBright';
          statusBadge = 'FAILED';
        } else if (job.status === 'QUEUED') {
          statusIcon = <Hourglass />;
          statusColor = 'yellow';
          statusBadge = 'QUEUED';
        }

        const eta = job.status === 'RUNNING' ? formatDuration(job.eta_seconds) : '--';
        const elapsed = formatJobElapsed(job);

        return (
          <Box
            key={job.id}
            backgroundColor={isSelected ? '#1E1E1E' : undefined}
            width="100%"
            flexDirection="row"
            flexWrap="nowrap"
          >
            <Box width={3}>
              <Text color={isSelected ? 'redBright' : '#333333'} bold={isSelected}>
                {isSelected ? '▶ ' : '  '}
              </Text>
            </Box>

            <Box width={idWidth}>
              <Text color="#737373">{shortId}</Text>
            </Box>

            <Box width={titleWidth}>
              <Text color={isSelected ? 'white' : '#D4D4D4'} bold={isSelected}>
                {displayTitle}
              </Text>
            </Box>

            <Box width={statusWidth} flexDirection="row" gap={1} alignItems="center" flexWrap="nowrap">
              {statusIcon}
              <Text color={statusColor as any} bold={isSelected}>
                {statusBadge.slice(0, statusWidth - 3)}
              </Text>
            </Box>

            {!isUltraCompact && (
              <Box width={stageWidth}>
                <Text color={job.status === 'RUNNING' ? 'cyanBright' : '#737373'}>
                  {job.current_stage || 'INIT'}
                </Text>
              </Box>
            )}

            <Box width={barWidth + 8} flexDirection="row" flexWrap="nowrap">
              <Text color="#737373">[</Text>
              <Text color={isSelected ? 'redBright' : 'red'}>
                {'█'.repeat(filled)}
              </Text>
              <Text color="#333333">
                {'░'.repeat(empty)}
              </Text>
              <Text color="#737373">] </Text>
              <Text color="white">
                {`${Math.floor(pct)}%`.padStart(4)}
              </Text>
            </Box>

            <Box width={etaWidth}>
              <Text color="#A3A3A3">{eta}</Text>
            </Box>

            {!isUltraCompact && (
              <Box width={elapsedWidth}>
                <Text color="#737373">{elapsed}</Text>
              </Box>
            )}
          </Box>
        );
      })}
    </Box>
  );
};
