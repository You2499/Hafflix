import { attachHls } from "./HlsAdapter";
import { selectMediaFamily } from "./MediaFamilySelector";
import type { BrowserCapability, MediaFamily, PlaybackSource } from "@/types/v3";

export class PlaybackManager {
  private static active: PlaybackManager | null = null;
  private cleanup: (() => void) | null = null;
  private attachedVideo: HTMLVideoElement | null = null;
  private attachmentGeneration = 0;
  private pending: { video: HTMLVideoElement; abort: AbortController } | null = null;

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
    this.pending?.abort.abort();
    const abort = new AbortController();
    this.pending = { video, abort };
    const generation = ++this.attachmentGeneration;
    const available = Object.keys(source.mediaFamilyManifests) as MediaFamily[];
    let family =
      forcedFamily && available.includes(forcedFamily)
        ? forcedFamily
        : selectMediaFamily(capability, available, [], source.familyWidths);
    const manifestUrl = family
      ? source.mediaFamilyManifests[family] ?? source.masterManifestUrl
      : source.masterManifestUrl;

    let cleanup: () => void;
    try {
      try {
        cleanup = await attachHls(video, manifestUrl, capability, family, ticket, abort.signal);
      } catch (err) {
        // Only switch families on an explicit decoder rejection. Authentication
        // and cancellation must propagate without a second request.
        if (forcedFamily || abort.signal.aborted || !(err instanceof Error) ||
            err.name !== "UnsupportedRendition" || !family) throw err;
        const next = selectMediaFamily(capability, available, [family], source.familyWidths);
        if (!next || !source.mediaFamilyManifests[next]) throw err;
        family = next;
        cleanup = await attachHls(video, source.mediaFamilyManifests[next], capability, next, ticket, abort.signal);
      }
    } catch (error) {
      if (abort.signal.aborted) return null;
      throw error;
    } finally {
      if (this.pending?.abort === abort) this.pending = null;
    }
    if (generation !== this.attachmentGeneration || abort.signal.aborted) {
      cleanup();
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
    if (this.pending?.video === video) {
      this.pending.abort.abort();
      this.pending = null;
      this.attachmentGeneration++;
    }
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
