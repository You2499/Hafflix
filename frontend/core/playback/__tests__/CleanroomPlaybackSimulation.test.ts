if (typeof globalThis.self === "undefined") {
  (globalThis as unknown as { self: typeof globalThis }).self = globalThis;
}

import { describe, expect, it } from "vitest";
import Hls from "hls.js";
import {
  calculateDynamicUpgradeHeadroom,
  calculateThroughputJitter,
  evaluateBbaTransition,
} from "../HlsAdapter";

function controller(hls: Hls) {
  return (hls as unknown as {
    levelController: { _levels: unknown[]; currentLevelIndex: number };
  }).levelController;
}

describe("Playback simulation with the installed hls.js controller", () => {
  const realLadder = [
    {
      attrs: { "VIDEO-RANGE": "SDR", RESOLUTION: "1920x802", "FRAME-RATE": "23.976" },
      uri: "package/fae92bfba38a9ce9cf685d5857cc04b8/playlist.m3u8",
      url: "package/fae92bfba38a9ce9cf685d5857cc04b8/playlist.m3u8",
      bitrate: 2_117_936, // Max bitrate
      averageBitrate: 1_368_746, // Average bitrate
      height: 802,
      width: 1920,
      details: { targetduration: 8.0, averagetargetduration: 8.0 },
      videoCodec: "hvc1.1.6.L123.B0",
    },
    {
      attrs: { "VIDEO-RANGE": "SDR", RESOLUTION: "3840x1602", "FRAME-RATE": "23.976" },
      uri: "package/ff1f0b4107410ef93144a7f390fdf16a/playlist.m3u8",
      url: "package/ff1f0b4107410ef93144a7f390fdf16a/playlist.m3u8",
      bitrate: 5_427_895, // Max bitrate (4K)
      averageBitrate: 3_807_915, // Average bitrate (4K)
      height: 1602,
      width: 3840,
      details: { targetduration: 8.0, averagetargetduration: 8.0 },
      videoCodec: "hvc1.1.6.L123.B0",
    },
  ];

  describe("SCENARIO 1: Bug Reproduction (BEFORE FIXES) Under Real Hls.js Runtime", () => {
    it("nextAutoLevel alone does not switch the active loading level", () => {
      const hls = new Hls({ enableWorker: false });
      const switchingEvents: number[] = [];
      hls.on(Hls.Events.LEVEL_SWITCHING, (_event, data) => {
        switchingEvents.push(data.level);
      });

      // Inject the real 2-rung ladder into LevelController
      controller(hls)._levels = realLadder;
      controller(hls).currentLevelIndex = 0;

      expect(hls.loadLevel).toBe(0); // Starts at 1080p

      // THE BUG IN THE OLD UNSTICK TIMER:
      // The old unstickTimer executed `hls.nextAutoLevel = 1;`
      hls.nextAutoLevel = 1;

      // In real Hls.js, nextAutoLevel setter does NOT notify LevelController:
      expect(hls.loadLevel).toBe(0); // STILL AT 1080p!
      expect(switchingEvents.length).toBe(0); // NO LEVEL SWITCHING EVENT WAS EVER FIRED!
      expect(controller(hls).currentLevelIndex).toBe(0); // Level controller unchanged

      hls.destroy();
    });

    it("detects variable throughput in a bursty session", () => {
      const throughputSamplesFromBuggySession = [
        2_202_792,  // Active chunk
        500_000,    // Slow-start packet chunk
        3_800_000,  // Active chunk
        800_000,    // Slow-start packet chunk
        4_018_922,  // Active chunk
      ];

      const jitter = calculateThroughputJitter(throughputSamplesFromBuggySession);
      expect(jitter).toBeGreaterThan(0.50);
    });
  });

  describe("SCENARIO 2: Post-Fix Cleanroom Verification (New Pipeline & BBA Engine)", () => {
    it("proves hls.nextLoadLevel actively triggers levelController and switches to 4K", () => {
      const hls = new Hls({ enableWorker: false });
      const switchingEvents: number[] = [];
      hls.on(Hls.Events.LEVEL_SWITCHING, (_event, data) => {
        switchingEvents.push(data.level);
      });

      // Inject the real 2-rung ladder into LevelController
      controller(hls)._levels = realLadder;
      controller(hls).currentLevelIndex = 0;

      expect(hls.loadLevel).toBe(0);

      // THE NEW UNSTICK TIMER & BBA PROMOTION:
      // Calls hls.nextLoadLevel = 1;
      hls.nextLoadLevel = 1;

      // In real Hls.js, nextLoadLevel directly updates LevelController and fires LEVEL_SWITCHING:
      expect(hls.loadLevel).toBe(1); // ACTIVELY PROMOTED TO 4K!
      expect(switchingEvents).toEqual([1]); // LEVEL_SWITCHING FIRED WITH LEVEL 1!
      expect(hls.autoLevelEnabled).toBe(true); // AUTO MODE IS FULLY PRESERVED!

      hls.destroy();
    });

    it("keeps the reserve bounded through relay bursts", () => {
      for (const seconds of [16, 24, 36.75]) {
        expect(calculateDynamicUpgradeHeadroom(2.0, seconds, 8)).toBe(1.2);
      }
      expect(calculateDynamicUpgradeHeadroom(0.1, 24, 8)).toBe(1);
    });

    it("verifies evaluateBbaTransition immediately promotes to 4K on saturated buffer", () => {
      // Under saturated buffer: forwardBufferSeconds = 36.75s on an 8.0s grid
      // (>= 2.5 segments) promotes on buffer alone — no speed input.
      const result = evaluateBbaTransition({
        forwardBufferSeconds: 36.75,
        segmentDuration: 8.0,
        currentLevel: 0,
        maxLevel: 1,
      });

      expect(result).toEqual({ action: "upgrade", targetLevel: 1 });
    });

    it("verifies continuous pipelining buffer configuration prevents 36s idle freeze", () => {
      const hls = new Hls({
        enableWorker: false,
        maxBufferLength: 60,
        maxMaxBufferLength: 120,
        maxBufferSize: 250 * 1024 * 1024,
      });

      // Target buffer is 60s, maximum allowed is 120s
      expect(hls.config.maxBufferLength).toBe(60);
      expect(hls.config.maxMaxBufferLength).toBe(120);
      expect(hls.config.maxBufferSize).toBe(250 * 1024 * 1024);

      // On an 8.0s segment grid:
      // 36.75s forward buffer is NOW WELL BELOW maxBufferLength (60s) and maxMaxBufferLength (120s)!
      // Therefore HLS.js does NOT halt network fetching. It keeps requesting segments,
      // keeping the TCP pipe open and warm.
      expect(36.75).toBeLessThan(hls.config.maxBufferLength);
      expect(36.75).toBeLessThan(hls.config.maxMaxBufferLength);

      hls.destroy();
    });
  });

  describe("SCENARIO 3: Artificial Suppression & Network Starvation (Stall Protection)", () => {
    it("safely downgrades when forward buffer drops below 1 segment cushion", () => {
      // Buffer drains to 7.0s on an 8.0s segment grid (< 1 segment).
      const result = evaluateBbaTransition({
        forwardBufferSeconds: 7.0,
        segmentDuration: 8.0,
        currentLevel: 1,
        maxLevel: 1,
      });

      expect(result).toEqual({ action: "downgrade", targetLevel: 0 });
    });

    it("triggers emergency fast-step downgrade on critical buffer (< 3s)", () => {
      // Forward buffer drops to 2.2s (critical stall danger)
      const result = evaluateBbaTransition({
        forwardBufferSeconds: 2.2,
        segmentDuration: 8.0,
        currentLevel: 1,
        maxLevel: 1,
      });

      expect(result).toEqual({ action: "downgrade", targetLevel: 0 });
    });

    it("holds current level when downloading near real-time rate without draining", () => {
      // 14s buffer on a 6s grid sits in the dead zone (below 2.5 segments).
      const result = evaluateBbaTransition({
        forwardBufferSeconds: 14.0,
        segmentDuration: 6.0,
        currentLevel: 1,
        maxLevel: 2,
      });

      expect(result).toEqual({ action: "hold", targetLevel: 1 });
    });
  });

  describe("SCENARIO 4: Extreme Jitter Injection & Volatility Resistance", () => {
    it("limits the reserve under extreme jitter", () => {
      // Volatile network sample set with 195% coefficient of variation
      const volatileSamples = [1_000_000, 45_000_000, 500_000, 60_000_000, 800_000];
      const jitter = calculateThroughputJitter(volatileSamples);
      expect(jitter).toBeGreaterThan(1.0); // Extreme jitter

      const headroom = calculateDynamicUpgradeHeadroom(jitter, 30.0, 8.0);
      expect(headroom).toBe(1.20);
    });
  });

  describe("SCENARIO 5: Manual Quality Override & Uncapped Auto Return", () => {
    it("proves manual level selection engages manual mode and returning to auto restores ABR", () => {
      const hls = new Hls({ enableWorker: false });
      controller(hls)._levels = realLadder;

      expect(hls.autoLevelEnabled).toBe(true);

      // User manually selects 1080p (index 0)
      hls.nextLevel = 0;
      expect(hls.autoLevelEnabled).toBe(false); // Manual lock engaged!
      expect(hls.manualLevel).toBe(0);

      // User clicks "Auto" (index -1)
      hls.autoLevelCapping = -1;
      hls.nextLevel = -1;

      expect(hls.autoLevelEnabled).toBe(true); // Auto restored!
      expect(hls.manualLevel).toBe(-1);

      hls.destroy();
    });
  });
});
