type Insets = [number, number, number, number];
const full: Insets = [0, 0, 0, 0];

export interface CueData {
  start: number;
  end: number;
  spriteUrl: string;
  x: number;
  y: number;
  w: number;
  h: number;
  crop: Insets;
  sheetCols: number;
  sheetRows: number;
}

function parseTime(value: string) {
  return value.trim().split(":").reduce((seconds, part) => seconds * 60 + parseFloat(part), 0);
}

// Grid coordinates always address the original WebP. Optional WebVTT notes
// describe the visible rectangle without invalidating older thumbnail readers.
export function parsePreviews(text: string, url: string): CueData[] {
  const base = url.substring(0, url.lastIndexOf("/") + 1);
  const lines = text.split(/\r?\n/);
  const cues: CueData[] = [];
  const sheets = new Map<string, { cols: number; rows: number }>();
  let columns = 5;
  let crop = full;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const grid = /^NOTE preview-grid=(\d+),\d+,\d+$/.exec(line);
    if (grid && +grid[1] > 0 && +grid[1] <= 100) columns = +grid[1];
    if (line.startsWith("NOTE preview-crop=")) {
      const margins = line.slice("NOTE preview-crop=".length).split(",").map(Number);
      crop = margins.length === 4 && margins.every(n => Number.isInteger(n) && n >= 0)
        ? margins as Insets : full;
      continue;
    }
    if (!line.includes("-->")) continue;
    const [start, end] = line.split("-->").map(parseTime);
    const [rel, coords] = (lines[++i] || "").trim().split("#xywh=");
    if (!rel || !coords || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const values = coords.split(",").map(Number);
    if (values.length !== 4 || !values.every(n => Number.isSafeInteger(n) && n >= 0)) continue;
    const [x, y, w, h] = values;
    if (!w || !h) continue;
    const spriteUrl = rel.startsWith("http") || rel.startsWith("/") ? rel : base + rel;
    const sheet = sheets.get(spriteUrl) ?? { cols: columns, rows: 1 };
    sheet.cols = Math.max(sheet.cols, Math.ceil((x + w) / w));
    sheet.rows = Math.max(sheet.rows, Math.ceil((y + h) / h));
    sheets.set(spriteUrl, sheet);
    const [l, t, r, b] = crop;
    cues.push({
      start, end, spriteUrl, x, y, w, h, sheetCols: 0, sheetRows: 0,
      crop: l + r < w && t + b < h ? crop : full,
    });
  }
  for (const cue of cues) {
    const sheet = sheets.get(cue.spriteUrl)!;
    cue.sheetCols = sheet.cols;
    cue.sheetRows = sheet.rows;
  }
  return cues.sort((a, b) => a.start - b.start);
}

export function previewGeometry(
  cue: CueData, videoRatio: number | null, trackWidth: number, availableHeight: number,
) {
  const [left, top, right, bottom] = cue.crop;
  const visibleW = cue.w - left - right;
  const visibleH = cue.h - top - bottom;
  // Old atlases scaled every film into 16:9 tiles. Undo this stretch
  // before accounting for bars already present in the video itself.
  const sourceRatio = videoRatio && isFinite(videoRatio) && videoRatio > 0 ? videoRatio : cue.w / cue.h;
  const ratio = sourceRatio * (visibleW / cue.w) / (visibleH / cue.h);
  const preferred = trackWidth < 480 ? 200 : trackWidth < 768 ? 280 : 384;
  const width = Math.min(preferred, trackWidth, availableHeight * ratio);
  const height = width / ratio;
  const sx = width / visibleW;
  const sy = height / visibleH;
  return {
    width, height,
    backgroundSize: (cue.w * cue.sheetCols * sx) + "px " + (cue.h * cue.sheetRows * sy) + "px",
    backgroundPosition: (-(cue.x + left) * sx) + "px " + (-(cue.y + top) * sy) + "px",
  };
}
