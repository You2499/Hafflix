import { describe, expect, it } from "vitest";

function getCompletionTriggerTime(
  creditsStart: number | null | undefined,
  postCreditStingers: Array<{ start: number; end?: number }> | null | undefined,
): number | null {
  const validStingers = (postCreditStingers ?? [])
    .filter((s) => typeof s.start === "number" && Number.isFinite(s.start) && s.start >= 0)
    .sort((a, b) => a.start - b.start);
  const lastStinger = validStingers.length > 0 ? validStingers[validStingers.length - 1] : null;
  const lastStingerEnd = lastStinger ? (lastStinger.end ?? (lastStinger.start + 30)) : null;

  if (lastStingerEnd !== null) {
    return lastStingerEnd;
  }
  if (typeof creditsStart === "number" && Number.isFinite(creditsStart) && creditsStart > 0) {
    return creditsStart;
  }
  return null;
}

describe("PostPlaybackOutro logic", () => {
  it("determines completion trigger after the last stinger end for movies with stingers", () => {
    const creditsStart = 8040;
    const postCreditStingers = [
      { start: 8100, end: 8150 },
      { start: 8662, end: 8694 },
    ];

    const triggerTime = getCompletionTriggerTime(creditsStart, postCreditStingers);
    expect(triggerTime).toBe(8694);

    // Before last stinger ends: not complete
    expect(8690 >= triggerTime!).toBe(false);

    // At or after last stinger ends: complete!
    expect(8694 >= triggerTime!).toBe(true);
    expect(8700 >= triggerTime!).toBe(true);
  });

  it("triggers directly at creditsStart for movies that do NOT have stingers", () => {
    const creditsStart = 7200;
    const postCreditStingers: Array<{ start: number; end?: number }> = [];

    const triggerTime = getCompletionTriggerTime(creditsStart, postCreditStingers);
    expect(triggerTime).toBe(7200);

    // Before credits: not complete
    expect(7190 >= triggerTime!).toBe(false);

    // As soon as creditsStart hits: triggers outro immediately!
    expect(7200 >= triggerTime!).toBe(true);
    expect(7205 >= triggerTime!).toBe(true);
  });

  it("handles fallback to default stinger duration if stinger end is omitted", () => {
    const postCreditStingers: Array<{ start: number; end?: number }> = [{ start: 8000 }];
    const triggerTime = getCompletionTriggerTime(7800, postCreditStingers);
    expect(triggerTime).toBe(8030);
  });

  it("falls back to natural video end when neither stingers nor creditsStart exist", () => {
    const triggerTime = getCompletionTriggerTime(null, []);
    expect(triggerTime).toBeNull();
  });
});
