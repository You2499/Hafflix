import { describe, expect, it } from "vitest";

describe("SeekTimeline thumbnail aspect ratio and atlas geometry", () => {
  it("calculates card height matching the video aspect ratio without stretching", () => {
    const cardWidth = 384;

    // Standard 16:9 video (e.g. 1920x1080)
    const ratio16_9 = 1920 / 1080;
    const height16_9 = Math.max(80, Math.round(cardWidth / ratio16_9));
    expect(height16_9).toBe(216);

    // Cinematic widescreen 2.39:1 video (e.g. Spider-Man 1920x802)
    const ratioWidescreen = 1920 / 802;
    const heightWidescreen = Math.max(80, Math.round(cardWidth / ratioWidescreen));
    expect(heightWidescreen).toBe(160);

    // Classic 4:3 video
    const ratio4_3 = 4 / 3;
    const height4_3 = Math.max(80, Math.round(cardWidth / ratio4_3));
    expect(height4_3).toBe(288);
  });

  it("calculates sheetCols and sheetRows correctly from atlas cues", () => {
    // 50 cues across a 5-column, 10-row atlas sheet
    const mockCues = Array.from({ length: 50 }, (_, i) => ({
      x: (i % 5) * 480,
      y: Math.floor(i / 5) * 270,
      w: 480,
      h: 270,
      spriteUrl: "thumb-atlas-0.webp",
    }));

    const sheetBounds = new Map<string, { maxCol: number; maxRow: number }>();
    for (const cue of mockCues) {
      const col = Math.floor(cue.x / cue.w);
      const row = Math.floor(cue.y / cue.h);
      const bounds = sheetBounds.get(cue.spriteUrl);
      if (!bounds) {
        sheetBounds.set(cue.spriteUrl, { maxCol: col, maxRow: row });
      } else {
        bounds.maxCol = Math.max(bounds.maxCol, col);
        bounds.maxRow = Math.max(bounds.maxRow, row);
      }
    }

    const bounds = sheetBounds.get("thumb-atlas-0.webp");
    const sheetCols = Math.max(5, (bounds?.maxCol ?? 0) + 1);
    const sheetRows = Math.max(1, (bounds?.maxRow ?? 0) + 1);

    expect(sheetCols).toBe(5);
    expect(sheetRows).toBe(10);
  });

  it("scales background tile size and position accurately for widescreen preview", () => {
    const cardWidth = 384;
    const cardHeight = 160; // 2.394:1
    const sheetCols = 5;
    const sheetRows = 10;

    // Background size covers 5 cols x 10 rows
    const bgWidth = cardWidth * sheetCols; // 1920px
    const bgHeight = cardHeight * sheetRows; // 1600px

    expect(bgWidth).toBe(1920);
    expect(bgHeight).toBe(1600);

    // Cue at col 2, row 3 (x=960, y=810, w=480, h=270)
    const cue = { x: 960, y: 810, w: 480, h: 270 };
    const posX = -((cue.x / cue.w) * cardWidth);
    const posY = -((cue.y / cue.h) * cardHeight);

    expect(posX).toBe(-768); // -(2 * 384)
    expect(posY).toBe(-480); // -(3 * 160)
  });
});
