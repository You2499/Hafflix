import { describe, expect, it } from "vitest";

import type { BrowserCapability, MediaFamily } from "../../../types/v3";
import { familyDecodable, selectMediaFamily } from "../MediaFamilySelector";

const base: BrowserCapability = {
  nativeHls: true,
  mse: true,
  h264: true,
  hevc: true,
  av1: false,
  hdr: true,
  dolbyVisionP5: false,
  dolbyVisionP8: false,
  maxWidth: 3840,
  maxHeight: 2160,
  modeLabel: "Native HLS",
};

const available: MediaFamily[] = [
  "h264-sdr",
  "hevc-sdr",
  "hevc-hdr10",
  "hevc-hlg",
  "dolby-vision-p8",
  "dolby-vision-p5",
];

describe("selectMediaFamily", () => {
  it("only considers a 4K AVC preference for releases which actually contain it", () => {
    const caps = { ...base, hdr: false, h2644k: true, hevc4k: false };
    expect(selectMediaFamily(caps, available, [], { "h264-sdr": [1280,1920] })).toBe("hevc-sdr");
    expect(selectMediaFamily(caps, available, [], { "h264-sdr": [1280,1920,3840] })).toBe("h264-sdr");
    expect(selectMediaFamily({ ...caps, hevc4k: true }, available)).toBe("hevc-sdr");
    expect(selectMediaFamily(caps, available, ["h264-sdr"])).toBe("hevc-sdr");
    expect(selectMediaFamily(caps, ["h264-sdr"], ["h264-sdr"])).toBeNull();
  });

  it("prefers verified Dolby Vision when available", () => {
    expect(
      selectMediaFamily({ ...base, dolbyVisionP5: true }, available),
    ).toBe("dolby-vision-p5");
  });

  it("falls back from DV to verified HDR", () => {
    expect(
      selectMediaFamily(
        { ...base, dolbyVisionP5: false, dolbyVisionP8: false },
        available,
      ),
    ).toBe("hevc-hdr10");
  });

  it("falls back to SDR when HDR is not supported", () => {
    expect(
      selectMediaFamily({ ...base, hdr: false }, ["hevc-hdr10", "h264-sdr"]),
    ).toBe("h264-sdr");
  });

  it("does not invent support for unavailable families", () => {
    expect(
      selectMediaFamily(base, ["dolby-vision-p5", "dolby-vision-p8"]),
    ).toBeNull();
  });

  it("caps Firefox to h264-sdr despite HEVC strings", () => {
    expect(
      selectMediaFamily({ ...base, firefoxCapped: true }, available),
    ).toBe("h264-sdr");
  });

  it("withholds HDR when probes timed out (unqualified)", () => {
    expect(
      selectMediaFamily({ ...base, qualified: false }, available),
    ).toBe("hevc-sdr");
  });

  it("requires verified MSE decode, not MIME strings alone", () => {
    const mseOnly = {
      ...base,
      nativeHls: false,
      hevcVerified: false,
      hevcHdr: false,
    };
    expect(selectMediaFamily(mseOnly, available)).toBe("h264-sdr");
    expect(
      selectMediaFamily({ ...mseOnly, hevcVerified: true, hevcHdr: true }, available),
    ).toBe("hevc-hdr10");
  });

  it("never selects AV1 even where offered and proven (not accommodated)", () => {
    const withAv1: MediaFamily[] = ["h264-sdr", "hevc-sdr", "av1-sdr"];
    expect(
      selectMediaFamily({ ...base, av1: true, av1Verified: true }, withAv1),
    ).toBe("hevc-sdr");
    expect(
      selectMediaFamily(
        { ...base, nativeHls: false, av1: true, av1Verified: false },
        withAv1,
      ),
    ).toBe("h264-sdr");
  });

  it("serves HEVC-HDR10 even when AV1-HDR10 is offered and proven", () => {
    const hdrAv1: MediaFamily[] = ["h264-sdr", "hevc-hdr10", "av1-hdr10"];
    expect(
      selectMediaFamily(
        { ...base, nativeHls: false, av1Verified: true, hevcVerified: true, hevcHdr: true },
        hdrAv1,
      ),
    ).toBe("hevc-hdr10");
  });
});

describe("familyDecodable", () => {
  it("mirrors the initial pick: AV1 needs proof, H264 is universal", () => {
    // MSE desktop with verified AV1.
    expect(
      familyDecodable({ ...base, nativeHls: false, av1Verified: true }, "av1-sdr"),
    ).toBe(true);
    // Same stack, unverified AV1 strings alone are not enough.
    expect(
      familyDecodable({ ...base, nativeHls: false, av1: true }, "av1-sdr"),
    ).toBe(false);
    // Pre-AV1 iPhone (native HLS, no AV1 flag): only H264/HEVC decode.
    expect(
      familyDecodable({ ...base, av1: false }, "av1-sdr"),
    ).toBe(false);
    expect(
      familyDecodable({ ...base, av1: false }, "h264-sdr"),
    ).toBe(true);
    // Firefox stays HEVC-capped even with HEVC strings.
    expect(
      familyDecodable({ ...base, firefoxCapped: true }, "hevc-sdr"),
    ).toBe(false);
    // HDR needs display proof, not just a decoder.
    expect(
      familyDecodable({ ...base, hdr: false }, "av1-hdr10"),
    ).toBe(false);
  });
});
