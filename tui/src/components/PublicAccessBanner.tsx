import React from 'react';
import { Box, Text } from 'ink';
import { Radio } from './Icons.js';
import type { PublicAccessInfo } from '../data/types.js';

interface PublicAccessBannerProps {
  columns: number;
  publicInfo: PublicAccessInfo;
  copiedFeedback: boolean;
}

export const PublicAccessBanner: React.FC<PublicAccessBannerProps> = ({
  columns,
  publicInfo,
  copiedFeedback,
}) => {
  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={publicInfo.cloudflareStatus === 'CONNECTED' ? 'cyanBright' : '#333333'}
      paddingX={1}
      width={columns}
    >
      {/* Line 1: Header */}
      <Box justifyContent="space-between" flexDirection="row" width="100%">
        <Box gap={1} alignItems="center" flexDirection="row">
          <Radio color="cyanBright" />
          <Text color="cyanBright" bold>
            PUBLIC ACCESS & EDGE TUNNELS
          </Text>
          <Text color="#737373">
            · Global distribution via Cloudflare Edge
          </Text>
        </Box>

        {copiedFeedback ? (
          <Text color="greenBright" bold>
            ✔ Copied Cloudflare URL to clipboard!
          </Text>
        ) : (
          <Text color="#A3A3A3">
            Press <Text color="white" bold>[c]</Text> to copy link
          </Text>
        )}
      </Box>

      {/* Line 2: Cloudflare URL */}
      <Box marginTop={0}>
        <Text>
          <Text color="#737373">Tunnel URL: </Text>
          <Text color="white" bold underline>
            {publicInfo.cloudflareUrl || 'Provisioning tunnel link…'}
          </Text>
          {publicInfo.cloudflareUrl && (
            <Text color="cyanBright">
              {' '}({publicInfo.cloudflareLocation} · {publicInfo.cloudflareProtocol})
            </Text>
          )}
        </Text>
      </Box>

      {/* Line 3: Local & IPv6 Links */}
      <Box marginTop={0}>
        <Text>
          <Text color="#737373">Player: </Text><Text color="#38BDF8">{publicInfo.localDevUrl}  </Text>
          <Text color="#737373">Admin: </Text><Text color="#F59E0B">{publicInfo.adminUrl}  </Text>
          {publicInfo.ipv6Url && (
            <>
              <Text color="#737373">IPv6: </Text><Text color="#33D17A">{publicInfo.ipv6Url}</Text>
            </>
          )}
        </Text>
      </Box>
    </Box>
  );
};
