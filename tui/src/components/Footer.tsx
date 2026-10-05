import React from 'react';
import { Box, Text } from 'ink';

interface FooterProps {
  columns: number;
  statusMessage?: string | null;
}

export const Footer: React.FC<FooterProps> = ({ columns, statusMessage }) => {
  const isCompact = columns < 115;
  const isUltraCompact = columns < 85;

  return (
    <Box
      flexDirection="row"
      justifyContent="space-between"
      borderStyle="single"
      borderColor="#222222"
      paddingX={1}
      width={columns}
      flexWrap="nowrap"
    >
      {/* Left: Interactive Shortcuts */}
      <Box flexDirection="row" flexWrap="nowrap">
        {isUltraCompact ? (
          <Text>
            <Text color="yellowBright" bold>[1-5]</Text><Text color="#A3A3A3"> View </Text>
            <Text color="yellowBright" bold>[j/k]</Text><Text color="#A3A3A3"> Job </Text>
            <Text color="yellowBright" bold>[q]</Text><Text color="#A3A3A3"> Detach </Text>
            <Text color="yellowBright" bold>[?]</Text><Text color="#A3A3A3"> Help</Text>
          </Text>
        ) : isCompact ? (
          <Text>
            <Text color="yellowBright" bold>[1-5]</Text><Text color="#A3A3A3"> Views </Text>
            <Text color="yellowBright" bold>[j/k]</Text><Text color="#A3A3A3"> Select </Text>
            <Text color="yellowBright" bold>[p]</Text><Text color="#A3A3A3"> Pause </Text>
            <Text color="yellowBright" bold>[c]</Text><Text color="#A3A3A3"> Copy </Text>
            <Text color="yellowBright" bold>[o]</Text><Text color="#A3A3A3"> Admin </Text>
            <Text color="yellowBright" bold>[q]</Text><Text color="#A3A3A3"> Detach </Text>
            <Text color="yellowBright" bold>[?]</Text><Text color="#A3A3A3"> Help</Text>
          </Text>
        ) : (
          <Text>
            <Text color="yellowBright" bold>[1-5]</Text><Text color="#A3A3A3"> Views  </Text>
            <Text color="yellowBright" bold>[j/k]</Text><Text color="#A3A3A3"> Select  </Text>
            <Text color="yellowBright" bold>[p]</Text><Text color="#A3A3A3"> Pause  </Text>
            <Text color="yellowBright" bold>[c]</Text><Text color="#A3A3A3"> Copy URL  </Text>
            <Text color="yellowBright" bold>[o]</Text><Text color="#A3A3A3"> Admin  </Text>
            <Text color="yellowBright" bold>[s]</Text><Text color="#A3A3A3"> Stop All  </Text>
            <Text color="yellowBright" bold>[q]</Text><Text color="#A3A3A3"> Detach  </Text>
            <Text color="yellowBright" bold>[?]</Text><Text color="#A3A3A3"> Help</Text>
          </Text>
        )}
      </Box>

      {/* Right: Status or notification */}
      <Box flexDirection="row" flexWrap="nowrap">
        {statusMessage ? (
          <Text color="greenBright" bold>
            {statusMessage}
          </Text>
        ) : (
          <Text color="#555555">
            HAFFLIX v3.0
          </Text>
        )}
      </Box>
    </Box>
  );
};
