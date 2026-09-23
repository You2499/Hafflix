import type { BrowserCapability } from "@/types/v3";

const H264_CONTAINER = 'video/mp4; codecs="avc1.640028,mp4a.40.2"';
const HEVC_CONTAINER = 'video/mp4; codecs="hvc1.2.4.L153.B0,mp4a.40.2"';

const VIDEO_H264 = 'video/mp4; codecs="avc1.640028"';
const VIDEO_HEVC = 'video/mp4; codecs="hvc1.2.4.L153.B0"';
const VIDEO_AV1 = 'video/mp4; codecs="av01.0.05M.08"';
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
    transferFunction?: "srgb" | "pq" | "hlg";
    colorGamut?: "srgb" | "p3" | "rec2020";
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
  // Chromium MSE engines do not support Dolby Vision Profile 5/8 and log a C++ MIME parse error.
  // iOS browsers (CriOS/FxiOS/EdgiOS) are WebKit/Gecko with native DV
  // hardware — the blocklist must not fire there, or iOS Chrome loses DV
  // it can play natively.
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  if (
    (contentType.includes("dvh1") || contentType.includes("dvhe")) &&
    /Chrome|Chromium/i.test(ua) &&
    !/Edg|CriOS|FxiOS|EdgiOS/i.test(ua)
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
  transferFunction?: "srgb" | "pq" | "hlg",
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
        ...(transferFunction ? { transferFunction } : {}),
      },
    });
    return result.supported === true;
  } catch {
    return false;
  }
}

function isIosEngine(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  if (/iPad|iPhone|iPod/i.test(ua)) return true;
  if (/Macintosh/i.test(ua)) {
    const touchPoints =
      (navigator as Navigator & { maxTouchPoints?: number }).maxTouchPoints ?? 0;
    if (touchPoints > 1) return true;
  }
  return /CriOS|FxiOS|EdgiOS/i.test(ua);
}

function isFirefoxEngine(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  return /Firefox\//i.test(ua) && !/Seamonkey/i.test(ua);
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
    const av1 =
      video.canPlayType(VIDEO_AV1) !== "" ||
      (mse &&
        typeof MediaSource.isTypeSupported === "function" &&
        MediaSource.isTypeSupported(VIDEO_AV1));
    const hdr =
      typeof window !== "undefined" &&
      window.matchMedia("(dynamic-range: high)").matches;
    return {
      nativeHls,
      mse,
      h264,
      hevc,
      av1,
      hdr,
      dolbyVisionP5: false,
      dolbyVisionP8: false,
      maxWidth: null,
      maxHeight: null,
      modeLabel: nativeHls ? "Native HLS" : "MSE / hls.js",
      firefoxCapped: isFirefoxEngine(),
    };
  },

  async qualify(video: HTMLVideoElement): Promise<BrowserCapability> {
    const base = CapabilityProbe.detect(video);
    // Probe the path the engine will actually use: MSE stacks must prove
    // media-source decode (a "file" yes means nothing to hls.js); native
    // stacks probe file playback.
    const useMsePath =
      base.mse && !isIosEngine() && typeof window !== "undefined" && "MediaSource" in window;
    const probeType = useMsePath ? "media-source" : "file";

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

    // Verified HEVC: a media-source decode proof, not a MIME string match.
    // Pre-109 Chromium isTypeSupported lies and "maybe" never decoded
    // anything — this is what keeps HW-less Chrome off the HEVC ladder.
    const hevcVerified =
      useMsePath
        ? await decodeSupported("media-source", VIDEO_HEVC, 1920, 1080)
        : base.hevc;
    // AV1 the same way (1080p probe; 4K software decode melts weak CPUs,
    // so the flag means decode-possible, and ABR still starts sensibly).
    const av1Verified =
      useMsePath
        ? await decodeSupported("media-source", VIDEO_AV1, 1920, 1080)
        : base.av1;
    // Proven PQ decode for HDR gating: an HEVC string match says nothing
    // about transfer functions. Native Apple stacks (VideoToolbox) are
    // trusted via hevc+nativeHls; everyone else must prove pq. HLG is
    // probed separately: unlike PQ it degrades gracefully, so it gets its
    // own gate instead of sharing PQ's.
    const hevcHdr =
      useMsePath
        ? await decodeSupported("media-source", VIDEO_HEVC, 1920, 1080, "pq")
        : base.hevc;
    const hevcHlg =
      useMsePath
        ? await decodeSupported("media-source", VIDEO_HEVC, 1920, 1080, "hlg")
        : base.hevc;

    return {
      ...base,
      dolbyVisionP5: p5,
      dolbyVisionP8: p8,
      maxWidth: qualified4k ? 3840 : base.h264 ? 1920 : null,
      maxHeight: qualified4k ? 2160 : base.h264 ? 1080 : null,
      hevcHdr,
      hevcHlg,
      hevcVerified,
      av1Verified,
      firefoxCapped: isFirefoxEngine(),
      qualified: true,
    };
  },

  /**
   * qualify() with a hard budget. decodingInfo can hang indefinitely on
   * some stacks (notably iOS WebKit on certain configs) — and attach must
   * never wait forever behind it. On timeout (or rejection) fall back to
   * the synchronous detect() result: family selection degrades to
   * h264/hevc capability flags instead of wedging first frame.
   */
  async qualifyWithBudget(
    video: HTMLVideoElement,
    budgetMs: number = 2500,
  ): Promise<BrowserCapability> {
    const base = CapabilityProbe.detect(video);
    try {
      const winner = await Promise.race([
        CapabilityProbe.qualify(video),
        new Promise<null>((resolve) => {
          const schedule =
            typeof window !== "undefined" && typeof window.setTimeout === "function"
              ? window.setTimeout.bind(window)
              : setTimeout;
          schedule(() => resolve(null), budgetMs);
        }),
      ]);
      // Timeout path is explicitly marked unqualified: family selection
      // must then prefer SDR-safe instead of trusting string matches.
      if (winner) return winner;
      return { ...base, qualified: false };
    } catch {
      return { ...base, qualified: false };
    }
  },
};
