import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(process.cwd(), "public/e2e-media/e2e-browser-qualification");
const variants = [
  { name: "480p", width: 854, height: 480, bitrate: "900k", bandwidth: 1050000 },
  { name: "720p", width: 1280, height: 720, bitrate: "1800k", bandwidth: 2100000 },
];

rmSync(resolve(process.cwd(), "public/e2e-media"), { recursive: true, force: true });
for (const variant of variants) mkdirSync(join(root, variant.name), { recursive: true });

for (const variant of variants) {
  const output = join(root, variant.name, "index.m3u8");
  execFileSync(
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      `testsrc2=size=${variant.width}x${variant.height}:rate=24`,
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:sample_rate=48000",
      "-t",
      "8",
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-profile:v",
      "main",
      "-pix_fmt",
      "yuv420p",
      "-g",
      "48",
      "-keyint_min",
      "48",
      "-sc_threshold",
      "0",
      "-b:v",
      variant.bitrate,
      "-maxrate",
      variant.bitrate,
      "-bufsize",
      "2M",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-f",
      "hls",
      "-hls_time",
      "2",
      "-hls_playlist_type",
      "vod",
      "-hls_segment_type",
      "fmp4",
      "-hls_fmp4_init_filename",
      "init.mp4",
      "-hls_segment_filename",
      join(root, variant.name, "segment-%03d.m4s"),
      output,
    ],
    { stdio: "inherit" },
  );
}

writeFileSync(
  join(root, "master.m3u8"),
  [
    "#EXTM3U",
    "#EXT-X-VERSION:7",
    "#EXT-X-INDEPENDENT-SEGMENTS",
    `#EXT-X-STREAM-INF:BANDWIDTH=${variants[0].bandwidth},AVERAGE-BANDWIDTH=${variants[0].bandwidth},RESOLUTION=${variants[0].width}x${variants[0].height},FRAME-RATE=24.000,VIDEO-RANGE=SDR`,
    `${variants[0].name}/index.m3u8`,
    `#EXT-X-STREAM-INF:BANDWIDTH=${variants[1].bandwidth},AVERAGE-BANDWIDTH=${variants[1].bandwidth},RESOLUTION=${variants[1].width}x${variants[1].height},FRAME-RATE=24.000,VIDEO-RANGE=SDR`,
    `${variants[1].name}/index.m3u8`,
    "",
  ].join("\n"),
  "utf8",
);

const subtitlePath = join(root, "subtitles", "en.vtt");
mkdirSync(dirname(subtitlePath), { recursive: true });
writeFileSync(
  subtitlePath,
  "WEBVTT\n\n00:00:00.500 --> 00:00:02.500\nCinema browser qualification subtitle.\n\n00:00:03.000 --> 00:00:05.000\nThe browser is decoding published media.\n",
  "utf8",
);

console.log(`Generated browser qualification media under ${root}`);
