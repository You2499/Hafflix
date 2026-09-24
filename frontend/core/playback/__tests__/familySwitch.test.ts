import { describe, expect, it } from "vitest";

import type { MediaFamily } from "../../../types/v3";
import { decideFamilySwitch } from "../familySwitch";

const ORDERED: MediaFamily[] = ["hevc-hdr10", "hevc-sdr", "h264-sdr"];
const FLOORS = new Map<MediaFamily, number>([
  ["hevc-hdr10", 4_000_000],
  ["hevc-sdr", 2_000_000],
  ["h264-sdr", 800_000],
]);
const CEILINGS = new Map<MediaFamily, number>([
  ["hevc-hdr10", 12_000_000],
  ["hevc-sdr", 6_000_000],
  ["h264-sdr", 3_000_000],
]);

function base(over: Partial<Parameters<typeof decideFamilySwitch>[0]> = {}) {
  return {
    current: "hevc-sdr" as MediaFamily,
    orderedAvailable: ORDERED,
    floors: FLOORS,
    ceilings: CEILINGS,
    throughputBps: 10_000_000,
    lowStreak: 0,
    highStreak: 0,
    // Thin-but-not-starved: allows down-switches, vetoes up-switches.
    forwardBufferS: 8,
    ...over,
  };
}

describe("decideFamilySwitch", () => {
  it("stays put on healthy throughput", () => {
    expect(decideFamilySwitch(base())).toBeNull();
  });

  it("returns null without a throughput reading", () => {
    expect(decideFamilySwitch(base({ throughputBps: null }))).toBeNull();
    expect(decideFamilySwitch(base({ throughputBps: 0 }))).toBeNull();
  });

  it("steps down after a sustained low streak below the floor", () => {
    expect(decideFamilySwitch(base({ throughputBps: 1_000_000, lowStreak: 2 }))).toBeNull();
    expect(decideFamilySwitch(base({ throughputBps: 1_000_000, lowStreak: 3 }))).toBe("h264-sdr");
  });

  it("does not step down off the cheapest family", () => {
    expect(
      decideFamilySwitch(
        base({ current: "h264-sdr", throughputBps: 100_000, lowStreak: 9 }),
      ),
    ).toBeNull();
  });

  it("steps up with sustained headroom over the richer ceiling", () => {
    // hevc-hdr10 ceiling 12M * 1.4 = 16.8M needed, plus 20s+ buffer.
    expect(decideFamilySwitch(base({ throughputBps: 18_000_000, highStreak: 2, forwardBufferS: 25 }))).toBeNull();
    expect(decideFamilySwitch(base({ throughputBps: 18_000_000, highStreak: 3, forwardBufferS: 25 }))).toBe("hevc-hdr10");
  });

  it("does not step up without headroom", () => {
    expect(decideFamilySwitch(base({ throughputBps: 9_000_000, highStreak: 9, forwardBufferS: 25 }))).toBeNull();
  });

  it("vetoes down-switch on healthy buffer despite bad throughput", () => {
    expect(
      decideFamilySwitch(base({ throughputBps: 1_000_000, lowStreak: 9, forwardBufferS: 30 })),
    ).toBeNull();
  });

  it("emergency down-switch on starved buffer ignores streak", () => {
    expect(
      decideFamilySwitch(base({ throughputBps: 1_000_000, lowStreak: 0, forwardBufferS: 2 })),
    ).toBe("h264-sdr");
    expect(
      decideFamilySwitch(base({ throughputBps: 1_000_000, lowStreak: 1, forwardBufferS: 3.5 })),
    ).toBe("h264-sdr");
  });

  it("vetoes up-switch on thin buffer despite headroom", () => {
    expect(
      decideFamilySwitch(base({ throughputBps: 18_000_000, highStreak: 9, forwardBufferS: 5 })),
    ).toBeNull();
    expect(
      decideFamilySwitch(base({ throughputBps: 18_000_000, highStreak: 9, forwardBufferS: null })),
    ).toBeNull();
  });

  it("returns null for an unknown current family", () => {
    expect(decideFamilySwitch(base({ current: "av1-sdr" as MediaFamily }))).toBeNull();
  });
});
