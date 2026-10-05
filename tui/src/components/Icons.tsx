import React from 'react';
import { Text } from 'ink';

export interface IconProps {
  color?: string;
  bold?: boolean;
  dimColor?: boolean;
  prefix?: string;
  suffix?: string;
  label?: string;
}

// Universal, high-contrast, colorful Lucide icon glyphs and emojis
// Compatible with all modern terminal emulators (macOS Terminal, iTerm2, VSCode, Alacritty, Ghostty, Kitty, Warp, Windows Terminal)
export const ICON_GLYPHS = {
  Activity: '⚡',
  Play: '▶',
  Pause: '⏸',
  RotateCcw: '↺',
  RefreshCw: '🔄',
  StopCircle: '⏹',
  Trash2: '🗑️',
  Film: '🎞️',
  Clapperboard: '🎬',
  Clock: '⏱️',
  Cpu: '⚙️',
  Gauge: '⚡',
  Zap: '🔥',
  CheckCircle2: '✅',
  Check: '✓',
  AlertTriangle: '⚠️',
  AlertCircle: '🛑',
  Server: '🖥️',
  Wifi: '📶',
  Terminal: '💻',
  Database: '🗄️',
  Users: '👥',
  Radio: '📡',
  Layers: '📑',
  Shield: '🛡️',
  ChevronRight: '›',
  ChevronDown: '⌄',
  ChevronUp: '⌃',
  ChevronLeft: '‹',
  Sparkles: '✨',
  Box: '▫',
  Sliders: '🎚️',
  Download: '📥',
  Upload: '📤',
  ExternalLink: '🔗',
  Flame: '🔥',
  Pulse: '●',
  Disc: '💿',
  Info: 'ℹ️',
  Lock: '🔒',
  Dot: '•',
  Hourglass: '⏳',
  Cross: '✕',
} as const;

export type IconName = keyof typeof ICON_GLYPHS;

export const Icon: React.FC<IconProps & { name: IconName }> = ({
  name,
  color,
  bold = false,
  dimColor = false,
  prefix = '',
  suffix = '',
  label,
}) => {
  const glyph = ICON_GLYPHS[name] || '•';
  return (
    <Text color={color} bold={bold} dimColor={dimColor}>
      {prefix}
      {glyph}
      {label ? ` ${label}` : ''}
      {suffix}
    </Text>
  );
};

// Direct Lucide-compatible functional components
export const Activity: React.FC<IconProps> = (p) => <Icon name="Activity" {...p} />;
export const Play: React.FC<IconProps> = (p) => <Icon name="Play" {...p} />;
export const Pause: React.FC<IconProps> = (p) => <Icon name="Pause" {...p} />;
export const RotateCcw: React.FC<IconProps> = (p) => <Icon name="RotateCcw" {...p} />;
export const RefreshCw: React.FC<IconProps> = (p) => <Icon name="RefreshCw" {...p} />;
export const StopCircle: React.FC<IconProps> = (p) => <Icon name="StopCircle" {...p} />;
export const Trash2: React.FC<IconProps> = (p) => <Icon name="Trash2" {...p} />;
export const Film: React.FC<IconProps> = (p) => <Icon name="Film" {...p} />;
export const Clapperboard: React.FC<IconProps> = (p) => <Icon name="Clapperboard" {...p} />;
export const Clock: React.FC<IconProps> = (p) => <Icon name="Clock" {...p} />;
export const Cpu: React.FC<IconProps> = (p) => <Icon name="Cpu" {...p} />;
export const Gauge: React.FC<IconProps> = (p) => <Icon name="Gauge" {...p} />;
export const Zap: React.FC<IconProps> = (p) => <Icon name="Zap" {...p} />;
export const CheckCircle2: React.FC<IconProps> = (p) => <Icon name="CheckCircle2" {...p} />;
export const Check: React.FC<IconProps> = (p) => <Icon name="Check" {...p} />;
export const AlertTriangle: React.FC<IconProps> = (p) => <Icon name="AlertTriangle" {...p} />;
export const AlertCircle: React.FC<IconProps> = (p) => <Icon name="AlertCircle" {...p} />;
export const Server: React.FC<IconProps> = (p) => <Icon name="Server" {...p} />;
export const Wifi: React.FC<IconProps> = (p) => <Icon name="Wifi" {...p} />;
export const Terminal: React.FC<IconProps> = (p) => <Icon name="Terminal" {...p} />;
export const Database: React.FC<IconProps> = (p) => <Icon name="Database" {...p} />;
export const Users: React.FC<IconProps> = (p) => <Icon name="Users" {...p} />;
export const Radio: React.FC<IconProps> = (p) => <Icon name="Radio" {...p} />;
export const Layers: React.FC<IconProps> = (p) => <Icon name="Layers" {...p} />;
export const Shield: React.FC<IconProps> = (p) => <Icon name="Shield" {...p} />;
export const Sparkles: React.FC<IconProps> = (p) => <Icon name="Sparkles" {...p} />;
export const Sliders: React.FC<IconProps> = (p) => <Icon name="Sliders" {...p} />;
export const Download: React.FC<IconProps> = (p) => <Icon name="Download" {...p} />;
export const Upload: React.FC<IconProps> = (p) => <Icon name="Upload" {...p} />;
export const ExternalLink: React.FC<IconProps> = (p) => <Icon name="ExternalLink" {...p} />;
export const Flame: React.FC<IconProps> = (p) => <Icon name="Flame" {...p} />;
export const Info: React.FC<IconProps> = (p) => <Icon name="Info" {...p} />;
export const Lock: React.FC<IconProps> = (p) => <Icon name="Lock" {...p} />;
export const Hourglass: React.FC<IconProps> = (p) => <Icon name="Hourglass" {...p} />;
