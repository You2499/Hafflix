import { expect, it } from "vitest";
import { sustainableIndex } from "../HlsAdapter";
import { parseMasterPlaylist } from "../playlist";
import { fitsBudget, parseBudget } from "../segmentBudget";

const state = { at: 0, buffer: 12, speed: 1, bps: 12e6, latency: 0.1, jitter: 0.05 };
const peak = [6000, 1200, 12000, 1500, 18000, 9200, 24000, 11500, 30000, 900];

it("allows a short burst only if the entire download sequence fits", () => {
  expect(fitsBudget(peak, state)).toBe(true);
  expect(fitsBudget(peak, { ...state, speed: 2 })).toBe(false);
  expect(fitsBudget(peak, { ...state, jitter: 0.6, latency: 1 })).toBe(false);
  expect(fitsBudget(peak, { ...state, at: 6, buffer: 6 })).toBe(false);
  expect(fitsBudget(peak, { ...state, at: 12, buffer: 12 })).toBe(true);
});

it("starts in UHD on a 12 Mbps connection for a quiet opening despite a 31 Mbps title peak", () => {
  const source = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080\nhd.m3u8\n' +
    '#EXT-X-STREAM-INF:BANDWIDTH=31250000,AVERAGE-BANDWIDTH=6000000,RESOLUTION=3840x2160,CODECS="hvc1"\nuhd.m3u8\n';
  const atStart = (data: string) => sustainableIndex(
    parseMasterPlaylist(source + '#VOD-BUDGET:uhd.m3u8:' + data, "/master.m3u8"), 12e6);
  expect(atStart("[6000,1200,12000,2300,18000,9000]")).toBe(1);
  expect(atStart("[6000,19000,12000,200]")).toBe(0);
  expect(atStart("missing")).toBe(0);
});

it("rejects malformed and non-monotonic budgets", () => {
  for (const text of ["null", "[0,1]", "[10,1,9,1]", "[1000,-1]", "[12]", "[5000,1e999]"]) {
    expect(parseBudget(text)).toBeUndefined();
  }
});

const nearSeek = [2992010, 3368, 2998016, 3325, 3004022, 3221, 3009986, 3438];
const seek = { at: 2996, buffer: 0, bps: 15.9e6, speed: 1, latency: 0.079, jitter: 0.15, startup: true };

it("can resume UHD at 49m56s on a stable link when only two seconds of a fragment remain", () => {
  expect(fitsBudget(nearSeek, seek)).toBe(true);
  expect(fitsBudget(nearSeek, { ...seek, speed: 2 })).toBe(false);
});

it("keeps the normal seek reserve for jitter and slow transfers", () => {
  expect(fitsBudget(nearSeek, { ...seek, jitter: 0.3 })).toBe(false);
  expect(fitsBudget(nearSeek, { ...seek, bps: 12e6 })).toBe(false);
});
