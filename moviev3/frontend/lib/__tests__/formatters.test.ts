import { describe, expect, it } from "vitest";

import {
  formatBitrate,
  formatBytes,
  formatDuration,
  formatFps,
  formatPercent,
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
});
