import { beforeEach, describe, expect, it, vi } from "vitest";

import type { BrowserCapability, MediaFamily, PlaybackSource } from "../../../types/v3";

const { attachHls } = vi.hoisted(() => ({ attachHls: vi.fn() }));

vi.mock("../HlsAdapter", () => ({ attachHls }));

import { PlaybackManager } from "../PlaybackManager";

const capability: BrowserCapability = {
  nativeHls: true,
  mse: true,
  h264: true,
  hevc: true,
  hdr: true,
  dolbyVisionP5: false,
  dolbyVisionP8: false,
  maxWidth: 3840,
  maxHeight: 2160,
  modeLabel: "Native HLS",
};

const source = (
  manifestUrl: string,
  subtitleUrls: string[] = [],
  mediaFamilyManifests: Partial<Record<MediaFamily, string>> = {
    "h264-sdr": manifestUrl,
    "hevc-sdr": manifestUrl,
  },
): PlaybackSource => ({
  assetId: manifestUrl,
  title: "Test Title",
  masterManifestUrl: manifestUrl,
  mediaFamilyManifests,
  subtitleUrls,
  iframeIndexUrl: null,
  quality: {
    resolution: "2160p",
    hdr: null,
    dolbyVision: false,
    audioChannels: 2,
    audioLabel: "Stereo",
    fps: 24,
    languages: ["en"],
  },
});

type FakeTrack = {
  kind: string;
  src: string;
  default: boolean;
  remove: ReturnType<typeof vi.fn>;
};

type FakeVideo = {
  pause: ReturnType<typeof vi.fn>;
  appendChild: ReturnType<typeof vi.fn>;
  querySelectorAll: ReturnType<typeof vi.fn>;
  tracks: FakeTrack[];
};

function video(): FakeVideo {
  const tracks: FakeTrack[] = [];
  return {
    tracks,
    pause: vi.fn(),
    appendChild: vi.fn((track: FakeTrack) => tracks.push(track)),
    querySelectorAll: vi.fn(() => tracks),
  };
}

function installDocumentMock(): void {
  vi.stubGlobal("document", {
    createElement: vi.fn((): FakeTrack => ({
      kind: "",
      src: "",
      default: false,
      remove: vi.fn(),
    })),
  });
}

describe("PlaybackManager lifecycle", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    installDocumentMock();
    (PlaybackManager as unknown as { active: PlaybackManager | null }).active = null;
    attachHls.mockResolvedValue(vi.fn());
  });

  it("tears down the old element before activating a different element", async () => {
    const first = video();
    const second = video();
    const firstCleanup = vi.fn();
    const secondCleanup = vi.fn();
    attachHls
      .mockResolvedValueOnce(firstCleanup)
      .mockResolvedValueOnce(secondCleanup);
    const manager = PlaybackManager.instance();

    await manager.attach(
      first as unknown as HTMLVideoElement,
      source("/a.m3u8", ["/en.vtt"]),
      capability,
    );
    await manager.attach(
      second as unknown as HTMLVideoElement,
      source("/b.m3u8"),
      capability,
    );

    expect(first.pause).toHaveBeenCalledTimes(1);
    expect(firstCleanup).toHaveBeenCalledTimes(1);
    expect(first.tracks[0].remove).toHaveBeenCalledTimes(1);
    expect(second.pause).not.toHaveBeenCalled();
    expect(secondCleanup).not.toHaveBeenCalled();
  });

  it("selects the highest compatible media family and attaches its manifest", async () => {
    const current = video();
    const manager = PlaybackManager.instance();
    const family = await manager.attach(
      current as unknown as HTMLVideoElement,
      source("/master.m3u8", [], {
        "h264-sdr": "/h264.m3u8",
        "hevc-sdr": "/hevc.m3u8",
      }),
      capability,
    );

    expect(family).toBe("hevc-sdr");
    expect(attachHls).toHaveBeenCalledWith(
      current,
      "/hevc.m3u8",
      capability,
      "hevc-sdr",
    );
  });

  it("falls back to the master manifest when no advertised family is compatible", async () => {
    const current = video();
    const manager = PlaybackManager.instance();
    const family = await manager.attach(
      current as unknown as HTMLVideoElement,
      source("/master.m3u8", [], { "dolby-vision-p5": "/dv.m3u8" }),
      capability,
    );

    expect(family).toBeNull();
    expect(attachHls).toHaveBeenCalledWith(
      current,
      "/master.m3u8",
      capability,
      null,
    );
  });

  it("detaching the active element releases its controller and subtitles", async () => {
    const current = video();
    const cleanup = vi.fn();
    attachHls.mockResolvedValue(cleanup);
    const manager = PlaybackManager.instance();

    await manager.attach(
      current as unknown as HTMLVideoElement,
      source("/a.m3u8", ["/en.vtt", "/hi.vtt"]),
      capability,
    );
    manager.detach(current as unknown as HTMLVideoElement);

    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(current.pause).toHaveBeenCalledTimes(1);
    expect(current.tracks).toHaveLength(2);
    expect(
      current.tracks.every((track) => track.remove.mock.calls.length === 1),
    ).toBe(true);
  });

  it("marks only the first subtitle track as the browser default", async () => {
    const current = video();
    const manager = PlaybackManager.instance();

    await manager.attach(
      current as unknown as HTMLVideoElement,
      source("/a.m3u8", ["/en.vtt", "/hi.vtt", "/fr.vtt"]),
      capability,
    );

    expect(current.tracks.map((track) => track.default)).toEqual([
      true,
      false,
      false,
    ]);
    expect(current.tracks.map((track) => track.src)).toEqual([
      "/en.vtt",
      "/hi.vtt",
      "/fr.vtt",
    ]);
  });

  it("cleans up a stale asynchronous attachment instead of reclaiming the singleton", async () => {
    const first = video();
    const second = video();
    const firstCleanup = vi.fn();
    const secondCleanup = vi.fn();
    let resolveFirst: ((cleanup: () => void) => void) | undefined;
    const firstReady = new Promise<() => void>((resolve) => {
      resolveFirst = resolve;
    });
    attachHls
      .mockReturnValueOnce(firstReady)
      .mockResolvedValueOnce(secondCleanup);
    const manager = PlaybackManager.instance();

    const firstAttach = manager.attach(
      first as unknown as HTMLVideoElement,
      source("/a.m3u8"),
      capability,
    );
    const secondAttach = manager.attach(
      second as unknown as HTMLVideoElement,
      source("/b.m3u8"),
      capability,
    );

    resolveFirst?.(firstCleanup);
    await Promise.all([firstAttach, secondAttach]);

    expect(firstCleanup).toHaveBeenCalledTimes(1);
    expect(secondCleanup).not.toHaveBeenCalled();
    expect(first.appendChild).not.toHaveBeenCalled();
  });
});
