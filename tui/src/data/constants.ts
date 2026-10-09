export interface StageInfo {
  index: number;
  stage: string;
  title: string;
  phase: string;
  phaseIndex: number;
  descriptor: string;
}

export const ALL_STAGES: string[] = [
  'INGEST',
  'PROBE',
  'INTEGRITY',
  'TIMELINE',
  'COLOR',
  'AUDIO',
  'SCENES',
  'COMPLEXITY',
  'THUMBNAILS',
  'SUBTITLES',
  'ENCODE_PLAN',
  'QUALITY_SEARCH',
  'VIDEO',
  'AUDIO_DELIVERY',
  'PACKAGE',
  'HLS',
  'TRICKPLAY',
  'MANIFESTS',
  'QC',
  'BROWSER_QUALIFICATION',
  'PUBLISH',
  'CLEANUP',
];

export const PHASES = [
  { id: 1, name: 'Ingest & Verification', stages: ['INGEST', 'PROBE', 'INTEGRITY'] },
  { id: 2, name: 'Master Calibration', stages: ['TIMELINE', 'COLOR', 'AUDIO'] },
  { id: 3, name: 'Visual & Audio Analysis', stages: ['SCENES', 'COMPLEXITY', 'THUMBNAILS', 'SUBTITLES'] },
  { id: 4, name: 'Perceptual Optimization', stages: ['ENCODE_PLAN', 'QUALITY_SEARCH'] },
  { id: 5, name: 'Multi-Rendition Transcode', stages: ['VIDEO', 'AUDIO_DELIVERY', 'PACKAGE', 'HLS', 'TRICKPLAY'] },
  { id: 6, name: 'Studio Certification', stages: ['MANIFESTS', 'QC', 'BROWSER_QUALIFICATION', 'PUBLISH', 'CLEANUP'] },
] as const;

export const STAGE_METADATA: Record<string, StageInfo> = {
  INGEST: {
    index: 0,
    stage: 'INGEST',
    title: 'Master Ingest',
    phase: 'Ingest & Verification',
    phaseIndex: 1,
    descriptor: 'Receiving source master file into isolated staging directory.',
  },
  PROBE: {
    index: 1,
    stage: 'PROBE',
    title: 'Stream DNA Discovery',
    phase: 'Ingest & Verification',
    phaseIndex: 1,
    descriptor: 'Inspecting video, audio, and subtitle streams (FFprobe container inspection).',
  },
  INTEGRITY: {
    index: 2,
    stage: 'INTEGRITY',
    title: 'Container Verification',
    phase: 'Ingest & Verification',
    phaseIndex: 1,
    descriptor: 'Running cryptographic validation and bitstream corruption checks.',
  },
  TIMELINE: {
    index: 3,
    stage: 'TIMELINE',
    title: 'Master Clock Calibration',
    phase: 'Master Calibration',
    phaseIndex: 2,
    descriptor: 'Establishing 90 kHz reference clock for seamless A/V timeline alignment.',
  },
  COLOR: {
    index: 4,
    stage: 'COLOR',
    title: 'Dynamic Range Analysis',
    phase: 'Master Calibration',
    phaseIndex: 2,
    descriptor: 'Scanning HDR10 / Dolby Vision dynamic metadata and color gamut.',
  },
  AUDIO: {
    index: 5,
    stage: 'AUDIO',
    title: 'Acoustic Stem Audit',
    phase: 'Master Calibration',
    phaseIndex: 2,
    descriptor: 'Cataloging multi-channel 5.1 surround and secondary language tracks.',
  },
  SCENES: {
    index: 6,
    stage: 'SCENES',
    title: 'Scene Boundary Extraction',
    phase: 'Visual & Audio Analysis',
    phaseIndex: 3,
    descriptor: 'Detecting keyframe cut points and motion changes for optimal I-frames.',
  },
  COMPLEXITY: {
    index: 7,
    stage: 'COMPLEXITY',
    title: 'Spatial Complexity Scan',
    phase: 'Visual & Audio Analysis',
    phaseIndex: 3,
    descriptor: 'Computing per-scene spatial and temporal texture entropy.',
  },
  THUMBNAILS: {
    index: 8,
    stage: 'THUMBNAILS',
    title: 'Seeking Mosaic Generation',
    phase: 'Visual & Audio Analysis',
    phaseIndex: 3,
    descriptor: 'Generating WebP scrubber sprite sheets and timeline previews.',
  },
  SUBTITLES: {
    index: 9,
    stage: 'SUBTITLES',
    title: 'Timed Text Normalization',
    phase: 'Visual & Audio Analysis',
    phaseIndex: 3,
    descriptor: 'Transcoding text to synchronized WebVTT cue tracks.',
  },
  ENCODE_PLAN: {
    index: 10,
    stage: 'ENCODE_PLAN',
    title: 'Bitrate Ladder Planning',
    phase: 'Perceptual Optimization',
    phaseIndex: 4,
    descriptor: 'Designing Pareto-optimal resolution and bitrate renditions.',
  },
  QUALITY_SEARCH: {
    index: 11,
    stage: 'QUALITY_SEARCH',
    title: 'Convex Hull Convex Optimization',
    phase: 'Perceptual Optimization',
    phaseIndex: 4,
    descriptor: 'Searching CRF/bitrate parameters for target perceptual VMAF.',
  },
  VIDEO: {
    index: 12,
    stage: 'VIDEO',
    title: 'Multi-Rendition Video Encode',
    phase: 'Multi-Rendition Transcode',
    phaseIndex: 5,
    descriptor: 'Encoding 4K/1440p/1080p H.264 & HEVC streams via VideoToolbox HW / CPU.',
  },
  AUDIO_DELIVERY: {
    index: 13,
    stage: 'AUDIO_DELIVERY',
    title: 'Spatial Audio Mastering',
    phase: 'Multi-Rendition Transcode',
    phaseIndex: 5,
    descriptor: 'Encoding multi-bitrate AAC stereo and 5.1 surround stems.',
  },
  PACKAGE: {
    index: 14,
    stage: 'PACKAGE',
    title: 'fMP4 Chunk Packaging',
    phase: 'Multi-Rendition Transcode',
    phaseIndex: 5,
    descriptor: 'Muxing fragmented MP4 segments with sample-exact alignment.',
  },
  HLS: {
    index: 15,
    stage: 'HLS',
    title: 'HLS Playlist Authoring',
    phase: 'Multi-Rendition Transcode',
    phaseIndex: 5,
    descriptor: 'Authoring RFC-8216 media playlists with precise discontinuity tags.',
  },
  TRICKPLAY: {
    index: 16,
    stage: 'TRICKPLAY',
    title: 'Trick Play Fast Forward Index',
    phase: 'Multi-Rendition Transcode',
    phaseIndex: 5,
    descriptor: 'Generating I-frame playlists for high-speed scrubber scrubbing.',
  },
  MANIFESTS: {
    index: 17,
    stage: 'MANIFESTS',
    title: 'Master Multi-Codec Manifest',
    phase: 'Studio Certification',
    phaseIndex: 6,
    descriptor: 'Assembling master.m3u8 with multi-codec fallback ladders.',
  },
  QC: {
    index: 18,
    stage: 'QC',
    title: 'Automated Studio QC Audit',
    phase: 'Studio Certification',
    phaseIndex: 6,
    descriptor: 'Validating A/V drift, PTS monotonically increasing, and VMAF bounds.',
  },
  BROWSER_QUALIFICATION: {
    index: 19,
    stage: 'BROWSER_QUALIFICATION',
    title: 'Cross-Engine Player Qualification',
    phase: 'Studio Certification',
    phaseIndex: 6,
    descriptor: 'Testing playback compatibility across Safari, Chrome, and iOS.',
  },
  PUBLISH: {
    index: 20,
    stage: 'PUBLISH',
    title: 'Live Catalog Activation',
    phase: 'Studio Certification',
    phaseIndex: 6,
    descriptor: 'Publishing asset to active streaming library catalog.',
  },
  CLEANUP: {
    index: 21,
    stage: 'CLEANUP',
    title: 'Staging Reclamation',
    phase: 'Studio Certification',
    phaseIndex: 6,
    descriptor: 'Purging intermediate raw chunks and updating database state.',
  },
};

// Colors matching Hafflix Cinema design
export const THEME = {
  primary: '#E50914', // Hafflix Red
  primaryBright: 'redBright',
  secondary: '#38BDF8', // Cyan / Sky
  success: '#33D17A', // Emerald Green
  warning: '#F59E0B', // Amber
  error: '#FF5C5C', // Red
  purple: '#A78BFA', // Purple
  pink: '#F472B6', // Pink
  dim: '#737373', // Gray
  muted: '#525252',
  border: '#2A2A2A',
  bgCard: '#141414',
  textBright: 'white',
  textMuted: '#A3A3A3',
};

export const STATUS_COLORS = {
  RUNNING: 'greenBright',
  QUEUED: 'yellow',
  COMPLETED: 'green',
  FAILED: 'redBright',
  CANCELLED: 'magenta',
} as const;
