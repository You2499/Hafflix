import { expect, test } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";

const assetId = "e2e-browser-qualification";

function mediaPath(pathname: string): string {
  return `/media/${assetId}/${pathname.replace(/^\//, "")}`;
}

test("qualifies real packaged HLS playback through the real API", async ({ page }, testInfo) => {
  const apiPath = `/api/v3/playback/${assetId}`;
  const masterPath = mediaPath("master.m3u8");
  const segmentPattern = new RegExp(
    `^/media/${assetId}/(?:480p|720p)/segment-\\d+\\.m4s$`,
  );
  const subtitlePath = mediaPath("subtitles/en.vtt");

  const apiResponsePromise = page.waitForResponse(
    (response) => new URL(response.url()).pathname === apiPath,
    { timeout: 20_000 },
  );
  const masterResponsePromise = page.waitForResponse(
    (response) => new URL(response.url()).pathname === masterPath,
    { timeout: 20_000 },
  );
  const mediaSegmentResponsePromise = page.waitForResponse(
    (response) => segmentPattern.test(new URL(response.url()).pathname),
    { timeout: 20_000 },
  );
  const subtitleResponsePromise = page.waitForResponse(
    (response) => new URL(response.url()).pathname === subtitlePath,
    { timeout: 20_000 },
  );

  await page.goto(`/watch/${assetId}`);

  const apiResponse = await apiResponsePromise;
  expect(apiResponse.status()).toBe(200);
  const playbackSource = (await apiResponse.json()) as {
    assetId: string;
    masterManifestUrl: string;
    mediaFamilyManifests: Record<string, string>;
    subtitleUrls: string[];
  };

  expect(playbackSource.assetId).toBe(assetId);
  expect(playbackSource.masterManifestUrl).toBe(masterPath);
  expect(playbackSource.mediaFamilyManifests["h264-sdr"]).toBe(masterPath);
  expect(playbackSource.subtitleUrls).toContain(subtitlePath);

  const video = page.locator("video");
  await expect(video).toBeVisible();
  await expect(page.getByText(/h264-sdr/)).toBeVisible();

  const masterResponse = await masterResponsePromise;
  expect([200, 206]).toContain(masterResponse.status());
  const masterText = await masterResponse.text();
  expect(masterText).toMatch(/^#EXTM3U/m);
  expect(masterText).toContain("480p/index.m3u8");
  expect(masterText).toContain("720p/index.m3u8");

  const mediaSegmentResponse = await mediaSegmentResponsePromise;
  expect([200, 206]).toContain(mediaSegmentResponse.status());

  await expect.poll(
    async () =>
      video.evaluate((element) => {
        const media = element as HTMLVideoElement;
        return media.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && media.videoWidth > 0;
      }),
    { timeout: 20_000 },
  ).toBe(true);

  await video.evaluate(async (element) => {
    const media = element as HTMLVideoElement;
    await media.play();
  });

  const before = await video.evaluate((element) => (element as HTMLVideoElement).currentTime);
  await expect.poll(
    async () => video.evaluate((element) => (element as HTMLVideoElement).currentTime),
    { timeout: 10_000 },
  ).toBeGreaterThan(before + 0.25);

  await expect.poll(
    async () =>
      video.evaluate((element) => {
        const media = element as HTMLVideoElement;
        return {
          firstFrame: media.videoWidth > 0 && media.videoHeight > 0 && media.currentTime > 0,
          audioStart:
            !media.muted &&
            !media.paused &&
            media.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA,
        };
      }),
    { timeout: 10_000 },
  ).toEqual({ firstFrame: true, audioStart: true });

  const subtitleTrack = video.locator('xpath=./track[@kind="subtitles"]');
  await expect(subtitleTrack).toHaveAttribute("src", /\/media\/e2e-browser-qualification\/subtitles\/en\.vtt/);

  const subtitleResponse = await subtitleResponsePromise;
  expect(subtitleResponse.status()).toBe(200);
  expect(subtitleResponse.headers()["content-type"] ?? "").toMatch(/^text\/vtt(?:;|$)/);

  await expect.poll(
    async () =>
      video.evaluate((element) => {
        const media = element as HTMLVideoElement;
        const trackElement = media.querySelector("track") as HTMLTrackElement | null;
        const textTrack = trackElement?.track;
        if (!trackElement || !textTrack) return false;
        textTrack.mode = "hidden";
        return (
          trackElement.readyState === 2 &&
          Boolean(textTrack.cues && textTrack.cues.length > 0)
        );
      }),
    { timeout: 10_000 },
  ).toBe(true);

  const evidence = await video.evaluate((element) => {
    const media = element as HTMLVideoElement;
    const trackElement = media.querySelector("track") as HTMLTrackElement | null;
    const textTrack = trackElement?.track;
    return {
      browser: navigator.userAgent,
      platform: navigator.platform,
      apiPlaybackMetadata: true,
      manifestRetrievable: true,
      mediaSegmentRetrievable: true,
      firstFrame: media.videoWidth > 0 && media.videoHeight > 0,
      audioStart:
        !media.muted && !media.paused && media.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA,
      subtitlesAvailable: Boolean(textTrack && textTrack.cues && textTrack.cues.length > 0),
      subtitleCueCount: textTrack?.cues?.length ?? 0,
      subtitleReadyState: trackElement?.readyState ?? null,
      capabilityFamily: "h264-sdr",
      videoWidth: media.videoWidth,
      videoHeight: media.videoHeight,
      durationSeconds: media.duration,
      currentTimeSeconds: media.currentTime,
    };
  });

  await mkdir(testInfo.outputDir, { recursive: true });
  await writeFile(
    testInfo.outputPath("playback-qualification.json"),
    JSON.stringify(evidence, null, 2),
    "utf8",
  );
});
