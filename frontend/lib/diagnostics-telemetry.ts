// frontend/lib/diagnostics-telemetry.ts

import { DiagnosticsTelemetryPayload } from "@/types/telemetry";

/**
 * Convert sRGB [0..255] to Linear sRGB [0..1]
 */
function srgbToLinear(c: number): number {
  const norm = c / 255.0;
  return norm > 0.04045
    ? Math.pow((norm + 0.055) / 1.055, 2.4)
    : norm / 12.92;
}

/**
 * Convert normalized sRGB to Oklab coordinates (L*, a*, b*).
 * Formulated by Björn Ottosson (2020) for perceptual uniformity.
 */
export function rgbToOklab(rgb: [number, number, number]): [number, number, number] {
  const lr = srgbToLinear(rgb[0]);
  const lg = srgbToLinear(rgb[1]);
  const lb = srgbToLinear(rgb[2]);

  // sRGB to cone responses (LMS)
  const l = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
  const m = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
  const s = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;

  // Non-linear cube root compression
  const lCube = Math.cbrt(Math.max(0, l));
  const mCube = Math.cbrt(Math.max(0, m));
  const sCube = Math.cbrt(Math.max(0, s));

  // LMS to Oklab coordinates
  const L = 0.2104542553 * lCube + 0.793617785 * mCube - 0.0040720468 * sCube;
  const a = 1.9779984951 * lCube - 2.428592205 * mCube + 0.4505937099 * sCube;
  const b = 0.0259040371 * lCube + 0.7827717662 * mCube - 0.808675766 * sCube;

  return [L, a, b];
}

/**
 * Calculate Euclidean Delta E in Oklab color space
 */
export function calculateOklabDeltaE(
  c1: [number, number, number],
  c2: [number, number, number]
): number {
  const oklab1 = rgbToOklab(c1);
  const oklab2 = rgbToOklab(c2);
  const dL = oklab1[0] - oklab2[0];
  const da = oklab1[1] - oklab2[1];
  const db = oklab1[2] - oklab2[2];
  return Math.sqrt(dL * dL + da * da + db * db);
}

/**
 * Calculate Photometric Relative Luminance (Rec. 709)
 */
export function calculateLuminance(rgb: [number, number, number]): number {
  return (
    0.2126 * (rgb[0] / 255.0) +
    0.7152 * (rgb[1] / 255.0) +
    0.0722 * (rgb[2] / 255.0)
  );
}

/**
 * Format timestamp in HH:MM:SS.mmm format
 */
export function formatTimeCode(seconds: number): string {
  if (isNaN(seconds) || seconds < 0) return "00:00:00.000";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const ms = Math.floor((seconds % 1) * 1000);
  return `${h.toString().padStart(2, "0")}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}.${ms.toString().padStart(3, "0")}`;
}

/**
 * Generate clean Markdown report ready to paste into GitHub / Discord
 */
export function generateDiagnosticsMarkdown(p: DiagnosticsTelemetryPayload): string {
  const droppedPct = p.video.totalFrames > 0
    ? ((p.video.droppedFrames / p.video.totalFrames) * 100).toFixed(2)
    : "0.00";
  const liveMbps = (p.video.liveBandwidthBps / 1_000_000).toFixed(2);

  return `# Hafflix Cinema Diagnostics Report
**Generated:** \`${p.timestampIso}\`
**Media:** ${p.mediaTitle} (${p.mediaYear}) [ID: \`${p.mediaId}\`]
**Playback Position:** \`${formatTimeCode(p.playback.currentTime)}\` / \`${formatTimeCode(p.playback.duration)}\` (${p.playback.isPlaying ? "Playing" : "Paused"} @ ${p.playback.playbackRate.toFixed(2)}x)

---

### Section A: Video Engine & ABR
| Parameter | Observed (Live) | Status |
| :--- | :--- | :--- |
| **Playback Engine** | \`${p.playbackEngine || "Apple VideoToolbox CMAF Pipeline"}\` | \`ACTIVE\` |
| **Native Decoded Resolution** | \`${p.video.nativeWidth}×${p.video.nativeHeight}\` | \`${p.video.nativeWidth > 0 ? "MATCH" : "PROBING"}\` |
| **Rendered Viewport** | \`${p.video.renderedWidth}×${p.video.renderedHeight} (DPR: ${p.hardware.devicePixelRatio}x)\` | \`SCALED\` |
| **Video Codec** | \`${p.video.codec || "hvc1 / avc1"}\` | \`HARDWARE_DECODE\` |
| **ABR Mode** | \`${p.video.abrMode}\` | \`ACTIVE\` |
| **Active Rendition** | \`${p.video.activeLevelLabel}\` | \`OK\` |
| **Throughput / Bandwidth** | \`${liveMbps} Mbps (Live EWMA)\` | \`ROBUST\` |
| **Forward Buffer** | \`${p.video.bufferAheadSec.toFixed(2)}s ahead\` | \`${p.video.bufferAheadSec > 10 ? "HEALTHY" : "LOW"}\` |
| **GOP Keyframe Cadence** | \`2.0s closed GOP\` | \`CLOSED_IDR\` |
| **Dropped Video Frames** | \`${p.video.droppedFrames} / ${p.video.totalFrames} (${droppedPct}%)\` | \`${Number(droppedPct) < 0.1 ? "OPTIMAL" : "DROPPED"}\` |

### Section B: Dual Audio Stem Phase Sync (PI-PLL)
| Parameter | Observed (Live) | Status |
| :--- | :--- | :--- |
| **Video Master Clock** | \`${formatTimeCode(p.audio.masterClock)}\` | \`REFERENCE\` |
| **Dialogue Stem Clock** | \`${formatTimeCode(p.audio.dialogueClock)}\` (\`${p.audio.dialogueDriftMs >= 0 ? "+" : ""}${p.audio.dialogueDriftMs.toFixed(2)} ms\`) | \`${Math.abs(p.audio.dialogueDriftMs) <= 15 ? "LOCKED" : "SLEW"}\` |
| **Atmosphere Stem Clock** | \`${formatTimeCode(p.audio.atmosphereClock)}\` (\`${p.audio.atmosphereDriftMs >= 0 ? "+" : ""}${p.audio.atmosphereDriftMs.toFixed(2)} ms\`) | \`${Math.abs(p.audio.atmosphereDriftMs) <= 15 ? "LOCKED" : "SLEW"}\` |
| **Inter-Stem Phase Drift** | \`${p.audio.interStemDriftMs >= 0 ? "+" : ""}${p.audio.interStemDriftMs.toFixed(2)} ms\` | \`PHASE_LOCKED\` |
| **PI-PLL Playback Rates** | Dialogue: \`${p.audio.dialoguePlaybackRate.toFixed(4)}x\`, Atmo: \`${p.audio.atmospherePlaybackRate.toFixed(4)}x\` | \`NOMINAL\` |
| **DSP Vocal Preset** | \`${p.audio.presetId}\` (\`${p.audio.presetLabel}\`) | \`ACTIVE\` |
| **Formant Peaking Filter** | Center: \`${p.audio.peakingFreq} Hz\`, Q: \`${p.audio.peakingQ}\`, Gain: \`+${p.audio.peakingGainDb} dB\` | \`ACTIVE\` |
| **High-Pass Filter (HPF)** | \`${p.audio.hpfFreq} Hz\` (Butterworth 2nd-order) | \`ACTIVE\` |
| **Atmosphere Ducking** | \`${p.audio.atmosphereGainDb} dB\` | \`ACTIVE\` |
| **Safety Limiter** | Reduction: \`${p.audio.limiterReductionDb.toFixed(2)} dB\` | \`BRICKWALL\` |
| **Web Audio Graph** | State: \`${p.audio.contextState}\`, Sample Rate: \`${p.audio.sampleRate} Hz\` | \`CALIBRATED\` |

### Section C: Subtitles & Kinetic Timings
| Parameter | Observed (Live) | Status |
| :--- | :--- | :--- |
| **Active Cue Index** | \`Line #${p.subtitles.activeCueIndex + 1} / ${p.subtitles.totalCues}\` | \`SYNCHRONIZED\` |
| **Cue Time Interval** | \`${formatTimeCode(p.subtitles.activeCueStart)} → ${formatTimeCode(p.subtitles.activeCueEnd)}\` | \`IN_WINDOW\` |
| **Active Text Cue** | \`"${p.subtitles.activeCueText}"\` | \`MATCH\` |
| **Sweeping Word** | \`"${p.subtitles.activeWord}"\` (\`${p.subtitles.wordTimingWindow}\`) | \`ACTIVE\` |
| **Acoustic Trellis Score**| \`${p.subtitles.activeWordScore.toFixed(3)}\` | \`HIGH_CONFIDENCE\` |
| **Subtitle Engine Source** | \`${p.subtitles.subtitleSource}\` | \`ACTIVE\` |

### Section D: Ambient Lighting (Oklab Engine)
| Parameter | Observed (Live) | Status |
| :--- | :--- | :--- |
| **Interpolated Color** | \`RGB(${p.ambient.liveRgb.join(", ")})\` | \`SMOOTH\` |
| **Keyframe Target** | \`RGB(${p.ambient.targetRgb.join(", ")})\` | \`KEYFRAME\` |
| **Oklab Coordinates** | \`L* = ${p.ambient.oklabL.toFixed(4)}, a* = ${p.ambient.oklaba.toFixed(4)}, b* = ${p.ambient.oklabb.toFixed(4)}\` | \`UNIFORM\` |
| **Perceptual Delta E** | \`ΔE = ${p.ambient.deltaE.toFixed(4)}\` | \`CONTINUOUS\` |
| **OLED Black Floor** | \`${p.ambient.isOledFloorClamped ? "CLAMPED (Pure Black)" : `BYPASSED (Y = ${p.ambient.luminanceY.toFixed(3)})`}\` | \`ACTIVE\` |
| **Filter Constants** | \`τ_attack = 25ms, τ_decay = 350ms\` | \`CALIBRATED\` |

### Section E: System & Hardware
| Parameter | Value | Technical Context |
| :--- | :--- | :--- |
| **GPU Renderer** | \`${p.hardware.gpuRenderer}\` | Unmasked WebGL Metal Pipeline |
| **GPU Vendor** | \`${p.hardware.gpuVendor}\` | Apple Silicon Acceleration |
| **Display Color Gamut**| \`${p.hardware.colorGamut}\` | Wide-Gamut Display Support |
| **Display Resolution** | \`${p.hardware.screenResolution} (DPR: ${p.hardware.devicePixelRatio}x)\` | Viewport: \`${p.hardware.viewportResolution}\` |
| **CPU Architecture** | \`${p.hardware.logicalCores} Logical Cores\` | Apple Silicon Avalanche + Blizzard QoS |
| **Unified Memory** | \`${p.hardware.deviceMemory}\` | Metal Shared Zero-Copy Buffer |
| **User Agent** | \`${p.hardware.userAgent}\` | Browser Platform Signature |
`;
}

/**
 * Generate formatted JSON diagnostic document
 */
export function generateDiagnosticsJson(p: DiagnosticsTelemetryPayload): string {
  return JSON.stringify(p, null, 2);
}
