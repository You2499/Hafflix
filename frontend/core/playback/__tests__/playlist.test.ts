import { describe, expect, it, vi } from "vitest";

import { estimateResourceBandwidthBps, matchVariant, parseMasterPlaylist } from "../playlist";

const MASTER = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=1600000,RESOLUTION=854x480,CODECS="avc1.64001F,mp4a.40.2",FRAME-RATE=23.976,VIDEO-RANGE=SDR
480p/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5800000,AVERAGE-BANDWIDTH=4200000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2",FRAME-RATE=23.976,VIDEO-RANGE=SDR
1080p/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=16000000,RESOLUTION=3840x2080,CODECS="avc1.640032,mp4a.40.2",FRAME-RATE=23.976,VIDEO-RANGE=PQ,SUPPLEMENTAL-CODECS="dvh1.08.07"
4k/index.m3u8
`;

describe("parseMasterPlaylist", () => {
  it("extracts ranked variants from a master playlist", () => {
    const variants = parseMasterPlaylist(MASTER, "https://cinema.test/media/master.m3u8");
    expect(variants).toHaveLength(3);
    expect(variants[0].height).toBe(480);
    expect(variants[2].uri).toBe("https://cinema.test/media/4k/index.m3u8");
    expect(variants[2].videoRange).toBe("PQ");
    expect(variants[2].supplementalCodecs).toBe("dvh1.08.07");
    expect(matchVariant(variants, 1920, 1080)?.height).toBe(1080);
  });
});

it("uses a recent media median and discards cache, init and small requests", () => {
  const entry = (bytes: number) => ({
    name: "https://cinema.test/video/seg.m4s?v=2",
    transferSize: bytes + 100,
    encodedBodySize: bytes,
    responseStart: 40_000,
    responseEnd: 41_000,
  });
  const clear = vi.fn();
  vi.stubGlobal("performance", {
    now: () => 42_000,
    getEntriesByType: () => [
      entry(1_000_000), entry(2_000_000), entry(90_000_000),
      { ...entry(4_000_000), transferSize: 0 },
      { ...entry(4_000_000), name: "/video/init.mp4" },
      { ...entry(4_000_000), responseStart: 5000, responseEnd: 6000 },
      entry(10_000),
    ],
    clearResourceTimings: clear,
  });
  try {
    expect(estimateResourceBandwidthBps()).toBe(16_000_000);
    expect(clear).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
