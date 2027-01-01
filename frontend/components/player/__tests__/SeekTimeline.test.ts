import { describe, expect, it } from "vitest";
import { parsePreviews, previewGeometry } from "../previewGeometry";

function cue(x = 0, y = 0, w = 480, h = 270) {
  return "00:00:00.000 --> 00:00:03.000\nsheet.webp?v=7#xywh=" + [x, y, w, h].join(",");
}

describe("Seek preview geometry", () => {
  it("uses the active picture for letterboxed video and preserves versioned URLs", () => {
    const [c] = parsePreviews("WEBVTT\n\nNOTE preview-crop=0,35,0,34\n\n" + cue(960, 810), "/t/thumbs.vtt?v=5");
    expect(c.spriteUrl).toBe("/t/sheet.webp?v=7");
    const box = previewGeometry(c, 16 / 9, 1000, 530);
    expect(box.width).toBe(384);
    expect(box.height).toBeCloseTo(160.8);
    expect(box.backgroundPosition.split(" ").map(parseFloat)[0]).toBeCloseTo(-768);
    expect(box.backgroundPosition.split(" ").map(parseFloat)[1]).toBeCloseTo(-676);
    expect(box.backgroundSize.split(" ").map(parseFloat)[1]).toBeCloseTo(864);
  });

  it("preserves the actual shape of full frames and legacy stretched tiles", () => {
    const [legacy] = parsePreviews(cue(), "/t/thumbs.vtt");
    for (const ratio of [16 / 9, 4 / 3, 2.39, 9 / 16, 1]) {
      const box = previewGeometry(legacy, ratio, 860, 310);
      expect(box.width / box.height).toBeCloseTo(ratio);
      expect(box.height).toBeLessThanOrEqual(310);
    }
    const [native] = parsePreviews(cue(0, 0, 480, 202), "index.vtt");
    expect(previewGeometry(native, null, 910, 500).height).toBeCloseTo(161.6);
  });

  it("resets on full-frame scenes and handles partial sheets and narrow tracks", () => {
    const list = ["WEBVTT", "NOTE preview-grid=3,480,270", "NOTE preview-crop=60,0,60,0",
      cue(), cue(480), "NOTE preview-crop=0,0,0,0", cue(0, 270)];
    const [a, b, c] = parsePreviews(list.join("\r\n\r\n"), "/thumbs.vtt");
    expect([a.sheetCols, a.sheetRows]).toEqual([3, 2]);
    expect(previewGeometry(a, 16 / 9, 160, 450).height).toBeCloseTo(120);
    expect(previewGeometry(b, 16 / 9, 160, 450).width).toBe(160);
    expect(previewGeometry(c, 16 / 9, 160, 450).height).toBeCloseTo(90);
  });

  it("ignores invalid crops and empty tile sizes", () => {
    expect(parsePreviews(cue(0, 0, 0, 0), "t.vtt")).toHaveLength(0);
    const [c] = parsePreviews("NOTE preview-crop=480,0,0,0\n\n" + cue(), "t.vtt");
    expect(c.crop).toEqual([0, 0, 0, 0]);
  });
});
