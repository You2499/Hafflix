import React from 'react';
import { Box, Text } from 'ink';
import { AlertTriangle, StopCircle } from './Icons.js';

interface ConfirmModalProps {
  columns: number;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({ columns }) => {
  return (
    <Box
      flexDirection="column"
      borderStyle="double"
      borderColor="redBright"
      paddingX={2}
      paddingY={1}
      width={Math.min(70, columns - 4)}
    >
      <Box gap={1} alignItems="center" marginBottom={1}>
        <AlertTriangle color="redBright" />
        <Text color="redBright" bold>
          CONFIRM STUDIO SHUTDOWN
        </Text>
      </Box>

      <Text color="white" bold>
        Stop all Hafflix services and shut down the stack?
      </Text>
      <Box marginTop={1}>
        <Text color="#A3A3A3">
          This will terminate backend (:8000), worker, dev frontend (:3000),
          and production frontend (:3001). Funnel keeps serving (24/7 rule).
          Any active transcode will checkpoint safely.
        </Text>
      </Box>

      <Box marginTop={1} gap={2}>
        <Box borderStyle="single" borderColor="redBright" paddingX={1}>
          <Text color="redBright" bold>
            [y] Yes, Stop Stack
          </Text>
        </Box>
        <Box borderStyle="single" borderColor="greenBright" paddingX={1}>
          <Text color="greenBright" bold>
            [n / Esc] Keep Running
          </Text>
        </Box>
      </Box>
    </Box>
  );
};
