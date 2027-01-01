import type { BrowserCapability, MediaFamily } from "@/types/v3";

export const FAMILY_PREFERENCE: readonly MediaFamily[] = [
  "dolby-vision-p5",
  "dolby-vision-p8",
  "hevc-hdr10",
  "hevc-hlg",
  "hevc-sdr",
  "h264-sdr",
  // AV1 is never planned for new titles, but legacy rows must still play:
  // kept last so an AV1-only asset resolves instead of "unavailable", and
  // demotions from AV1 step to a cheaper family instead of the richest.
  "av1-hdr10",
  "av1-sdr",
];

const PREFERENCE: MediaFamily[] = [...FAMILY_PREFERENCE];

/**
 * Can this device decode this family at all — the same gates the initial
 * pick uses, exposed so the auto-switcher and the quality menu never offer
 * (or steer into) a family the decoder can't handle. Pure trading rule:
 * unproven means no.
 */
export function familyDecodable(
  capabilities: BrowserCapability,
  family: MediaFamily,
): boolean {
  const isHDR = capabilities.hdr;
  // Unqualified probes (timeout/degraded) must prefer SDR-safe: without
  // proof we never serve HDR on strings alone.
  const hdrProven = isHDR && capabilities.qualified !== false;
  // Keep Firefox on AVC until the media-source probe has succeeded.
  const allowHevc = capabilities.hevc && !capabilities.firefoxCapped;
  // Verified HEVC for MSE stacks: a media-source decode proof, not a MIME
  // string. Native Apple stacks (VideoToolbox) are trusted via hevc flag.
  const hevcProven = capabilities.hevcVerified ?? (capabilities.nativeHls && capabilities.hevc);
  // HDR needs proven decode, not just an HEVC string: pre-109 Chromium
  // lies, and "can play HEVC" never meant "can play PQ". Native Apple
  // stacks (VideoToolbox) are trusted via hevc flag; HLG gets its own
  // gate since it degrades gracefully where PQ must not play at all.
  const hdrDecodable = capabilities.hevcHdr ?? (capabilities.nativeHls && capabilities.hevc);
  const hlgDecodable = capabilities.hevcHlg ?? (capabilities.nativeHls && capabilities.hevc);

  // Verified AV1 for MSE stacks; native Apple stacks trusted via flag.
  // (No Firefox cap here — Firefox is AV1's best citizen.)
  const av1Proven =
    capabilities.nativeHls && capabilities.av1 === true
      ? true
      : capabilities.av1Verified === true;

  // Dolby Vision & HDR10 require BOTH proven decoder capability AND an
  // HDR display (dynamic-range: high) to prevent washed-out tone
  // mapping on standard 250-300 nit 8-bit SDR sRGB displays.
  if (family === "dolby-vision-p5") {
    return capabilities.dolbyVisionP5 && hdrProven;
  }
  if (family === "dolby-vision-p8") {
    return capabilities.dolbyVisionP8 && hdrProven;
  }
  if (family === "hevc-hdr10" || family === "hevc-hlg") {
    if (!allowHevc || !hdrProven || !hevcProven) return false;
    return family === "hevc-hlg" ? hlgDecodable : hdrDecodable;
  }
  if (family === "av1-hdr10") {
    return av1Proven && hdrProven;
  }
  if (family === "av1-sdr") {
    return av1Proven;
  }
  if (family === "hevc-sdr") {
    return allowHevc && hevcProven;
  }
  return capabilities.h264;
}

export function selectMediaFamily(
  capabilities: BrowserCapability,
  available: readonly MediaFamily[],
  exclude: readonly MediaFamily[] = [],
  widths: Partial<Record<MediaFamily, number[]>> = {},
): MediaFamily | null {
  // Use the compatible 4K family when HEVC only qualified at HD.
  if (
    widths["h264-sdr"]?.some(width => width >= 3800) && capabilities.h2644k && capabilities.hevc4k === false &&
    !capabilities.dolbyVisionP5 && !capabilities.dolbyVisionP8 &&
    capabilities.h264 && available.includes("h264-sdr") && !exclude.includes("h264-sdr")
  ) {
    return "h264-sdr";
  }
  const match =
    PREFERENCE.find((family) => {
      if (!available.includes(family)) return false;
      if (exclude.includes(family)) return false;
      return familyDecodable(capabilities, family);
    }) ?? null;

  if (match) return match;

  // Last resort: capability probes have false negatives (private-mode
  // MediaCapabilities, unusual MSE builds). If an h264-sdr family exists
  // and any transport can carry it, attempt it rather than failing closed —
  // h264 baseline decodes virtually everywhere.
  if (
    available.includes("h264-sdr") &&
    !exclude.includes("h264-sdr") &&
    (capabilities.nativeHls || capabilities.mse)
  ) {
    return "h264-sdr";
  }
  return null;
}
