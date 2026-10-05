import React from 'react';
import { Box, Text } from 'ink';
import { Activity, Radio, Server, Database, Clapperboard } from './Icons.js';
import type { ProcessingJob, SystemHealth, PublicAccessInfo } from '../data/types.js';
import { STAGE_METADATA } from '../data/constants.js';
import { formatDuration } from '../data/metrics.js';

interface TopBarProps {
  columns: number;
  activeJob: ProcessingJob | null;
  health: SystemHealth;
  publicInfo: PublicAccessInfo;
  activeTab: number;
}

export const TopBar: React.FC<TopBarProps> = ({
  columns,
  activeJob,
  health,
  publicInfo,
  activeTab,
}) => {
  const isCompact = columns < 110;
  const isUltraCompact = columns < 85;

  const stageTitle = activeJob
    ? STAGE_METADATA[activeJob.current_stage]?.title || activeJob.current_stage
    : 'IDLE';

  const tabLabels = isUltraCompact
    ? [
        { id: 1, label: 'Overview' },
        { id: 2, label: 'Pipe' },
        { id: 3, label: 'Rungs' },
        { id: 4, label: 'Logs' },
        { id: 5, label: 'Net' },
      ]
    : [
        { id: 1, label: 'Overview' },
        { id: 2, label: 'Pipeline (21)' },
        { id: 3, label: 'Renditions' },
        { id: 4, label: 'Console' },
        { id: 5, label: 'Network' },
      ];

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor="#333333"
      paddingX={1}
      width={columns}
      flexWrap="nowrap"
    >
      {/* Row 1: Favicon Monogram + Brand + System Health Badges (1 line) */}
      <Box flexDirection="row" justifyContent="space-between" width="100%" flexWrap="nowrap">
        <Box alignItems="center" flexDirection="row" gap={1} flexWrap="nowrap">
          {/* Hafflix Favicon Monogram (hafflixfavicon.png) */}
          <Text color="#F9040C" bold>
            █▌▐█
          </Text>
          <Text color="redBright" bold>
            HAFFLIX
          </Text>
          <Text color="white" bold>
            CINEMA
          </Text>
          {!isCompact && (
            <Text color="#737373">
              v3.0 · STUDIO OPS
            </Text>
          )}
        </Box>

        <Box gap={isUltraCompact ? 1 : 2} alignItems="center" flexDirection="row" flexWrap="nowrap">
          <Box gap={1} alignItems="center" flexDirection="row" flexWrap="nowrap">
            <Server />
            <Text color={health.backendOk ? 'greenBright' : 'redBright'} bold>
              API:{health.backendOk ? `${health.backendLatencyMs ?? 0}ms` : 'ERR'}
            </Text>
          </Box>

          <Box gap={1} alignItems="center" flexDirection="row" flexWrap="nowrap">
            <Activity />
            <Text color={health.workerActive ? 'greenBright' : 'yellow'} bold>
              WORKER:{health.workerActive ? 'LIVE' : 'IDLE'}
            </Text>
          </Box>

          {!isCompact && (
            <Box gap={1} alignItems="center" flexDirection="row" flexWrap="nowrap">
              <Radio />
              <Text color={publicInfo.cloudflareStatus === 'CONNECTED' ? 'cyanBright' : 'yellow'} bold>
                TUNNEL:{publicInfo.cloudflareStatus}
              </Text>
            </Box>
          )}

          {!isUltraCompact && (
            <Box gap={1} alignItems="center" flexDirection="row" flexWrap="nowrap">
              <Database />
              <Text color="#A3A3A3">
                DB:{health.totalTitles} titles
              </Text>
            </Box>
          )}
        </Box>
      </Box>

      {/* Row 2: Active Job Live Ticker (1 clean line) */}
      <Box flexDirection="row" justifyContent="space-between" width="100%" flexWrap="nowrap">
        {activeJob ? (
          <>
            <Box gap={1} alignItems="center" flexDirection="row" flexWrap="nowrap">
              <Text color="redBright" bold>
                ● LIVE
              </Text>
              <Clapperboard />
              <Text color="white" bold>
                {activeJob.title || 'Untitled Master'}
              </Text>
              <Text color="#737373">·</Text>
              <Text color="cyanBright" bold>
                {stageTitle}
              </Text>
              <Text color="white" bold>
                {Math.round(activeJob.progress_percent)}%
              </Text>
              {activeJob.eta_seconds && activeJob.status === 'RUNNING' && !isUltraCompact ? (
                <Text color="#A3A3A3">
                  (ETA: {formatDuration(activeJob.eta_seconds)})
                </Text>
              ) : null}
            </Box>

            {!isUltraCompact && (
              <Box gap={1} alignItems="center" flexDirection="row" flexWrap="nowrap">
                <Text color="#737373">[</Text>
                <Text color="redBright" bold>
                  {'█'.repeat(Math.min(10, Math.max(0, Math.round((activeJob.progress_percent / 100) * 10))))}
                </Text>
                <Text color="#333333">
                  {'░'.repeat(Math.max(0, 10 - Math.min(10, Math.max(0, Math.round((activeJob.progress_percent / 100) * 10)))))}
                </Text>
                <Text color="#737373">]</Text>
              </Box>
            )}
          </>
        ) : (
          <Text color="#737373">● IDLE · Pipeline standing by for ingest</Text>
        )}
      </Box>

      {/* Row 3: Navigation Views (1 line) */}
      <Box flexDirection="row" width="100%" flexWrap="nowrap">
        <Text color="#737373" bold>VIEWS: </Text>
        {tabLabels.map((t) => {
          const isActive = activeTab === t.id;
          return (
            <Text
              key={t.id}
              color={isActive ? 'black' : '#A3A3A3'}
              backgroundColor={isActive ? 'white' : undefined}
              bold={isActive}
            >
              {` [${t.id}] ${t.label} `}
            </Text>
          );
        })}
      </Box>
    </Box>
  );
};
