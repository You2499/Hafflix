import { describe, expect, it } from "vitest";
import {
  getActiveStingerCountdown,
  formatStingerCountdownText,
} from "../PostCreditStingerPill";

describe("getActiveStingerCountdown", () => {
  it("returns null before credits start", () => {
    const result = getActiveStingerCountdown(8000, 8131, [{ start: 8662, end: 8694 }]);
    expect(result).toBeNull();
  });

  it("returns null if no stingers or creditsStart is missing", () => {
    expect(getActiveStingerCountdown(8200, null, [{ start: 8662 }])).toBeNull();
    expect(getActiveStingerCountdown(8200, 8100, [])).toBeNull();
    expect(getActiveStingerCountdown(8200, 8100, null)).toBeNull();
  });

  it("calculates countdown and draining progress for single stinger (Spider-Man case)", () => {
    const creditsStart = 8131;
    const stingers = [{ start: 8662, end: 8694 }];

    // At exact credits start: full progress (1.0)
    const atStart = getActiveStingerCountdown(creditsStart, creditsStart, stingers);
    expect(atStart).not.toBeNull();
    expect(atStart?.number).toBe(1);
    expect(atStart?.remainingSeconds).toBe(531);
    expect(atStart?.progress).toBeCloseTo(1.0, 3);

    // Halfway through credits
    const halfway = getActiveStingerCountdown(8131 + 265.5, creditsStart, stingers);
    expect(halfway).not.toBeNull();
    expect(halfway?.number).toBe(1);
    expect(halfway?.remainingSeconds).toBe(266);
    expect(halfway?.progress).toBeCloseTo(0.5, 2);

    // Right before stinger hits
    const rightBefore = getActiveStingerCountdown(8661, creditsStart, stingers);
    expect(rightBefore).not.toBeNull();
    expect(rightBefore?.number).toBe(1);
    expect(rightBefore?.remainingSeconds).toBe(1);
    expect(rightBefore?.progress).toBeLessThan(0.01);
    expect(rightBefore?.progress).toBeGreaterThan(0);

    // During stinger scene: pill is hidden!
    const duringScene = getActiveStingerCountdown(8670, creditsStart, stingers);
    expect(duringScene).toBeNull();

    // After stinger scene finishes: pill is hidden!
    const afterScene = getActiveStingerCountdown(8695, creditsStart, stingers);
    expect(afterScene).toBeNull();
  });

  it("handles multiple stingers correctly across chronological windows", () => {
    const creditsStart = 8000;
    const stingers = [
      { start: 8100, end: 8150 }, // Scene 1
      { start: 8300, end: 8350 }, // Scene 2
    ];

    // 1. Before Scene 1
    const scene1 = getActiveStingerCountdown(8020, creditsStart, stingers);
    expect(scene1).not.toBeNull();
    expect(scene1?.number).toBe(1);
    expect(scene1?.remainingSeconds).toBe(80);
    expect(scene1?.progress).toBeCloseTo(0.8, 2);

    // 2. During Scene 1: hidden
    expect(getActiveStingerCountdown(8125, creditsStart, stingers)).toBeNull();

    // 3. Between Scene 1 and Scene 2: replaces with Scene 2 pill!
    const scene2 = getActiveStingerCountdown(8200, creditsStart, stingers);
    expect(scene2).not.toBeNull();
    expect(scene2?.number).toBe(2);
    // Window: 8150 to 8300 = 150s span. Remaining: 8300 - 8200 = 100s. Progress: 100/150 = 0.667
    expect(scene2?.remainingSeconds).toBe(100);
    expect(scene2?.progress).toBeCloseTo(0.667, 2);

    // 4. During Scene 2: hidden
    expect(getActiveStingerCountdown(8325, creditsStart, stingers)).toBeNull();

    // 5. After Scene 2: hidden
    expect(getActiveStingerCountdown(8400, creditsStart, stingers)).toBeNull();
  });
});

describe("formatStingerCountdownText", () => {
  it("formats first stinger with seconds under 1 minute", () => {
    expect(formatStingerCountdownText(45, 1)).toBe(
      "There is a post credit scene in 45s",
    );
    expect(formatStingerCountdownText(5, 1)).toBe(
      "There is a post credit scene in 5s",
    );
    expect(formatStingerCountdownText(0, 1)).toBe(
      "There is a post credit scene in 0s",
    );
  });

  it("formats first stinger with minutes and padded seconds (xmin : xxs)", () => {
    expect(formatStingerCountdownText(525, 1)).toBe(
      "There is a post credit scene in 8min : 45s",
    );
    expect(formatStingerCountdownText(65, 1)).toBe(
      "There is a post credit scene in 1min : 05s",
    );
    expect(formatStingerCountdownText(60, 1)).toBe(
      "There is a post credit scene in 1min : 00s",
    );
  });

  it("formats subsequent stingers with 'There is another post credit scene in'", () => {
    expect(formatStingerCountdownText(30, 2)).toBe(
      "There is another post credit scene in 30s",
    );
    expect(formatStingerCountdownText(135, 2)).toBe(
      "There is another post credit scene in 2min : 15s",
    );
    expect(formatStingerCountdownText(120, 3)).toBe(
      "There is another post credit scene in 2min : 00s",
    );
  });
});
