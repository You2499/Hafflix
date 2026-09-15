// frontend/types/cinema.ts

export interface AmbientPoint {
  t: number; // Timestamp in seconds
  c: [number, number, number]; // [R, G, B]
}

export interface WordTiming {
  word: string;
  start: number; // In seconds
  end: number; // In seconds
  score: number;
}

export interface CaptionLine {
  id: number;
  start: number; // In seconds
  end: number; // In seconds
  text: string;
  words: WordTiming[];
}

export interface SceneCue {
  timestamp: number;
  label: string;
}

export interface MediaPalette {
  primary: string;
  secondary: string;
  accent: string;
  dark_neutral: string;
}

export interface MediaMetadata {
  id: string;
  title: string;
  year: number;
  palette: MediaPalette;
  master_url: string;
  ambient_url: string;
  captions_url: string;
  thumbnails_vtt: string;
  scenes_url: string;
  dialogue_url: string;
  atmosphere_url: string;
  telemetry_url?: string;
}
