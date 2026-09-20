// frontend/hooks/useHlsPlayer.ts
"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import Hls from "hls.js";
import { QualityOption, formatResolutionLabel } from "@/types/quality";
import {
  clampRestoreTime,
  clearSavedPosition,
  readSavedPosition,
  savePosition,
} from "@/lib/cinema-persistence";

interface UseHlsPlayerOptions {
  src: string;
  autoPlay?: boolean;
  mediaId?: string;
}

interface ParsedVariant {
  uri: string;
  bandwidth: number;
  width?: number;
  height?: number;
  codecs?: string;
}

/**
 * Safely resolves relative or absolute media URLs against a base URL without throwing
 * TypeError in browser environments when base is a relative root path (e.g. "/media/.../master.m3u8").
 */
export function resolveMediaUrl(relativeOrAbsolute: string, base: string): string {
  if (!relativeOrAbsolute) return "";

  // 1. If relativeOrAbsolute has an explicit protocol or is protocol-relative
  if (/^([a-z]+:)?\/\//i.test(relativeOrAbsolute) || relativeOrAbsolute.startsWith("blob:") || relativeOrAbsolute.startsWith("data:")) {
    return relativeOrAbsolute;
  }

  // 2. If relativeOrAbsolute is already a root-relative path
  if (relativeOrAbsolute.startsWith("/")) {
    return relativeOrAbsolute;
  }

  // 3. Resolve directory-relative path against base
  const lastSlash = base.lastIndexOf("/");
  const basePath = lastSlash !== -1 ? base.substring(0, lastSlash + 1) : "/";
  return `${basePath}${relativeOrAbsolute}`;
}

/**
 * Checks whether a level represents 4K UHD or HEVC video.
 */
function is4KOrHevcLevel(lvl: { width?: number; height?: number; videoCodec?: string; attrs?: Record<string, string> }): boolean {
  const is4K = (lvl.width !== undefined && lvl.width >= 3840) || (lvl.height !== undefined && lvl.height >= 2160);
  const codecs = (lvl.attrs?.CODECS || lvl.videoCodec || "").toLowerCase();
  const isHevc = codecs.includes("hvc1") || codecs.includes("hev1") || codecs.includes("h.265") || codecs.includes("hevc");
  return Boolean(is4K || isHevc);
}

/**
 * Parses RFC 8216 / RFC 6381 master.m3u8 manifests to extract #EXT-X-STREAM-INF variants.
 */
function parseMasterManifest(manifestText: string, masterUrl: string): ParsedVariant[] {
  const lines = manifestText.split(/\r?\n/);
  const variants: ParsedVariant[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      const attrs = line.substring("#EXT-X-STREAM-INF:".length);

      const bwMatch = attrs.match(/BANDWIDTH=(\d+)/i);
      const bandwidth = bwMatch ? parseInt(bwMatch[1], 10) : 0;

      const resMatch = attrs.match(/RESOLUTION=(\d+)x(\d+)/i);
      const width = resMatch ? parseInt(resMatch[1], 10) : undefined;
      const height = resMatch ? parseInt(resMatch[2], 10) : undefined;

      const codecsMatch = attrs.match(/CODECS="([^"]+)"/i);
      const codecs = codecsMatch ? codecsMatch[1] : undefined;

      let nextLineIndex = i + 1;
      while (
        nextLineIndex < lines.length &&
        (lines[nextLineIndex].trim() === "" || lines[nextLineIndex].trim().startsWith("#"))
      ) {
        nextLineIndex++;
      }

      if (nextLineIndex < lines.length) {
        const rawUri = lines[nextLineIndex].trim();
        const absoluteUri = resolveMediaUrl(rawUri, masterUrl);

        variants.push({
          uri: absoluteUri,
          bandwidth,
          width,
          height,
          codecs,
        });
        i = nextLineIndex;
      }
    }
  }

  return variants;
}

/**
 * Detects if the current client is Apple Safari or requires Native Apple AVFoundation HLS playback.
 */
function isAppleSafariOrNativeHls(video: HTMLVideoElement): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent.toLowerCase();
  const isApple = /macintosh|iphone|ipad|ipod/.test(ua);
  const isSafari =
    (ua.includes("safari") &&
      !ua.includes("chrome") &&
      !ua.includes("chromium") &&
      !ua.includes("edg") &&
      !ua.includes("android")) ||
    Boolean(navigator.vendor && navigator.vendor.includes("Apple"));

  const canPlayNativeHls = Boolean(
    video.canPlayType("application/vnd.apple.mpegurl") ||
    video.canPlayType("application/x-mpegURL")
  );

  return Boolean(isApple && isSafari && canPlayNativeHls);
}

export function useHlsPlayer({ src, autoPlay = false, mediaId }: UseHlsPlayerOptions) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [isReady, setIsReady] = useState(false);
  const [aspectRatio, setAspectRatio] = useState<number>(16 / 9);
  const [videoDimensions, setVideoDimensions] = useState<{ width: number; height: number }>({
    width: 1920,
    height: 1080,
  });

  // ABR Quality State
  const [qualityLevels, setQualityLevels] = useState<QualityOption[]>([]);
  const [selectedLevelIndex, setSelectedLevelIndex] = useState<number>(-1); // -1 = Auto
  const [currentPlayingLevelIndex, setCurrentPlayingLevelIndex] = useState<number>(-1);
  const [isAutoLevel, setIsAutoLevel] = useState<boolean>(true);
  const [currentBitrate, setCurrentBitrate] = useState<number>(0);

  // Native Mode References for seamless switching
  const isNativeModeRef = useRef<boolean>(false);
  const nativeVariantsRef = useRef<(QualityOption & { uri: string })[]>([]);
  const masterSrcRef = useRef<string>(src);
  const isAutoLevelRef = useRef<boolean>(true);
  const maxNon4KLevelIndexRef = useRef<number>(-1);
  masterSrcRef.current = src;

  // Playback-resume refs/state: restore once per src, persist throttled.
  const restoredForSrcRef = useRef<string | null>(null);
  const lastSavedAtRef = useRef<number>(0);
  const mediaIdRef = useRef<string | undefined>(mediaId);
  mediaIdRef.current = mediaId;
  const [resumeTime, setResumeTime] = useState<number | null>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !src) return;

    const abortController = new AbortController();
    const prefersNativeSafari = isAppleSafariOrNativeHls(video);

    // Reset per-source resume tracking. Read the saved position once so both
    // native and MSE engines restore the same point after refresh.
    const restoreKey = `${mediaId || "default"}|${src}`;
    if (restoredForSrcRef.current !== null && restoredForSrcRef.current !== restoreKey) {
      setResumeTime(null);
    }
    lastSavedAtRef.current = 0;

    const tryRestore = (): boolean => {
      if (restoredForSrcRef.current === restoreKey) return true;
      const saved = readSavedPosition(mediaIdRef.current);
      const target = clampRestoreTime(saved, video.duration || NaN);
      if (target <= 0) {
        // Stale save near the end (or nothing saved): drop it so the
        // title restarts cleanly instead of resuming into credits.
        if (saved > 0 && Number.isFinite(video.duration) && video.duration > 0) {
          clearSavedPosition(mediaIdRef.current);
        }
        return false;
      }
      try {
        video.currentTime = target;
        restoredForSrcRef.current = restoreKey;
        setResumeTime(target);
        setCurrentTime(target);
        return true;
      } catch {
        return false;
      }
    };

    // MSE-path restore listener (assigned in the HLS branch, cleaned up below).
    let onHlsLoadedMetadata: (() => void) | null = null;
    let onNativeLoadedMetadata: (() => void) | null = null;

    if (prefersNativeSafari || !Hls.isSupported()) {
      // ===================================================================
      // 1. APPLE SAFARI NATIVE AVFOUNDATION HLS ENGINE (4K HEVC HARDWARE)
      // ===================================================================
      isNativeModeRef.current = true;
      video.src = src;

      fetch(src, { signal: abortController.signal })
        .then((res) => (res.ok ? res.text() : ""))
        .then((manifestText) => {
          if (!manifestText) return;
          const variants = parseMasterManifest(manifestText, src);

          if (variants.length > 0) {
            variants.sort((a, b) => (b.width || 0) - (a.width || 0) || (b.bandwidth || 0) - (a.bandwidth || 0));

            const options: QualityOption[] = [
              {
                id: "auto",
                label: "Auto",
                levelIndex: -1,
                isAuto: true,
              },
            ];

            const mapped: (QualityOption & { uri: string })[] = variants.map((v, index) => {
              const { label, badge } = formatResolutionLabel(v.width, v.height);
              return {
                id: `native_level_${index}_${v.height || v.bandwidth}`,
                label,
                badge,
                levelIndex: index,
                width: v.width,
                height: v.height,
                bitrate: v.bandwidth,
                isAuto: false,
                uri: v.uri,
              };
            });

            nativeVariantsRef.current = mapped;
            options.push(...mapped);
            setQualityLevels(options);
            setSelectedLevelIndex(-1);
            setIsAutoLevel(true);
            isAutoLevelRef.current = true;
          }
        })
        .catch(() => {
          setQualityLevels([
            { id: "auto", label: "Auto", levelIndex: -1, isAuto: true },
          ]);
        });

      const onLoadedMetadata = () => {
        // Restore saved position before playback starts so refresh resumes.
        tryRestore();
        setIsReady(true);
        if (autoPlay) {
          video.play().catch(() => {});
        }
      };
      onNativeLoadedMetadata = onLoadedMetadata;

      video.addEventListener("loadedmetadata", onLoadedMetadata);
    } else {
      // ===================================================================
      // 2. CHROME / FIREFOX / EDGE HLS.JS MSE ENGINE
      // ===================================================================
      isNativeModeRef.current = false;
      const hls = new Hls({
        maxBufferLength: 60,
        maxMaxBufferLength: 120,
        maxBufferSize: 256 * 1024 * 1024,
        backBufferLength: 60,
        enableWorker: true,
        lowLatencyMode: false,
        capLevelToPlayerSize: false,
        startLevel: -1,

        abrEwmaDefaultEstimate: 5_000_000,
        abrEwmaFastVoD: 3.0,
        abrEwmaSlowVoD: 9.0,
        abrBandWidthFactor: 0.82,
        abrBandWidthUpFactor: 0.70,
        abrMaxWithRealBitrate: true,
      });
      hlsRef.current = hls;

      hls.loadSource(src);
      hls.attachMedia(video);

      hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
        setIsReady(true);
        // If metadata is already available, restore immediately; otherwise
        // the loadedmetadata listener below handles it.
        if (video.readyState >= 1 && Number.isFinite(video.duration) && video.duration > 0) {
          tryRestore();
        }

        if (data && data.levels && data.levels.length > 0) {
          // ABR Capping: Find highest non-4K level index in Hls.js's sorted array
          let maxNon4KIdx = -1;
          for (let i = hls.levels.length - 1; i >= 0; i--) {
            if (!is4KOrHevcLevel(hls.levels[i])) {
              maxNon4KIdx = i;
              break;
            }
          }
          maxNon4KLevelIndexRef.current = maxNon4KIdx;

          // Strictly cap automatic ABR selection so Chrome never requests 4K
          if (maxNon4KIdx !== -1) {
            hls.autoLevelCapping = maxNon4KIdx;
          }

          const options: QualityOption[] = [
            {
              id: "auto",
              label: "Auto",
              levelIndex: -1,
              isAuto: true,
            },
          ];

          // UI Gating: Filter out 4K / HEVC options completely on non-Safari clients
          const mappedLevels: QualityOption[] = [];
          data.levels.forEach((lvl, index) => {
            if (is4KOrHevcLevel(lvl)) {
              return;
            }

            const { label, badge } = formatResolutionLabel(lvl.width, lvl.height);
            mappedLevels.push({
              id: `level_${index}_${lvl.height}`,
              label,
              badge,
              levelIndex: index,
              width: lvl.width,
              height: lvl.height,
              bitrate: lvl.bitrate,
              isAuto: false,
            });
          });

          mappedLevels.sort((a, b) => (b.width || 0) - (a.width || 0) || (b.bitrate || 0) - (a.bitrate || 0));
          options.push(...mappedLevels);

          setQualityLevels(options);
          hls.currentLevel = -1;
          setIsAutoLevel(true);
          isAutoLevelRef.current = true;
          setSelectedLevelIndex(-1);
        }

        if (autoPlay) {
          video.play().catch(() => {});
        }
      });

      hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
        const levelIdx = data.level;
        setCurrentPlayingLevelIndex(levelIdx);
        if (hls.levels && hls.levels[levelIdx]) {
          const activeLvl = hls.levels[levelIdx];
          setCurrentBitrate(activeLvl.bitrate || 0);
          if (activeLvl.width && activeLvl.height) {
            setVideoDimensions({ width: activeLvl.width, height: activeLvl.height });
            setAspectRatio(activeLvl.width / activeLvl.height);
          }
        }
      });

      hls.on(Hls.Events.ERROR, (event, data) => {
        if (data.fatal) {
          switch (data.type) {
            case Hls.ErrorTypes.NETWORK_ERROR:
              hls.startLoad();
              break;
            case Hls.ErrorTypes.MEDIA_ERROR:
              hls.recoverMediaError();
              break;
            default:
              hls.destroy();
              break;
          }
        }
      });

      // MSE path has no dedicated loadedmetadata handler above; restore here.
      onHlsLoadedMetadata = () => {
        tryRestore();
      };
      video.addEventListener("loadedmetadata", onHlsLoadedMetadata);
    }

    const persistCurrentTime = (force: boolean = false) => {
      const t = video.currentTime;
      if (!Number.isFinite(t) || t < 1 || video.ended) return;
      const now = Date.now();
      if (!force && now - lastSavedAtRef.current < 2000) return;
      lastSavedAtRef.current = now;
      savePosition(mediaIdRef.current, t);
    };

    const onTimeUpdate = () => {
      setCurrentTime(video.currentTime);
      if (video.buffered.length > 0) {
        setBufferedEnd(video.buffered.end(video.buffered.length - 1));
      }
      persistCurrentTime(false);
    };

    const onDurationChange = () => {
      setDuration(video.duration || 0);
      // Duration became known after metadata: retry a pending restore once.
      if (restoredForSrcRef.current !== restoreKey) {
        tryRestore();
      }
    };

    const onPlay = () => {
      setIsPlaying(true);
      setIsBuffering(false);
    };
    const onPause = () => {
      setIsPlaying(false);
      setIsBuffering(false);
      persistCurrentTime(true);
    };
    const onWaiting = () => setIsBuffering(true);
    const onPlaying = () => setIsBuffering(false);
    const onEnded = () => {
      clearSavedPosition(mediaIdRef.current);
      setResumeTime(null);
    };
    const onPageHide = () => {
      persistCurrentTime(true);
    };

    const onDimensionsUpdate = () => {
      if (video.videoWidth && video.videoHeight) {
        setVideoDimensions({ width: video.videoWidth, height: video.videoHeight });
        setAspectRatio(video.videoWidth / video.videoHeight);
      }
    };

    const disableNativeTextTracks = () => {
      if (video.textTracks) {
        for (let i = 0; i < video.textTracks.length; i++) {
          video.textTracks[i].mode = "disabled";
        }
      }
    };
    disableNativeTextTracks();
    if (video.textTracks) {
      video.textTracks.addEventListener("addtrack", disableNativeTextTracks);
    }

    video.addEventListener("timeupdate", onTimeUpdate);
    video.addEventListener("durationchange", onDurationChange);
    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPause);
    video.addEventListener("waiting", onWaiting);
    video.addEventListener("playing", onPlaying);
    video.addEventListener("ended", onEnded);
    video.addEventListener("loadedmetadata", onDimensionsUpdate);
    video.addEventListener("resize", onDimensionsUpdate);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onPageHide);

    return () => {
      // Flush the latest position so a refresh mid-playback resumes.
      try {
        const t = video.currentTime;
        if (Number.isFinite(t) && t >= 1 && !video.ended) {
          savePosition(mediaIdRef.current, t);
        }
      } catch {
        // Ignore flush failures on unmount.
      }
      abortController.abort();
      if (video.textTracks) {
        video.textTracks.removeEventListener("addtrack", disableNativeTextTracks);
      }
      video.removeEventListener("timeupdate", onTimeUpdate);
      video.removeEventListener("durationchange", onDurationChange);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("waiting", onWaiting);
      video.removeEventListener("playing", onPlaying);
      video.removeEventListener("ended", onEnded);
      video.removeEventListener("loadedmetadata", onDimensionsUpdate);
      if (onHlsLoadedMetadata) {
        video.removeEventListener("loadedmetadata", onHlsLoadedMetadata);
      }
      if (onNativeLoadedMetadata) {
        video.removeEventListener("loadedmetadata", onNativeLoadedMetadata);
      }
      video.removeEventListener("resize", onDimensionsUpdate);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onPageHide);

      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
  }, [src, autoPlay, mediaId]);

  // Dynamic Quality Switcher: Auto (-1) or Manual (0..N)
  const setQualityLevel = useCallback((levelIndex: number) => {
    if (isNativeModeRef.current) {
      const video = videoRef.current;
      if (!video) return;
      const prevTime = video.currentTime;
      const wasPlaying = !video.paused;

      if (levelIndex === -1) {
        // Return to master ABR playlist
        const masterUrl = masterSrcRef.current;
        const normalizedMaster = typeof window !== "undefined"
          ? new URL(masterUrl, window.location.href).href
          : masterUrl;

        if (video.src !== normalizedMaster && video.src !== masterUrl) {
          video.src = masterUrl;
          video.currentTime = prevTime;
          if (wasPlaying) video.play().catch(() => {});
        }
        setIsAutoLevel(true);
        isAutoLevelRef.current = true;
        setSelectedLevelIndex(-1);
        setCurrentPlayingLevelIndex(-1);
      } else {
        const target = nativeVariantsRef.current.find((v) => v.levelIndex === levelIndex);
        if (target) {
          // Completely safe URL resolution
          const newSrc = resolveMediaUrl(target.uri, masterSrcRef.current);
          const normalizedNewSrc = typeof window !== "undefined"
            ? new URL(newSrc, window.location.href).href
            : newSrc;

          if (video.src !== normalizedNewSrc && video.src !== newSrc) {
            video.src = newSrc;
            video.currentTime = prevTime;
            if (wasPlaying) video.play().catch(() => {});
          }
          setIsAutoLevel(false);
          isAutoLevelRef.current = false;
          setSelectedLevelIndex(levelIndex);
          setCurrentPlayingLevelIndex(levelIndex);
          setCurrentBitrate(target.bitrate || 0);
          if (target.width && target.height) {
            setVideoDimensions({ width: target.width, height: target.height });
            setAspectRatio(target.width / target.height);
          }
        }
      }
      return;
    }

    const hls = hlsRef.current;
    if (!hls) return;

    if (levelIndex === -1) {
      // Return to Dynamic Adaptive Bitrate mode with non-4K capping
      hls.currentLevel = -1;
      if (maxNon4KLevelIndexRef.current !== -1) {
        hls.autoLevelCapping = maxNon4KLevelIndexRef.current;
      }
      setIsAutoLevel(true);
      isAutoLevelRef.current = true;
      setSelectedLevelIndex(-1);
      setCurrentPlayingLevelIndex(-1);
    } else {
      // Guard against manual selection of 4K/HEVC levels on Chrome
      const targetLvl = hls.levels?.[levelIndex];
      if (targetLvl && is4KOrHevcLevel(targetLvl)) {
        console.warn(`[useHlsPlayer] 4K HEVC playback is gated to Apple Safari. Rejecting level ${levelIndex} on non-Safari browser.`);
        return;
      }

      // Seamless next-segment switch (no buffer flush)
      hls.nextLevel = levelIndex;
      hls.currentLevel = levelIndex;
      setIsAutoLevel(false);
      isAutoLevelRef.current = false;
      setSelectedLevelIndex(levelIndex);
      setCurrentPlayingLevelIndex(levelIndex);

      if (hls.levels && hls.levels[levelIndex]) {
        const lvl = hls.levels[levelIndex];
        setCurrentBitrate(lvl.bitrate || 0);
      }
    }
  }, []);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      v.play().catch(() => {});
    } else {
      v.pause();
    }
  }, []);

  const seek = useCallback((timeSec: number) => {
    const v = videoRef.current;
    if (!v) return;
    const target = Math.max(0, Math.min(v.duration || Infinity, timeSec));
    v.currentTime = target;
    // Persist seeks immediately so a refresh right after scrubbing resumes.
    if (Number.isFinite(target) && target >= 1) {
      lastSavedAtRef.current = Date.now();
      savePosition(mediaIdRef.current, target);
    }
  }, []);

  const clearResumeNotice = useCallback(() => {
    setResumeTime(null);
  }, []);

  return {
    videoRef,
    hlsRef,
    isPlaying,
    isBuffering,
    currentTime,
    duration,
    bufferedEnd,
    isReady,
    aspectRatio,
    videoDimensions,
    qualityLevels,
    selectedLevelIndex,
    currentPlayingLevelIndex,
    isAutoLevel,
    currentBitrate,
    resumeTime,
    clearResumeNotice,
    togglePlay,
    seek,
    setQualityLevel,
  };
}
