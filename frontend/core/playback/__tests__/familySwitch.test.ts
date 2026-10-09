import { describe, expect, it } from "vitest";

import type { MediaFamily } from "../../../types/v3";
import { decideFamilySwitch } from "../familySwitch";

const ORDERED: MediaFamily[] = ["hevc-hdr10", "hevc-sdr", "h264-sdr"];

function base(over: Partial<Parameters<typeof decideFamilySwitch>[0]> = {}) {
  return {
    current: "hevc-sdr" as MediaFamily,
    orderedAvailable: ORDERED,
    forwardBufferS: 8,
    ...over,
  };
}

describe("decideFamilySwitch", () => {
  it("stays put in the dead zone", () => {
    expect(decideFamilySwitch(base({ forwardBufferS: 12 }))).toBeNull();
    expect(decideFamilySwitch(base({ forwardBufferS: 14 }))).toBeNull();
    expect(decideFamilySwitch(base({ forwardBufferS: 16 }))).toBeNull();
  });

  it("returns null without a buffer reading", () => {
    expect(decideFamilySwitch(base({ forwardBufferS: null }))).toBeNull();
    expect(decideFamilySwitch(base({ forwardBufferS: NaN }))).toBeNull();
  });

  it("steps down on thin buffer, no streaks, no throughput", () => {
    expect(decideFamilySwitch(base({ forwardBufferS: 11.9 }))).toBe("h264-sdr");
    expect(decideFamilySwitch(base({ forwardBufferS: 2 }))).toBe("h264-sdr");
  });

  it("does not step down off the cheapest family", () => {
    expect(decideFamilySwitch(base({ current: "h264-sdr", forwardBufferS: 0 }))).toBeNull();
  });

  it("steps up on fat buffer", () => {
    expect(decideFamilySwitch(base({ forwardBufferS: 16.1 }))).toBe("hevc-hdr10");
    expect(decideFamilySwitch(base({ forwardBufferS: 30 }))).toBe("hevc-hdr10");
  });

  it("does not step up off the richest family", () => {
    expect(decideFamilySwitch(base({ current: "hevc-hdr10", forwardBufferS: 40 }))).toBeNull();
  });

  it("returns null for an unknown current family", () => {
    expect(decideFamilySwitch(base({ current: "av1-sdr" as MediaFamily }))).toBeNull();
  });

  it("returns null when only a single family or no families are available", () => {
    expect(decideFamilySwitch(base({ orderedAvailable: ["hevc-sdr"] }))).toBeNull();
    expect(decideFamilySwitch(base({ orderedAvailable: [] }))).toBeNull();
  });
});
