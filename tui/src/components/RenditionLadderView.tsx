import React from 'react';
import { Box, Text } from 'ink';
import { Layers, CheckCircle2, Zap } from './Icons.js';
import type { VideoRendition, ProcessingJob } from '../data/types.js';
import { formatBitrate } from '../data/metrics.js';

interface RenditionLadderViewProps {
  columns: number;
  job: ProcessingJob | null;
  renditions: VideoRendition[];
}

export const RenditionLadderView: React.FC<RenditionLadderViewProps> = ({
  columns,
  job,
  renditions,
}) => {
  if (!job) {
    return (
      <Box borderStyle="round" borderColor="#333333" paddingX={2} paddingY={1} width={columns}>
        <Text color="#737373">No active job selected to display rendition ladder.</Text>
      </Box>
    );
  }

  if (renditions.length === 0) {
    return (
      <Box borderStyle="round" borderColor="#333333" paddingX={2} paddingY={1} width={columns}>
        <Text color="#737373">
          No video renditions registered in database for this asset version.
        </Text>
      </Box>
    );
  }

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="#333333" paddingX={1} width={columns}>
      <Box justifyContent="space-between" width="100%" marginBottom={1}>
        <Box gap={1} alignItems="center">
          <Layers color="cyanBright" />
          <Text color="white" bold>
            ADAPTIVE BITRATE RENDITION LADDER
          </Text>
          <Text color="#737373">
            · {job.title} ({renditions.length} rungs configured)
          </Text>
        </Box>
      </Box>

      {/* Table Header */}
      <Box borderStyle="single" borderColor="#222222" width="100%">
        <Box width={8}><Text color="#737373" bold>CODEC</Text></Box>
        <Box width={14}><Text color="#737373" bold>RESOLUTION</Text></Box>
        <Box width={14}><Text color="#737373" bold>BITRATE</Text></Box>
        <Box width={14}><Text color="#737373" bold>PEAK BITRATE</Text></Box>
        <Box width={12}><Text color="#737373" bold>HDR/PROFILE</Text></Box>
        <Box width={14}><Text color="#737373" bold>PIXEL FORMAT</Text></Box>
        <Box width={12}><Text color="#737373" bold>STATUS</Text></Box>
      </Box>

      {/* Rows */}
      {renditions.map((r, i) => {
        const isReady = r.ready === 1;
        const res = `${r.width}x${r.height}`;
        const bitrateKbps = Math.round(r.bitrate_bps / 1000);
        const peakKbps = r.peak_bitrate_bps ? Math.round(r.peak_bitrate_bps / 1000) : null;
        const hdr = r.hdr_format || r.dolby_vision_profile || 'SDR';

        return (
          <Box key={r.id || i} width="100%">
            <Box width={8}>
              <Text color="cyanBright" bold>
                {r.codec.toUpperCase()}
              </Text>
            </Box>
            <Box width={14}>
              <Text color="white" bold>
                {res}
              </Text>
            </Box>
            <Box width={14}>
              <Text color="yellowBright">
                {formatBitrate(bitrateKbps)}
              </Text>
            </Box>
            <Box width={14}>
              <Text color="#A3A3A3">
                {peakKbps ? formatBitrate(peakKbps) : '--'}
              </Text>
            </Box>
            <Box width={12}>
              <Text color={hdr !== 'SDR' ? 'magentaBright' : '#737373'}>
                {hdr}
              </Text>
            </Box>
            <Box width={14}>
              <Text color="#737373">
                {r.pixel_format || 'yuv420p'}
              </Text>
            </Box>
            <Box width={12}>
              <Text color={isReady ? 'greenBright' : 'yellow'} bold>
                {isReady ? '✔ READY' : '⚙ ENCODING'}
              </Text>
            </Box>
          </Box>
        );
      })}
    </Box>
  );
};
