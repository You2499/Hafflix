import { describe, expect, it } from "vitest";

import {
  familyCodecHdr,
  formatBitrate,
  formatBytes,
  formatDataPerHour,
  formatDuration,
  formatFps,
  formatPercent,
  formatRenditionLabel,
  formatSpeed,
} from "../../lib/formatters";

describe("formatters", () => {
  it("formats durations across scales and guards bad input", () => {
    expect(formatDuration(null)).toBe("--");
    expect(formatDuration(undefined)).toBe("--");
    expect(formatDuration(NaN)).toBe("--");
    expect(formatDuration(-5)).toBe("--");
    expect(formatDuration(0)).toBe("0s");
    expect(formatDuration(48)).toBe("48s");
    expect(formatDuration(65)).toBe("1m 05s");
    expect(formatDuration(7545)).toBe("2h 05m 45s");
  });

  it("formats bitrates with Mbps crossover", () => {
    expect(formatBitrate(null)).toBe("--");
    expect(formatBitrate(0)).toBe("--");
    expect(formatBitrate(2564)).toBe("2,564 kbps");
    expect(formatBitrate(16000)).toBe("16.0 Mbps");
  });

  it("formats speeds, fps and percent with clamping", () => {
    expect(formatSpeed(null)).toBe("--");
    expect(formatSpeed(1.754)).toBe("1.75x");
    expect(formatSpeed("0.81x")).toBe("0.81x");
    expect(formatFps(0)).toBe("--");
    expect(formatFps(184.4)).toBe("184 fps");
    expect(formatFps(23.976)).toBe("24.0 fps");
    expect(formatPercent(-3)).toBe("0.0%");
    expect(formatPercent(142)).toBe("100.0%");
    expect(formatPercent(42.345)).toBe("42.3%");
  });

  it("formats byte sizes", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(4_700_000_000)).toBe("4.4 GB");
  });

  it("labels rendition tiers by width, never snapped heights", () => {
    expect(formatRenditionLabel(2560, 1276, "hevc", "HDR10").tierShort).toBe("1440p");
    expect(formatRenditionLabel(2560, 1276, "hevc", "HDR10").display).toBe(
      "1440p QHD · HEVC (2560x1276)"
    );
    expect(formatRenditionLabel(1920, 956, "av1", "SDR").display).toBe(
      "1080p FHD · AV1 (1920x956)"
    );
    expect(formatRenditionLabel(3840, 2080, "hevc", null).tierKey).toBe("t2160");
  });

  it("resolves dotted codec names and full display strings", () => {
    // The ladder monitor passes full display labels ("1080p FHD · H.264
    // (1920x800)"); the dot in "H.264" must still resolve to H.264 instead
    // of uppercasing the whole string.
    expect(formatRenditionLabel(1920, 800, "H.264").display).toBe(
      "1080p FHD · H.264 (1920x800)"
    );
    expect(
      formatRenditionLabel(1920, 800, "1080p FHD · H.264 (1920x800)").display
    ).toBe("1080p FHD · H.264 (1920x800)");
    expect(formatRenditionLabel(1280, 532, "720p HD · H.264 (1280x532)").display).toBe(
      "720p HD · H.264 (1280x532)"
    );
    expect(formatRenditionLabel(1920, 800, "h264").codecLabel).toBe("H.264");
    expect(formatRenditionLabel(1920, 800, "H.265").codecLabel).toBe("HEVC");
  });

  it("splits family slugs into codec and HDR tokens", () => {
    expect(familyCodecHdr("av1-hdr10")).toEqual({ codec: "av1", hdr: "HDR10" });
    expect(familyCodecHdr("av1-sdr")).toEqual({ codec: "av1", hdr: "SDR" });
    expect(familyCodecHdr("hevc-hdr10")).toEqual({ codec: "hevc", hdr: "HDR10" });
    expect(familyCodecHdr(null)).toEqual({ codec: "h264", hdr: "SDR" });
  });

  it("renders data-per-hour from measured averages", () => {
    expect(formatDataPerHour(4_392_226)).toBe("~2.0 GB/hr");
    expect(formatDataPerHour(null)).toBe("—");
    expect(formatDataPerHour(0)).toBe("—");
  });
});
