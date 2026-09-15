export type DialoguePresetId = "off" | "low" | "medium" | "high";

export interface DialoguePresetConfig {
  id: DialoguePresetId;
  label: string;
  shortLabel: string;
  badge: string;
  description: string;
  subDescription: string;
  dialogueGainDb: number;
  atmosphereGainDb: number;
  eqFrequency: number;
  eqQ: number;
  eqGainDb: number;
  hpfFrequency: number;
  linearDialogueGain: number;
  linearAtmosphereGain: number;
}

export function dbToLinear(db: number): number {
  return Math.pow(10, db / 20);
}

export const DIALOGUE_PRESETS: Record<DialoguePresetId, DialoguePresetConfig> = {
  off: {
    id: "off",
    label: "Standard Mix",
    shortLabel: "Off",
    badge: "0 dB",
    description: "Standard cinema mix",
    subDescription: "Theatrical director balance with neutral audio stems",
    dialogueGainDb: 0.0,
    atmosphereGainDb: 0.0,
    eqFrequency: 2500,
    eqQ: 1.0,
    eqGainDb: 0.0,
    hpfFrequency: 20,
    linearDialogueGain: dbToLinear(0.0), // 1.0
    linearAtmosphereGain: dbToLinear(0.0), // 1.0
  },
  low: {
    id: "low",
    label: "Clear Vocals",
    shortLabel: "Low",
    badge: "+3 dB",
    description: "Subtle vocal lift",
    subDescription: "Gentle 2.5kHz presence boost for living room speakers",
    dialogueGainDb: 3.0,
    atmosphereGainDb: 0.0,
    eqFrequency: 2500,
    eqQ: 1.2,
    eqGainDb: 2.5,
    hpfFrequency: 60,
    linearDialogueGain: dbToLinear(3.0), // ~1.4125
    linearAtmosphereGain: dbToLinear(0.0), // 1.0
  },
  medium: {
    id: "medium",
    label: "Cinema Intelligibility",
    shortLabel: "Med",
    badge: "+6 dB",
    description: "Balanced clarity & ducking",
    subDescription: "+6dB vocal focus with -2dB atmospheric masking reduction",
    dialogueGainDb: 6.0,
    atmosphereGainDb: -2.0,
    eqFrequency: 2800,
    eqQ: 1.4,
    eqGainDb: 4.0,
    hpfFrequency: 85,
    linearDialogueGain: dbToLinear(6.0), // ~1.9953
    linearAtmosphereGain: dbToLinear(-2.0), // ~0.7943
  },
  high: {
    id: "high",
    label: "Maximum Clarity",
    shortLabel: "High",
    badge: "+10 dB",
    description: "Extreme vocal isolation",
    subDescription: "Active vocal presence with -4.5dB atmospheric ducking",
    dialogueGainDb: 10.0,
    atmosphereGainDb: -4.5,
    eqFrequency: 2200,
    eqQ: 0.85,
    eqGainDb: 6.0,
    hpfFrequency: 110,
    linearDialogueGain: dbToLinear(10.0), // ~3.1623
    linearAtmosphereGain: dbToLinear(-4.5), // ~0.5957
  },
};

export const DIALOGUE_PRESET_LIST: DialoguePresetConfig[] = [
  DIALOGUE_PRESETS.off,
  DIALOGUE_PRESETS.low,
  DIALOGUE_PRESETS.medium,
  DIALOGUE_PRESETS.high,
];
