import { describe, expect, it } from "vitest";

import type { BrowserCapability, MediaFamily } from "../../../types/v3";
import { selectMediaFamily } from "../MediaFamilySelector";

const base: BrowserCapability = {
  nativeHls: true,
  mse: true,
  h264: true,
  hevc: true,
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
});
