import React from 'react';
import { Box, Text } from 'ink';
import { Radio } from './Icons.js';
import type { ServeInfo, TunnelLogEntry } from '../data/types.js';

interface ServeViewProps {
  columns: number;
  serve: ServeInfo;
  funnelLogs: TunnelLogEntry[];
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
  const serving = serve.tunnelStatus === 'SERVING' || serve.funnelStatus === 'SERVING';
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
            PUBLIC SERVING · CLOUDFLARE ANYCAST EDGE & CONVEX GATEWAY
          </Text>
          <Text color={serving ? 'greenBright' : 'yellow'}>
            {serving ? '● SERVING' : serve.tunnelStatus === 'DOWN' ? '○ DOWN' : '… CHECKING'}
          </Text>
        </Box>

        <Box marginTop={0}>
          <Text>
            <Text color="#737373">Permanent Gateway: </Text>
            <Text color="cyanBright" bold underline>
              {serve.gatewayUrl}
            </Text>
            <Text color="#555555"> (auto-redirects to live edge)</Text>
          </Text>
        </Box>

        <Box marginTop={0}>
          <Text>
            <Text color="#737373">Direct Edge: </Text>
            <Text color="white" bold>
              {serve.tunnelUrl || 'Pending tunnel startup — start.sh attaches it on boot'}
            </Text>
          </Text>
        </Box>

        <Box marginTop={0}>
          <Text>
            <Text color="#737373">Routing: </Text>
            <Text color="#33D17A">{serve.edgeProvider || 'Cloudflare Anycast (<15ms)'}</Text>
            <Text color="#737373"> · Status: </Text>
            <Text color={serve.nodeOnline ? 'greenBright' : 'yellow'}>
              {serve.nodeOnline ? 'online (http2 active)' : 'offline'}
            </Text>
          </Text>
        </Box>

        <Box marginTop={0}>
          <Text>
            <Text color="#737373">Player: </Text><Text color="#38BDF8">{serve.localDevUrl}  </Text>
            <Text color="#737373">Admin: </Text><Text color="#F59E0B">{serve.adminUrl}  </Text>
            {copiedFeedback ? (
              <Text color="greenBright" bold>✔ Gateway link copied!</Text>
            ) : (
              <Text color="#A3A3A3">Press <Text color="white" bold>[c]</Text> to copy gateway · <Text color="white" bold>[t]</Text> to restart tunnel</Text>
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
        <Text color="white" bold>RECENT CLOUDFLARE EDGE EVENTS (cloudflare.log)</Text>
        <Box flexDirection="column" marginTop={0}>
          {visible.length === 0 ? (
            <Text color="#555555">No tunnel output yet (cloudflare.log).</Text>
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

