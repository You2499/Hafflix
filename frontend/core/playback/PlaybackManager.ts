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

    const cleanup = await attachHls(video, manifestUrl, capability, family);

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
    for (const subtitleUrl of source.subtitleUrls) {
      const track = document.createElement("track");
      track.kind = "subtitles";
      track.src = subtitleUrl;
      const isDefault = video.querySelectorAll("track").length === 0;
      track.default = isDefault;
      video.appendChild(track);
      queueMicrotask(() => {
        // Keep native rendering OFF (the custom SubtitleOverlay is the sole
        // renderer — this avoids double captions) while leaving cues
        // parsed and available for stats/qualification.
        const textTrack = track.track;
        if (textTrack) textTrack.mode = "hidden";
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
