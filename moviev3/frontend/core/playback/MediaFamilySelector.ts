import type { BrowserCapability, MediaFamily } from "@/types/v3";

const PREFERENCE: MediaFamily[] = [
  "dolby-vision-p5",
  "dolby-vision-p8",
  "hevc-hdr10",
  "hevc-hlg",
  "hevc-sdr",
  "h264-sdr",
];

export function selectMediaFamily(
  capabilities: BrowserCapability,
  available: readonly MediaFamily[],
): MediaFamily | null {
  const isHDR = capabilities.hdr;

  const match =
    PREFERENCE.find((family) => {
      if (!available.includes(family)) return false;

      // Dolby Vision & HDR10 require BOTH decoder capability AND an HDR display (dynamic-range: high)
      // to prevent washed-out tone mapping on standard 250-300 nit 8-bit SDR sRGB displays
      if (family === "dolby-vision-p5") {
        return capabilities.dolbyVisionP5 && isHDR;
      }
      if (family === "dolby-vision-p8") {
        return capabilities.dolbyVisionP8 && isHDR;
      }
      if (family === "hevc-hdr10" || family === "hevc-hlg") {
        return capabilities.hevc && isHDR;
      }
      if (family === "hevc-sdr") {
        return capabilities.hevc;
      }
      return capabilities.h264;
    }) ?? null;

  if (match) return match;

  // Last resort: capability probes have false negatives (private-mode
  // MediaCapabilities, unusual MSE builds). If an h264-sdr family exists
  // and any transport can carry it, attempt it rather than failing closed —
  // h264 baseline decodes virtually everywhere.
  if (
    available.includes("h264-sdr") &&
    (capabilities.nativeHls || capabilities.mse)
  ) {
    return "h264-sdr";
  }
  return null;
}
