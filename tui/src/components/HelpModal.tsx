import React from 'react';
import { Box, Text } from 'ink';
import { Sparkles, Terminal } from './Icons.js';

interface HelpModalProps {
  columns: number;
}

export const HelpModal: React.FC<HelpModalProps> = ({ columns }) => {
  const commands = [
    { key: 'q', desc: 'Detach from command center (stack keeps running)' },
    { key: 's', desc: 'Stop all services cleanly (prompts for confirmation)' },
    { key: 'c', desc: 'Copy live permanent gateway URL to clipboard' },
    { key: 't', desc: 'Restart Cloudflare tunnel daemon' },
    { key: 'o', desc: 'Open Admin and Player web app in browser' },
    { key: 'p', desc: 'Toggle pause / resume on live streaming logs' },
    { key: 'r', desc: 'Retry selected failed transcode job via REST API' },
    { key: 'Tab', desc: 'Switch focus between views and panes' },
    { key: '1 - 5', desc: 'Direct jump to view tabs (Overview, Stepper, Renditions, etc.)' },
    { key: 'j / k or ↑ / ↓', desc: 'Navigate jobs table and inspect stages' },
    { key: 'h / ?', desc: 'Toggle this keyboard shortcuts help modal' },
    { key: 'Ctrl+C', desc: 'Force exit / detach' },
  ];

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor="redBright"
      paddingX={2}
      paddingY={1}
      width={Math.min(78, columns - 4)}
    >
      {/* Authentic HAFFLIX Wordmark ASCII Art (hafflixlogo.png) */}
      <Box flexDirection="column" alignItems="center" marginBottom={1}>
        <Text color="redBright" bold>
          {'  ██   ██   ████   ██████ ██████ ██     ██ ██   ██'}
        </Text>
        <Text color="redBright" bold>
          {'  ██   ██  ██  ██  ██     ██     ██     ██  ██ ██ '}
        </Text>
        <Text color="redBright" bold>
          {'  ███████ ████████ █████  █████  ██     ██   ███  '}
        </Text>
        <Text color="redBright" bold>
          {'  ██   ██ ██    ██ ██     ██     ██     ██  ██ ██ '}
        </Text>
        <Text color="redBright" bold>
          {'  ██   ██ ██    ██ ██     ██     ██████ ██ ██   ██'}
        </Text>
        <Box marginTop={1}>
          <Text color="white" bold>
            STUDIO COMMAND CENTER · KEYBOARD REFERENCE
          </Text>
        </Box>
      </Box>

      {/* Keyboard Shortcuts List */}
      {commands.map((c) => (
        <Box key={c.key} justifyContent="space-between" width="100%">
          <Box width={16}>
            <Text color="yellowBright" bold>
              [{c.key}]
            </Text>
          </Box>
          <Box width={56}>
            <Text color="white">
              {c.desc}
            </Text>
          </Box>
        </Box>
      ))}

      <Box marginTop={1} justifyContent="center">
        <Text color="#737373">
          Press <Text color="white" bold>[Esc]</Text> or <Text color="white" bold>[h]</Text> to return to dashboard.
        </Text>
      </Box>
    </Box>
  );
};
