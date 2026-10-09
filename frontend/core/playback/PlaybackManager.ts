import { attachHls } from "./HlsAdapter";
import { selectMediaFamily } from "./MediaFamilySelector";
import type { BrowserCapability, MediaFamily, PlaybackSource } from "@/types/v3";

export class PlaybackManager {
  private static active: PlaybackManager | null = null;
  private cleanup: (() => void) | null = null;
  private attachedVideo: HTMLVideoElement | null = null;
  private attachmentGeneration = 0;

  static instance(): PlaybackManager {
    if (!PlaybackManager.active) PlaybackManager.active = new PlaybackManager();
    return PlaybackManager.active;
  }

  async attach(
    video: HTMLVideoElement,
    source: PlaybackSource,
    capability: BrowserCapability,
    forcedFamily?: MediaFamily | null,
    ticket?: string,
  ): Promise<MediaFamily | null> {
    if (this.attachedVideo) this.stopCurrent(this.attachedVideo);
    const generation = ++this.attachmentGeneration;
    const available = Object.keys(source.mediaFamilyManifests) as MediaFamily[];
    const family =
      forcedFamily && available.includes(forcedFamily)
        ? forcedFamily
        : selectMediaFamily(capability, available);
    const manifestUrl = family
      ? source.mediaFamilyManifests[family] ?? source.masterManifestUrl
      : source.masterManifestUrl;

    const cleanup = ticket
      ? await attachHls(video, manifestUrl, capability, family, ticket)
      : await attachHls(video, manifestUrl, capability, family);

    if (generation !== this.attachmentGeneration) {
      cleanup();
      try {
        video.removeAttribute("src");
        video.load();
      } catch {
        // ignore
      }
      return null;
    }

    this.attachedVideo = video;
    this.cleanup = cleanup;
    // Native preload is capped to a shortlist (default + English/SDH +
    // fill): 44 <track src> preloads on a many-language title with zero
    // native rendering (all disabled below) is pure tunnel cost.
    const subs = source.subtitles ?? [];
    const isFullEnglish = (label: string, language: string): boolean =>
      /^(en|eng|english)$/i.test((language || "").trim()) &&
      !/forced|sdh|cc|commentary/i.test(label || "");
    const shortlist = [
      ...subs.filter((t) => t.default),
      ...subs.filter((t) => !t.default && isFullEnglish(t.label, t.language)),
      ...subs.filter(
        (t) => !t.default && !isFullEnglish(t.label, t.language),
      ),
    ].slice(0, 6);
    const preloadUrls = new Set(
      subs.length > 0
        ? shortlist.map((t) => t.url)
        : source.subtitleUrls.slice(0, 6),
    );
    for (const subtitleUrl of source.subtitleUrls) {
      if (!preloadUrls.has(subtitleUrl)) continue;
      const track = document.createElement("track");
      track.kind = "subtitles";
      track.src = subtitleUrl;
      const isDefault = video.querySelectorAll("track").length === 0;
      track.default = isDefault;
      video.appendChild(track);
      queueMicrotask(() => {
        // Disabled mode completely shuts down browser native text track parsing
        // and cue dispatching in the media engine, preventing compositor crashes.
        const textTrack = track.track;
        if (textTrack) textTrack.mode = "disabled";
      });
    }
    return family;
  }

  detach(video: HTMLVideoElement): void {
    if (this.attachedVideo === video) this.stopCurrent(video);
  }

  private stopCurrent(video: HTMLVideoElement): void {
    this.attachmentGeneration += 1;
    this.cleanup?.();
    this.cleanup = null;
    for (const track of Array.from(video.querySelectorAll("track"))) track.remove();
    video.pause();
    try {
      video.removeAttribute("src");
      video.load();
    } catch {
      // ignore
    }
    if (this.attachedVideo === video) this.attachedVideo = null;
  }
}
