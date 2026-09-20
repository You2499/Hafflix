import type { BrowserCapability } from "@/types/v3";

const H264_CONTAINER = 'video/mp4; codecs="avc1.640028,mp4a.40.2"';
const HEVC_CONTAINER = 'video/mp4; codecs="hvc1.2.4.L153.B0,mp4a.40.2"';

const VIDEO_H264 = 'video/mp4; codecs="avc1.640028"';
const VIDEO_HEVC = 'video/mp4; codecs="hvc1.2.4.L153.B0"';
const VIDEO_DV_P5_DVH1 = 'video/mp4; codecs="dvh1.05.06"';
const VIDEO_DV_P5_DVHE = 'video/mp4; codecs="dvhe.05.06"';
const VIDEO_DV_P8_DVH1 = 'video/mp4; codecs="dvh1.08.06"';
const VIDEO_DV_P8_DVHE = 'video/mp4; codecs="dvhe.08.06"';

type MediaDecodingInfo = {
  supported?: boolean;
  powerEfficient?: boolean;
};

type MediaCapabilitiesLike = {
  decodingInfo?: (
    configuration: MediaDecodingConfiguration,
  ) => Promise<MediaDecodingInfo>;
};

type MediaDecodingConfiguration = {
  type: "file" | "media-source";
  video: {
    contentType: string;
    width: number;
    height: number;
    bitrate: number;
    framerate: number;
  };
};

function mediaCapabilities(): MediaCapabilitiesLike | null {
  if (typeof navigator === "undefined") return null;
  return (
    navigator as Navigator & { mediaCapabilities?: MediaCapabilitiesLike }
  ).mediaCapabilities ?? null;
}

function isMimeCandidateSupported(contentType: string): boolean {
  if (typeof document === "undefined") return false;
  // Chromium MSE engines do not support Dolby Vision Profile 5/8 and log a C++ MIME parse error
  if (
    (contentType.includes("dvh1") || contentType.includes("dvhe")) &&
    typeof navigator !== "undefined" &&
    /Chrome|Chromium|CriOS/i.test(navigator.userAgent) &&
    !/Edg/i.test(navigator.userAgent)
  ) {
    return false;
  }
  try {
    const probeVideo = document.createElement("video");
    if (probeVideo.canPlayType(contentType) !== "") return true;
  } catch {
    // continue to MSE check
  }
  if (
    typeof window !== "undefined" &&
    "MediaSource" in window &&
    typeof MediaSource.isTypeSupported === "function"
  ) {
    try {
      return MediaSource.isTypeSupported(contentType);
    } catch {
      return false;
    }
  }
  return false;
}

async function decodeSupported(
  type: "file" | "media-source",
  contentType: string,
  width = 1920,
  height = 1080,
): Promise<boolean> {
  if (!isMimeCandidateSupported(contentType)) return false;
  const media = mediaCapabilities();
  if (!media?.decodingInfo) return false;
  try {
    const result = await media.decodingInfo({
      type,
      video: {
        contentType,
        width,
        height,
        bitrate: 8_000_000,
        framerate: 30,
      },
    });
    return result.supported === true;
  } catch {
    return false;
  }
}

export const CapabilityProbe = {
  detect(video: HTMLVideoElement): BrowserCapability {
    const nativeHls = video.canPlayType("application/vnd.apple.mpegurl") !== "";
    const mse = typeof window !== "undefined" && "MediaSource" in window;
    const h264 =
      video.canPlayType(H264_CONTAINER) !== "" ||
      video.canPlayType(VIDEO_H264) !== "" ||
      (mse &&
        typeof MediaSource.isTypeSupported === "function" &&
        (MediaSource.isTypeSupported(H264_CONTAINER) || MediaSource.isTypeSupported(VIDEO_H264)));
    const hevc =
      video.canPlayType(HEVC_CONTAINER) !== "" ||
      video.canPlayType(VIDEO_HEVC) !== "" ||
      (mse &&
        typeof MediaSource.isTypeSupported === "function" &&
        (MediaSource.isTypeSupported(HEVC_CONTAINER) || MediaSource.isTypeSupported(VIDEO_HEVC)));
    const hdr =
      typeof window !== "undefined" &&
      window.matchMedia("(dynamic-range: high)").matches;
    return {
      nativeHls,
      mse,
      h264,
      hevc,
      hdr,
      dolbyVisionP5: false,
      dolbyVisionP8: false,
      maxWidth: null,
      maxHeight: null,
      modeLabel: nativeHls ? "Native HLS" : "MSE / hls.js",
    };
  },

  async qualify(video: HTMLVideoElement): Promise<BrowserCapability> {
    const base = CapabilityProbe.detect(video);
    const probeType = base.nativeHls ? "file" : "media-source";

    // Probe Dolby Vision MIME profiles directly — never gated on the HEVC
    // flag, so a DV-capable stack missed by the two HEVC MIME strings is
    // still discovered. No synthetic fallback: DV is reported ONLY on a
    // passing decode check (a previous "hevc && hdr ⇒ P8" shortcut served
    // DV to non-DV decoders).
    const [p5, p8] = await Promise.all([
      decodeSupported(probeType, VIDEO_DV_P5_DVH1, 3840, 2160).then(
        (ok) => ok || decodeSupported(probeType, VIDEO_DV_P5_DVHE, 3840, 2160),
      ),
      decodeSupported(probeType, VIDEO_DV_P8_DVH1, 3840, 2160).then(
        (ok) => ok || decodeSupported(probeType, VIDEO_DV_P8_DVHE, 3840, 2160),
      ),
    ]);

    const probe4k = base.hevc
      ? await decodeSupported(probeType, VIDEO_HEVC, 3840, 2160)
      : false;
    // A DV-capable 4K decode also qualifies the 4K cap even where the
    // plain-HEVC probe string missed.
    const qualified4k = probe4k || p5 || p8;

    return {
      ...base,
      dolbyVisionP5: p5,
      dolbyVisionP8: p8,
      maxWidth: qualified4k ? 3840 : base.h264 ? 1920 : null,
      maxHeight: qualified4k ? 2160 : base.h264 ? 1080 : null,
    };
  },
};
