import { describe, expect, it } from "vitest";

import { matchVariant, parseMasterPlaylist } from "../playlist";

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
