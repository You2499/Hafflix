// frontend/types/telemetry.ts
import { DialoguePresetId } from "./audio-presets";

export interface GroundTruthTelemetry {
  schema_version: string;
  media_id: string;
  generated_at: number;
  container: {
    format_name: string;
    format_long_name: string;
    size_bytes: number;
    duration_s: number;
    duration_us: number;
    bit_rate: number;
    video_stream_index: number;
    audio_stream_index: number | null;
    subtitle_stream_index: number | null;
    total_streams: number;
    probe_score: number;
    start_time_s: number;
  };
  video: {
    codec_name: string;
    codec_long_name: string;
    profile: string;
    level: number;
    pix_fmt: string;
    bit_depth: number;
    color_primaries: string;
    color_transfer: string;
    matrix_coefficients: string;
    color_range: string;
    is_hdr: boolean;
    dynamic_range: string;
    width: number;
    height: number;
    aspect_ratio_dar: string;
    aspect_ratio_par: string;
    r_frame_rate: string;
    avg_frame_rate: string;
    fps: number;
    exact_frame_count: number;
  };
  scene_complexity: {
    spatial_bpp: number;
    temporal_cov: number;
    complexity_factor: number;
    ladder: Record<
      string,
      {
        name: string;
        width: number;
        height: number;
        target_bps: number;
        maxrate_bps: number;
        bufsize_bps: number;
        rfc6381_codec: string;
      }
    >;
  };
  gop_keyframe: {
    keyframe_interval_s: number;
    gop_size_frames: number;
    is_closed_gop: boolean;
    segment_duration_target_s: number;
    expected_segments_per_rendition: number;
    verified_segments_on_disk: Record<string, number>;
  };
  audio: {
    source_audio: {
      codec_name: string;
      sample_rate_hz: number;
      channels: number;
      channel_layout: string;
      bit_depth: number;
      exact_sample_count: number;
      bit_rate: number;
    };
    synthesized_stems: {
      dialogue: {
        codec: string;
        target_bitrate_bps: number;
        sample_rate_hz: number;
        channels: number;
        file_name: string;
        isolation_filter: string;
      };
      atmosphere: {
        codec: string;
        target_bitrate_bps: number;
        sample_rate_hz: number;
        channels: number;
        file_name: string;
        isolation_filter: string;
      };
    };
  };
  subtitles: {
    source_type: string;
    source_stream_index: number | null;
    source_format: string;
    total_cue_count: number;
    total_word_count: number;
    cue_density_cpm: number;
    alignment_engine: string;
  };
  ambient_graph: {
    sampling_rate_hz: number;
    total_ambient_points: number;
    average_perceptual_luminance: number;
    dark_floor_clamped_points: number;
    dominant_color_gamut: string;
    color_space_smoothing: string;
    temporal_filter: {
      tau_attack_ms: number;
      tau_decay_ms: number;
    };
  };
}

export interface DiagnosticsTelemetryPayload {
  timestampIso: string;
  playbackEngine?: string;
  mediaTitle: string;
  mediaYear: number;
  mediaId: string;
  playback: {
    currentTime: number;
    duration: number;
    isPlaying: boolean;
    playbackRate: number;
    aspectMode: string;
  };
  video: {
    nativeWidth: number;
    nativeHeight: number;
    renderedWidth: number;
    renderedHeight: number;
    codec: string;
    abrMode: string;
    activeLevelLabel: string;
    liveBandwidthBps: number;
    expectedBitrateBps: number;
    bufferAheadSec: number;
    bufferBehindSec: number;
    totalFrames: number;
    droppedFrames: number;
    corruptedFrames: number;
  };
  audio: {
    masterClock: number;
    dialogueClock: number;
    atmosphereClock: number;
    dialogueDriftMs: number;
    atmosphereDriftMs: number;
    interStemDriftMs: number;
    dialoguePlaybackRate: number;
    atmospherePlaybackRate: number;
    presetId: DialoguePresetId;
    presetLabel: string;
    dialogueGainDb: number;
    atmosphereGainDb: number;
    peakingFreq: number;
    peakingQ: number;
    peakingGainDb: number;
    hpfFreq: number;
    contextState: string;
    sampleRate: number;
    limiterReductionDb: number;
  };
  subtitles: {
    activeCueIndex: number;
    totalCues: number;
    activeCueText: string;
    activeCueStart: number;
    activeCueEnd: number;
    activeWord: string;
    activeWordScore: number;
    wordTimingWindow: string;
    subtitleSource: string;
  };
  ambient: {
    liveRgb: [number, number, number];
    targetRgb: [number, number, number];
    oklabL: number;
    oklaba: number;
    oklabb: number;
    deltaE: number;
    luminanceY: number;
    isOledFloorClamped: boolean;
  };
  hardware: {
    gpuRenderer: string;
    gpuVendor: string;
    colorGamut: string;
    devicePixelRatio: number;
    viewportResolution: string;
    screenResolution: string;
    logicalCores: number;
    deviceMemory: string;
    userAgent: string;
  };
  groundTruth: GroundTruthTelemetry | null;
}
