import { attachHls } from "./HlsAdapter";
import { getPlaybackHandle } from "./playbackHandle";
import { CapabilityProbe } from "./CapabilityProbe";
import type { MediaFamily } from "@/types/v3";

// Bundled locally by the offline worker. Use the production adapter, loader,
// demuxer and decoder. No hidden route to staging exists in the web app.
export async function qualify(options: {
  width: number; height: number; family: MediaFamily; manifest: string; ticket: string; subtitles: string[];
}) {
  const result = { manifest: false, frame: false, audio: false, subtitles: false, width: 0, height: 0, sustained: false, error: "" };
  const video = document.querySelector("video")!;
  let stop: (() => void) | undefined;
  let callback: number | undefined;
  try {
    const capability = await CapabilityProbe.qualifyWithBudget(video);
    stop = await attachHls(video, options.manifest, capability, options.family, options.ticket);
    const tracks = options.subtitles.map(url => {
      const track = document.createElement("track");
      track.kind = "subtitles";
      track.src = url;
      video.appendChild(track);
      track.track.mode = "hidden";
      return track;
    });
    const started = performance.now();
    let frames = 0;
    let firstAtTop: number | null = null;
    const presented: VideoFrameRequestCallback = (_, frame) => {
      frames++;
      const top = video.videoWidth === options.width && video.videoHeight === options.height;
      if (!top) firstAtTop = null;
      else firstAtTop ??= frame.mediaTime;
      // Require advancing presentation timestamps at the requested resolution.
      result.sustained = firstAtTop !== null &&
        frame.mediaTime - firstAtTop >= Math.min(2, video.duration * 0.6);
      callback = video.requestVideoFrameCallback(presented);
    };
    callback = video.requestVideoFrameCallback(presented);
    await video.play();
    while (performance.now() - started < 15000) {
      if (video.error) throw new Error(video.error.message);
      result.manifest = !!getPlaybackHandle(video)?.getLevels().length;
      result.width = video.videoWidth;
      result.height = video.videoHeight;
      result.frame = frames >= 2 && video.currentTime > 0.15 && video.videoWidth > 0;
      result.audio = (video as HTMLVideoElement & { webkitAudioDecodedByteCount?: number })
        .webkitAudioDecodedByteCount! > 0;
      result.subtitles = tracks.every(el => el.readyState === 2 && (el.track.cues?.length ?? 0) > 0);
      if (result.frame && result.audio && result.subtitles && result.sustained) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  } catch (error) {
    result.error = String(error);
  } finally {
    if (callback !== undefined) video.cancelVideoFrameCallback(callback);
    stop?.();
    Object.assign(window, { qcDone: true });
  }
  return result;
}
