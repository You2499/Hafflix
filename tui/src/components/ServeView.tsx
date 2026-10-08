import React from 'react';
import { Box, Text } from 'ink';
import { Radio } from './Icons.js';
import type { FunnelLogEntry, ServeInfo } from '../data/types.js';

interface ServeViewProps {
  columns: number;
  serve: ServeInfo;
  funnelLogs: FunnelLogEntry[];
  copiedFeedback: boolean;
  maxLines?: number;
}

export const ServeView: React.FC<ServeViewProps> = ({
  columns,
  serve,
  funnelLogs,
  copiedFeedback,
  maxLines = 10,
}) => {
  const serving = serve.funnelStatus === 'SERVING';
  const visible = (funnelLogs || []).slice(-Math.max(3, maxLines));

  return (
    <Box flexDirection="column" width={columns}>
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor={serving ? 'cyanBright' : '#333333'}
        paddingX={1}
        width={columns}
      >
        <Box gap={1} alignItems="center" flexDirection="row">
          <Radio color={serving ? 'cyanBright' : undefined} />
          <Text color={serving ? 'cyanBright' : 'white'} bold>
            PUBLIC SERVING · TAILSCALE FUNNEL
          </Text>
          <Text color={serving ? 'greenBright' : 'yellow'}>
            {serving ? '● SERVING' : serve.funnelStatus === 'DOWN' ? '○ DOWN' : '… CHECKING'}
          </Text>
        </Box>

        <Box marginTop={0}>
          <Text>
            <Text color="#737373">Link: </Text>
            <Text color="white" bold underline>
              {serve.funnelUrl || 'Funnel not serving — start.sh attaches it on boot'}
            </Text>
          </Text>
        </Box>

        <Box marginTop={0}>
          <Text>
            <Text color="#737373">Node: </Text>
            <Text color="white">{serve.nodeName || '—'}</Text>
            <Text color="#737373"> · Tailnet: </Text>
            <Text color="white">{serve.tailnet || '—'}</Text>
            <Text color="#737373"> · Tailscale: </Text>
            <Text color={serve.nodeOnline ? 'greenBright' : 'yellow'}>
              {serve.nodeOnline ? 'online' : 'offline'}
            </Text>
          </Text>
        </Box>

        <Box marginTop={0}>
          <Text>
            <Text color="#737373">Player: </Text><Text color="#38BDF8">{serve.localDevUrl}  </Text>
            <Text color="#737373">Admin: </Text><Text color="#F59E0B">{serve.adminUrl}  </Text>
            {copiedFeedback ? (
              <Text color="greenBright" bold>✔ Link copied!</Text>
            ) : (
              <Text color="#A3A3A3">Press <Text color="white" bold>[c]</Text> to copy link · <Text color="white" bold>[t]</Text> to restart funnel</Text>
            )}
          </Text>
        </Box>
      </Box>

      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor="#333333"
        paddingX={1}
        width={columns}
        marginTop={0}
      >
        <Text color="white" bold>RECENT FUNNEL EVENTS (daemon is quiet when healthy)</Text>
        <Box flexDirection="column" marginTop={0}>
          {visible.length === 0 ? (
            <Text color="#555555">No funnel output yet (funnel.log).</Text>
          ) : (
            visible.map((entry, idx) => (
              <Box key={`${entry.timestamp}-${idx}`} width={columns - 4} flexDirection="row" flexWrap="nowrap">
                <Text color="#555555">{entry.timestamp} </Text>
                <Text color="white">{entry.message}</Text>
              </Box>
            ))
          )}
        </Box>
      </Box>
    </Box>
  );
};
