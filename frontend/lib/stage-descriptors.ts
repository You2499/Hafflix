import type { ProcessingStage } from "@/types/v3";

export interface StageInfo {
  index: number;
  stage: ProcessingStage;
  title: string;
  phase: string;
  phaseIndex: number;
  descriptor: string;
  technicalDetails: string;
}

export const ALL_STAGES: ProcessingStage[] = [
  "INGEST",
  "PROBE",
  "INTEGRITY",
  "TIMELINE",
  "COLOR",
  "AUDIO",
  "SCENES",
  "COMPLEXITY",
  "THUMBNAILS",
  "SUBTITLES",
  "ENCODE_PLAN",
  "QUALITY_SEARCH",
  "VIDEO",
  "AUDIO_DELIVERY",
  "PACKAGE",
  "HLS",
  "TRICKPLAY",
  "MANIFESTS",
  "QC",
  "BROWSER_QUALIFICATION",
  "PUBLISH",
  "CLEANUP",
];

export const PHASES = [
  { id: 1, name: "Ingest & Verification", stages: ["INGEST", "PROBE", "INTEGRITY"] },
  { id: 2, name: "Master Calibration", stages: ["TIMELINE", "COLOR", "AUDIO"] },
  { id: 3, name: "Visual & Audio Analysis", stages: ["SCENES", "COMPLEXITY", "THUMBNAILS", "SUBTITLES"] },
  { id: 4, name: "Perceptual Optimization", stages: ["ENCODE_PLAN", "QUALITY_SEARCH"] },
  { id: 5, name: "Multi-Rendition Transcode", stages: ["VIDEO", "AUDIO_DELIVERY", "PACKAGE", "HLS", "TRICKPLAY"] },
  { id: 6, name: "Studio Certification", stages: ["MANIFESTS", "QC", "BROWSER_QUALIFICATION", "PUBLISH", "CLEANUP"] },
] as const;

export const STAGE_METADATA: Record<ProcessingStage, StageInfo> = {
  INGEST: {
    index: 0,
    stage: "INGEST",
    title: "Master Ingest",
    phase: "Ingest & Verification",
    phaseIndex: 1,
    descriptor: "Receiving and locking the source master file into an isolated staging directory, verifying file size and permissions.",
    technicalDetails: "Atomic staging isolation, disk quota allocation, and immutability lock.",
  },
  PROBE: {
    index: 1,
    stage: "PROBE",
    title: "Stream DNA Discovery",
    phase: "Ingest & Verification",
    phaseIndex: 1,
    descriptor: "Inspecting video, audio, and subtitle streams to determine exact codec profile, frame rate, resolution, and millisecond runtime.",
    technicalDetails: "FFprobe container inspection, colorimetry parameters, and track channel mapping.",
  },
  INTEGRITY: {
    index: 2,
    stage: "INTEGRITY",
    title: "Container Verification",
    phase: "Ingest & Verification",
    phaseIndex: 1,
    descriptor: "Running cryptographic validation and bitstream integrity checks to guarantee the source file is completely corruption-free.",
    technicalDetails: "SHA-256 validation, moov atom parser, and header decodability checks.",
  },
  TIMELINE: {
    index: 3,
    stage: "TIMELINE",
    title: "Master Clock Calibration",
    phase: "Master Calibration",
    phaseIndex: 2,
    descriptor: "Establishing a 90 kHz reference presentation clock so video, audio stems, and subtitles remain synchronized throughout playback.",
    technicalDetails: "PTS/DTS normalization, presentation tick alignment, and audio/video sync baselining.",
  },
  COLOR: {
    index: 4,
    stage: "COLOR",
    title: "Dynamic Range Analysis",
    phase: "Master Calibration",
    phaseIndex: 2,
    descriptor: "Scanning color gamut, transfer curves, and mastering display metadata to preserve Dolby Vision dynamic metadata and HDR10.",
    technicalDetails: "SMPTE 2084 (PQ) / HLG evaluation, BT.2020 primaries check, and Dolby Vision RPU extraction.",
  },
  AUDIO: {
    index: 5,
    stage: "AUDIO",
    title: "Acoustic Stem Audit",
    phase: "Master Calibration",
    phaseIndex: 2,
    descriptor: "Cataloging all audio elementary streams—from multi-channel 5.1 surround to secondary language tracks—for delivery mapping.",
    technicalDetails: "Channel layout audit (L, R, C, LFE, Ls, Rs), sample rate verification (48 kHz), and codec compliance.",
  },
  SCENES: {
    index: 6,
    stage: "SCENES",
    title: "Cut-Point Detection",
    phase: "Visual & Audio Analysis",
    phaseIndex: 3,
    descriptor: "Scanning the entire film for camera scene transitions, ensuring keyframes are placed precisely at cut points for artifact-free seeking.",
    technicalDetails: "Hardware-accelerated scene-cut detection, difference score computation, and cutlist compilation.",
  },
  COMPLEXITY: {
    index: 7,
    stage: "COMPLEXITY",
    title: "Spatial Motion Scoring",
    phase: "Visual & Audio Analysis",
    phaseIndex: 3,
    descriptor: "Analyzing texture density and motion vectors across every scene so fast action sequences receive optimal bitrate allocation.",
    technicalDetails: "Spatial and temporal complexity scoring for convex-hull scene-aware rate distribution.",
  },
  THUMBNAILS: {
    index: 8,
    stage: "THUMBNAILS",
    title: "Trickplay Sprite Generation",
    phase: "Visual & Audio Analysis",
    phaseIndex: 3,
    descriptor: "Extracting high-definition video frames into WebP sprite sheets and timeline VTT tracks for instantaneous scrubber previews.",
    technicalDetails: "10-second interval WebP atlas generation, VTT coordinate mapping, and poster extraction.",
  },
  SUBTITLES: {
    index: 9,
    stage: "SUBTITLES",
    title: "Caption Web Formatting",
    phase: "Visual & Audio Analysis",
    phaseIndex: 3,
    descriptor: "Extracting embedded subtitle streams and standardizing them into pristine WebVTT tracks with precise millisecond synchronization.",
    technicalDetails: "SRT/PGS/VobSub extraction, WebVTT sanitation, and RFC-compliant cue timing checks.",
  },
  ENCODE_PLAN: {
    index: 10,
    stage: "ENCODE_PLAN",
    title: "Adaptive Ladder Synthesis",
    phase: "Perceptual Optimization",
    phaseIndex: 4,
    descriptor: "Generating an optimized multi-bitrate delivery plan tailored specifically to the film's native resolution, frame rate, and dynamic range.",
    technicalDetails: "4-rung ladder: H.264 High 1080p universal fallback + HEVC 1080p/1440p/4K quality pick. Action-class guardrail floor pixels*0.08*fps, HW-only.",
  },
  QUALITY_SEARCH: {
    index: 11,
    stage: "QUALITY_SEARCH",
    title: "Worst-Case VMAF Optimization",
    phase: "Perceptual Optimization",
    phaseIndex: 4,
    descriptor: "Testing 7 micro-samples incl. short hard cuts + hardest scene with Netflix VMAF, judging by the worst slice so action never hides behind dialogue.",
    technicalDetails: "Worst-case bisection on 4.0s representative slices targeting worst VMAF >= 92.0 (5 iters action / 3 calm, VideoToolbox HW samples, sequential).",
  },
  VIDEO: {
    index: 12,
    stage: "VIDEO",
    title: "Multi-Rendition Video Encoding",
    phase: "Multi-Rendition Transcode",
    phaseIndex: 5,
    descriptor: "Transcoding the full film into 4 H.264 and HEVC streams on Apple Silicon hardware with chunked scene-aware rate control on busy titles.",
    technicalDetails: "Apple M2 VideoToolbox HW only, sequential rungs/chunks (60s floor, 80 cap), 2.0x burst / 3.5x VBV, scene-boundary keyframe locking.",
  },
  AUDIO_DELIVERY: {
    index: 13,
    stage: "AUDIO_DELIVERY",
    title: "High-Fidelity Audio Packaging",
    phase: "Multi-Rendition Transcode",
    phaseIndex: 5,
    descriptor: "Encoding 5.1 multichannel audio stems and web-compatible stereo delivery tracks with pristine acoustic fidelity.",
    technicalDetails: "Lossless passthrough / AAC-LC stereo fallback transcoding at broadcast 48 kHz standard.",
  },
  PACKAGE: {
    index: 14,
    stage: "PACKAGE",
    title: "CMAF Stream Segmentation",
    phase: "Multi-Rendition Transcode",
    phaseIndex: 5,
    descriptor: "Partitioning video and audio streams into Common Media Application Format (CMAF) chunk segments for instantaneous buffer ramp-up.",
    technicalDetails: "Shaka Packager CMAF packaging, single-initialization fMP4 fragment generation.",
  },
  HLS: {
    index: 15,
    stage: "HLS",
    title: "Master Manifest Authoring",
    phase: "Multi-Rendition Transcode",
    phaseIndex: 5,
    descriptor: "Compiling RFC 8216 HLS master and variant playlists with comprehensive Dolby Vision, HDR10, and multi-track audio signaling.",
    technicalDetails: "RFC 8216 master.m3u8 generation with SUPPLEMENTAL-CODECS, VIDEO-RANGE, and audio group tags.",
  },
  TRICKPLAY: {
    index: 16,
    stage: "TRICKPLAY",
    title: "Trickplay Index Packaging",
    phase: "Multi-Rendition Transcode",
    phaseIndex: 5,
    descriptor: "Generating dedicated I-frame trickplay playlists to deliver buttery-smooth 2x, 4x, and 8x fast-forward and rewind scrubbing.",
    technicalDetails: "EXT-X-I-FRAME-STREAM-INF variant playlists linking keyframe-only byte ranges.",
  },
  MANIFESTS: {
    index: 17,
    stage: "MANIFESTS",
    title: "Manifest Compliance Audit",
    phase: "Studio Certification",
    phaseIndex: 6,
    descriptor: "Validating playlist syntax, segment alignment, bitrates, and URI reachability against strict broadcast specifications.",
    technicalDetails: "HLS segment byte-range verification, discontinuity sequence checks, and target duration compliance.",
  },
  QC: {
    index: 18,
    stage: "QC",
    title: "Automated Quality Certification",
    phase: "Studio Certification",
    phaseIndex: 6,
    descriptor: "Executing deep bitstream inspection across all 10 renditions to verify zero dropped frames, audio desync, or metadata loss.",
    technicalDetails: "Bitstream verification, PTS continuity proof, and Dolby Vision RPU stream preservation audit.",
  },
  BROWSER_QUALIFICATION: {
    index: 19,
    stage: "BROWSER_QUALIFICATION",
    title: "Headless Browser Verification",
    phase: "Studio Certification",
    phaseIndex: 6,
    descriptor: "Launching a headless Chromium playback session to test-drive real-time playback, confirming instantaneous startup and zero buffer stall.",
    technicalDetails: "Headless Chromium automated playback run, PTS drift measurement, and MSE pipeline benchmark.",
  },
  PUBLISH: {
    index: 20,
    stage: "PUBLISH",
    title: "Library Catalog Publishing",
    phase: "Studio Certification",
    phaseIndex: 6,
    descriptor: "Atomically promoting the transcoded package to the production library, activating playback badges and direct streaming endpoints.",
    technicalDetails: "Atomic directory rename from staging to published, database status promotion, and badge activation.",
  },
  CLEANUP: {
    index: 21,
    stage: "CLEANUP",
    title: "Reclaiming Encode Intermediates",
    phase: "Studio Certification",
    phaseIndex: 6,
    descriptor: "Verifying every packaged rendition, then deleting the oversized encode files that packaging already consumed.",
    technicalDetails: "Per-rendition playlist, init segment and media segment verification followed by intermediates removal with reclaimed-byte accounting.",
  },
};

export function getStageInfo(stage: string): StageInfo {
  const normalized = stage.toUpperCase() as ProcessingStage;
  if (STAGE_METADATA[normalized]) {
    return STAGE_METADATA[normalized];
  }
  return {
    index: 0,
    stage: normalized,
    title: stage,
    phase: "Processing",
    phaseIndex: 1,
    descriptor: `Currently processing stage ${stage}.`,
    technicalDetails: `Executing handler for stage ${stage}.`,
  };
}

export function getStageDescriptor(stage: string): string {
  return getStageInfo(stage).descriptor;
}

export function getStageTitle(stage: string): string {
  return getStageInfo(stage).title;
}

export function getStagePhase(stage: string): string {
  return getStageInfo(stage).phase;
}
