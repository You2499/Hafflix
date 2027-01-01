import { expect, it, vi } from "vitest";
import { CapabilityProbe } from "../CapabilityProbe";
import { selectMediaFamily } from "../MediaFamilySelector";

it("routes Firefox by smooth codec support and withholds unverified HDR", async () => {
  const video = {
    canPlayType: (mime: string) => mime.startsWith("video/mp4") ? "probably" : "",
  } as HTMLVideoElement;
  let smoothHevc = false;
  const decodingInfo = vi.fn(async ({ type, video }: MediaDecodingConfiguration) => {
    const mime = video?.contentType ?? "";
    return {
      supported: type === "media-source" && /avc1|hvc1/.test(mime),
      smooth: !mime.includes("hvc1") || smoothHevc || (video?.width ?? 0) <= 1920,
    };
  });
  vi.stubGlobal("document", { createElement: () => video });
  vi.stubGlobal("navigator", { userAgent: "Firefox/140", mediaCapabilities: { decodingInfo } });
  vi.stubGlobal("window", { MediaSource: {}, matchMedia: () => ({ matches: true }) });
  try {
    const caps = await CapabilityProbe.qualifyWithBudget(video);
    expect(caps.h2644k).toBe(true);
    expect(caps.hevc4k).toBe(false);
    expect(caps.maxHeight).toBe(2160);
    expect(selectMediaFamily(caps, ["hevc-sdr", "h264-sdr"])).toBe("hevc-sdr");
    expect(selectMediaFamily(caps, ["hevc-sdr", "h264-sdr"], [], {
      "h264-sdr": [1920, 3840],
    })).toBe("h264-sdr");
    smoothHevc = true;
    const qualified = await CapabilityProbe.qualify(video);
    expect(selectMediaFamily(qualified, ["hevc-hdr10", "hevc-sdr", "h264-sdr"])).toBe("hevc-sdr");
  } finally {
    vi.unstubAllGlobals();
  }
});
