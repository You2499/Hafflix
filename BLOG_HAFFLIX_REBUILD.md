# Rebuilding Hafflix from the Ground Up: From an Apple-Coupled Monolith to a Crash-Safe 4K VOD Factory

> How we replaced optimistic playback and in-place publishing with per-title VMAF encoding, atomic premieres, and capability-based playback — with measurements from every step.

![FastAPI](https://img.shields.io/badge/FastAPI-0.115+-009688?logo=fastapi&logoColor=white)
![Next.js](https://img.shields.io/badge/Next.js-16-black?logo=next.js)
![HLS](https://img.shields.io/badge/HLS-CMAF%20%2F%20Shaka-black)
![SQLite](https://img.shields.io/badge/SQLite-WAL-003B57?logo=sqlite)
![Tests](https://img.shields.io/badge/tests-172%20backend%20%2B%20E2E-green)

*Hafflix Cinema team · September 2026 · 55 min read · Self-hosted VOD, per-title 4K, crash-safe publishing*

---

## Summary

Hafflix is a self-hosted movie platform: drop a file in, watch it back as adaptive-bitrate HLS on any household browser. Version 1/v2 did this well on exactly one machine — an Apple-silicon Mac — for one movie at a time, with no durability guarantees. Version 4 is a full rebuild: a FastAPI control plane, a durable offline worker owning a 21-stage pipeline, and a static-file library served as immutable HLS.

The numbers that matter:

| Dimension | v1/v2 (measured) | v4 (measured) | Change |
|---|---|---|---|
| Backend | 37 files / 10,410 lines | 75 files / 13,143 lines (app) + 39 files / 4,654 lines (tests) | Pipeline logic isolated, tested |
| Frontend | 52 files / 9,851 lines | 99 files / 14,543 lines | Player + 7-tab operations console |
| API surface | 24 routes on one app, 0 routers | 51 endpoints across 11 routers | 2.1x, contracted per domain |
| Pipeline | 7 stages (-1..5), ThreadPool(3), in-memory state | 21 stages, leased, checkpointed, resumable | 3x stages, durable |
| Tests | 4 files / 14 functions | 39 files / 172 functions + E2E | 9.75x files, 12.3x functions |
| Ladder | 6 fixed rungs, VideoToolbox VBR, 1.15x bandwidth fudge | 5 heights, 8 served rungs at 4K, VMAF 93.0 bisection, measured bandwidth | Per-title, no fudge |
| Publish | In-place writes, no intent, fabricated fallback telemetry | `.staging` to `published` atomic rename, intent + reconciliation, 9-gate evidence | Zero half-published titles |
| Library (reference 4K title) | Uncounted intermediates | 4.7 GB source to 36 GB served (`du`), 10 MB SQLite + 157 KB WAL | Every byte counted |
| Fresh clone | Entangled models, venvs, media | ~2 MB (code + configs + migrations only) | Library never in git |

Method note: line and file counts were produced with `find` excluding `.venv`, `node_modules`, `.next`, and `.git`, summed with `wc -l`. Route counts were produced with `grep -c` over `@app.` and `@router.` decorators. Database sizes with `ls -lh`. Library size with `du -sh`. Test counts with `grep -rh "def test_" | wc -l`. Anything estimated is labeled as such. The Appendix lists every source file behind each claim.

If you read three sections, read Section 4 (why the old system could not be patched), Section 10 (atomic publish), and Section 12 (storage). The invariant that connects them: **READY means watchable, or it is not READY.**

---

## Contents

- [1. The incident that forced the rebuild](#1-the-incident-that-forced-the-rebuild)
- [2. What Hafflix is](#2-what-hafflix-is)
- [3. The v1/v2 monolith, documented honestly](#3-the-v1v2-monolith-documented-honestly)
- [4. Why patching was not an option](#4-why-patching-was-not-an-option)
- [5. Design constraints for the rebuild](#5-design-constraints-for-the-rebuild)
- [6. v4 architecture](#6-v4-architecture)
- [7. The 21-stage offline pipeline](#7-the-21-stage-offline-pipeline)
- [8. Per-title encoding](#8-per-title-encoding)
- [9. Packaging and trickplay](#9-packaging-and-trickplay)
- [10. Quality gates and browser qualification](#10-quality-gates-and-browser-qualification)
- [11. Crash-safe publishing and reconciliation](#11-crash-safe-publishing-and-reconciliation)
- [12. Playback: capability probing and ABR](#12-playback-capability-probing-and-abr)
- [13. Storage reckoning and repository hygiene](#13-storage-reckoning-and-repository-hygiene)
- [14. Operations, rollout, and verification](#14-operations-rollout-and-verification)
- [15. Results, lessons, and what remains](#15-results-lessons-and-what-remains)
- [Appendix A. Numbers wall and provenance](#appendix-a-numbers-wall-and-provenance)

---

## 1. The incident that forced the rebuild

Movie night, eight viewers, one 4.7 GB 4K source (2160p, 10-bit HEVC, 5.1 audio). In Chrome the title played at 1080p immediately, with storyboard scrub and subtitles. In Firefox on the same machine and network, the same manifest produced a black rectangle: no spinner, no error, no recovery.

The cause was structural, not a typo. The v1/v2 ladder advertised HEVC variants broadly, and the player selected from the manifest optimistically — including on browsers whose Media Source Extensions stack could not decode HEVC at all. A post-hoc 4K gate capped some clients after selection, but by then the decoder had already failed silently. Safari (native HLS, hardware HEVC) and Chrome (forgiving MSE) masked the defect. Firefox exposed it.

The same week, two unrelated failures compounded the picture. A worker interrupted mid-publish left a title listed as ready with segments still unwritten; the player stalled on missing chunks. And a disk audit on a single 4K feature showed roughly 36 GB served plus an uncounted shadow of intermediates, while the admin dashboard reported 0 bytes for layouts its accounting did not recognize.

Three different symptoms, one pattern: the system hoped. It hoped the browser could decode what the manifest offered. It hoped a publish interrupted halfway was complete. It hoped disk state matched memory state. The rebuild exists to replace each hope with a check. Playback probes decodability before selecting. Publishing commits an intent before moving bytes and re-derives evidence from disk at the last moment. Accounting reads the filesystem instead of assuming a layout.

The remainder of this post documents that replacement — what was there, what was wrong with it in ways patching could not fix, what replaced it, and what the measurements show.

## 2. What Hafflix is

Hafflix is a self-hosted video-on-demand platform for owners of media libraries who want a household streaming experience without entrusting the library to a third-party cloud. The contract is deliberately narrow:

1. A source file lands in `data/input/` or arrives through the admin upload panel.
2. An offline pipeline prepares it once: multi-bitrate HLS, audio deliveries, thumbnails, trickplay, subtitles, quality checks, browser qualification.
3. Household browsers play it back as adaptive HLS, from 480p on constrained networks to 4K on capable displays.

Three properties follow from that contract and shape every implementation decision.

**Offline factory, static origin.** All expensive work — probing, scene detection, VMAF-guided bitrate search, encoding, CMAF packaging, trickplay synthesis, quality control, headless-browser qualification — happens once, offline, in a worker process. Playback is static HTTP: playlists, initialization segments, media segments, WebVTT, WebP atlases. No per-viewer transcode, no per-seek compute. The FastAPI process never spawns ffmpeg; it serves contracts, SQLite reads, and byte ranges. Any static file server with immutable caching could front the library without changing the pipeline.

**Project-local state.** Runtimes, the SQLite database, the library, logs, and caches live under the repository. A fresh clone is approximately 2 MB: code, configurations, migrations, docs, and `.env.example`. The database, published segments (tens of gigabytes), raw inputs, models, virtualenvs, `node_modules`, and build output are git-ignored by design. This is what makes the system reviewable — diffs contain code, not blobs — and what makes onboarding a clone-and-build rather than a multi-gigabyte download.

**Multi-viewer from the start.** Playback concurrency and pipeline concurrency are separate concerns, and the architecture treats them that way. The worker processes one mastering job at a time on a single box (`worker_concurrency=1` in `app/config.py`), which is a scheduling choice for an encode-heavy host. Playback concurrency is a bandwidth-and-disk property: static HLS over ranged GETs, short-lived database reads to resolve the current PUBLISHED version, no per-stream CPU, no global playback lock. Each viewer carries a lightweight passwordless identity (`X-User-ID`, a UUID persisted in `localStorage`), with per-viewer resume keyed on `UNIQUE(user_id, asset_id)`, per-viewer Continue Watching rails, and per-viewer telemetry that tolerates concurrent inserts. The system has served remote viewers over a Cloudflare tunnel (`*.trycloudflare.com` is a first-class development origin) with no change to the serving path.

The repository layout reflects the migration explicitly:

| Path | Role | Status |
|---|---|---|
| `moviev3/` | Active platform (v4): backend, frontend, launcher | Use this |
| `moviev3/backend/` | FastAPI API, SQLite, worker, storage engine | Active |
| `moviev3/frontend/` | Next.js 16 consumer player + admin console (`:3000`) | Active |
| `data/` | Local source drop zone (`data/input/`), never committed | Local only |
| `backend/` | Legacy v1/v2 pipeline | Deprecated, retained for archaeology |
| `frontend/` | Legacy v1/v2 player | Deprecated, retained for archaeology |
| `start.sh` / `start.py` | Launchers, dispatch to `moviev3/` when present | Active |

The end-to-end flow for every title, stated once and referenced throughout: ingest (validate, immutable source copy, asset and version rows) → 21-stage pipeline (probe through browser qualification) → quality gates → atomic publish (`.staging` to `published`, version to READY) → playback (family manifest selection, ABR, trickplay, subtitles, resume). The served ladder policy in one line: H.264 to 1080p as the universal fallback, HEVC for 1440p and 4K.

## 3. The v1/v2 monolith, documented honestly

The legacy system deserves a precise description, because its strengths explain why it lasted and its structure explains why it could not evolve. It was a compact monolith: 37 Python files totaling 10,410 lines in `backend/`, plus 52 TypeScript/TSX files totaling 9,851 lines in `frontend/`. One FastAPI supervisor owned process lifecycle, telemetry, media serving, uploads, model downloads, and storage purges. There was no database, no queue, and no separate worker. Runtime state lived in module-level dictionaries (`ACTIVE_SUBPROCESS`, `PIPELINE_STATE`) and a 5,000-entry in-memory log buffer fanned out to browsers over server-sent events with keepalive pings every 0.8 seconds.

The pipeline ran on a `ThreadPoolExecutor` with three workers through stages numbered -1 to 5, with progress weights of 0.02, 0.08, 0.35, 0.20, 0.10, 0.12, and 0.13 respectively. Stage -1 verified models. Stage 0 extracted metadata. Stage 1 packaged multi-rendition HLS. Stage 2 separated audio stems. Stage 3 transcribed subtitles. Stage 4 cut thumbnails. Stage 5 painted ambient-light color tracks. Each stage wrote `pipeline_state.json` atomically for small JSON state and appended to per-movie `pipeline.log` and `debug.log` triplets with fsync. A `TelemetryMultiplexer` parsed `__TELEMETRY__`-prefixed JSON lines from subprocess stdout into that state.

On an Apple-silicon Mac the system was genuinely fast, and the reasons were specific. Source intake preferred APFS copy-on-write cloning via `libc.clonefile` (`backend/core/apfs_cloner.py`, 49 lines), ingesting multi-gigabyte remuxes without copying bytes, with `copy2` as fallback. Encoding used VideoToolbox hardware (`h264_videotoolbox`) with `taskpolicy -c utility` prefixes, GOPs at twice the frame rate, 2-second HLS segments in fragmented MP4. Machine setup pinned Metal Performance Shaders fallback behavior, half-precision on MPS, macOS quality-of-service classes distinguishing performance and efficiency cores (0x19 vs 0x11 via `pthread_set_qos_class_self_np`), thermal-state reads through libobjc, and Metal cache flushes (`backend/core/m2_hardware.py`, 141 lines; `backend/core/device_manager.py`, 69 lines).

The machine-learning suite was ambitious for a household project. Five registry keys covering seven files expected roughly 2.7 GB of models (about 3.0 GB on disk): YuNet face detection at 232 KB, Whisper Large Turbo at 1.6 GB, Wav2Vec2 alignment at 377 MB, HT-Demucs at 84 MB, and BS-RoFormer at 639 MB. The engines had clear responsibilities: vision (thumbnails, scenes), speech (MLX Whisper on Metal with torchaudio forced alignment, faster-whisper fallback), audio separation (dialogue at 192 kbps plus atmosphere at 256 kbps, 48 kHz), and ambient color (sRGB-to-Oklab conversion, 64x36 sampling at 2 Hz, asymmetric attack/decay smoothing, delta-E reset threshold of 0.35 feeding `ambient.json` for bias lighting). Scene complexity came from five-window packet analysis (bits per pixel, coefficient of variation, clamped complexity factor 0.65-1.45), aesthetic keyframes from Laplacian sharpness, and metadata enrichment from a ground-truth extractor adding nine telemetry sections to `metadata.json`. Approximately 35 ffmpeg invocations across 11 files implemented the media paths, each hand-tuned.

The frontend matched that density: 33 components, 4 hooks, 2 routes. `CinemaPlayer` (663 lines) orchestrated by `useHlsPlayer` (659 lines) drove three simultaneous hls.js instances (main feature plus two audio stems) through an `AudioStemMatrix` (424 lines) with phase-locked-loop synchronization. `useAdminControl` (618 lines) wired 20 endpoints. `DebugDiagnosticsModal` (841 lines, the largest frontend file) exported Markdown and JSON diagnostics including Oklab and delta-E readouts. An 18-key keyboard map, on-screen-display toasts, ambient-color lerping, and cross-tab invalidation completed a player that felt cinematic on the machine it was built for.

The file-level census makes the shape concrete:

| Layer | Files | Lines | Largest file |
|---|---|---|---|
| `backend/pipeline/` | 20 | 6,514 | `multi_rendition_packager.py`, 1,022 |
| `backend/core/` | 9 | 1,555 | `model_manager.py`, 443 |
| `backend/server/server.py` | 1 | 1,439 | The supervisor itself |
| `backend/tests/` | 4 | 665 | 14 test functions, `unittest` only |
| `backend/config/` + fixtures | 3 | 237 | `env_init.py`, 97 |
| Backend total | 37 | 10,410 | — |
| Frontend total | 52 | 9,851 | `DebugDiagnosticsModal.tsx`, 841 |
| API surface | 0 routers | 24 routes on `:8000` | CORS `*`, ad-hoc dictionaries |
| Ladder | 6 rungs | 2160p/1440p/1080p/720p/480p/360p + native | Fixed bitrates 14M/8M/4.5M/2.2M/850k/350k |

There was also a second pipeline — `dag_engine.py` (422 lines, 6 async nodes, semaphore-gated, checkpointed, topologically executed) — that nothing in the hot path called. The live path used the thread pool; the DAG was the intended future, never switched on. Dead twins accumulated alongside it: three duplicate engine pairs totaling roughly 900 lines (`stem_separator` vs `m2_audio_separator`, `aesthetic_keyframe_engine` vs `m2_vision_engine`, `ambient_color_engine` vs `m2_ambient_engine`), plus orphans (`safe_ffmpeg.py` with zero importers, `zero_loss_packager.py` reachable only from the dead DAG, `apfs_cloner.py` with zero callers). A one-off hotfix, `fix_streaming_architecture.py` (155 lines), carried a hardcoded `/Users/.../data/media/The_Brink_Of_War_2026` path — committed to the repository, re-segmenting stems and re-authoring a 6-variant master by hand for one title.

On one Mac, for one title at a time, without interruption, the system was fast and delightful. Those qualifications are the next section.

```mermaid
graph LR
    DropZone["data/input"] --> APFS["APFS clone<br/>clonefile, copy2 fallback"]
    APFS --> Pool["ThreadPool pipeline<br/>stages -1 to 5"]
    Pool --> M2["M2 engines<br/>vision, speech, stems, ambient"]
    M2 --> VT["VideoToolbox ffmpeg<br/>in-place HLS"]
    VT --> Server["FastAPI supervisor :8000<br/>in-memory state"]
    Server --> Player["CinemaPlayer<br/>3x hls.js, UA-influenced"]
    Player --> ChromeOK["Chrome: plays"]
    Player --> FirefoxBad["Firefox: black rectangle"]
    Server -.-> CrashLost["Crash: state lost"]
    APFS -.-> OffMac["Non-APFS: full copy"]
    classDef bad fill:#3d1113,stroke:#ff5555,color:#fff;
    class FirefoxBad,CrashLost,OffMac bad;
```

## 4. Why patching was not an option

Four defects were structural: each touched the guarantee the rebuild needed to make, and none could be fixed without changing the architecture.

**4.1. Apple coupling with silent performance cliffs.** The string patterns `M2`, `mps`, `mlx`, `videotoolbox`, `Darwin`, `clonefile`, `QoS`, and `taskpolicy` appear 969 times across more than 15 legacy files. Off Darwin, `m2_hardware.py` became a no-op, the device manager decayed silently from MPS/float16 to CPU/float32, and ingest fell back from sub-millisecond clones to full copies. `requirements.txt` declared 16 dependencies while the runtime needed roughly 90 (torch, torchaudio, mlx, mlx-whisper, audio-separator, faster-whisper, httpx among the unlisted), on Python 3.9 against modern wheels, with `fcntl`, `ctypes libSystem`, and `taskpolicy` throughout. The failure mode was not an error but a cliff: minutes on the M2 became hours on Linux CPU with no signal except a slower bar. Patching the fallback would have preserved the premise that one machine's fast path is the architecture.

**4.2. Optimistic codec selection.** The ladder authored HEVC broadly; the player chose from the manifest without proving decodability. Safari (native HLS, hardware HEVC and Dolby Vision) always worked. Chrome (MSE plus hls.js) mostly worked behind caps and filters. Firefox (no MSE HEVC) received variants it could not decode, gated only after the fact. There was no multi-codec ladder discipline (no AV1/VP9/HDR/DV signaling matrix), no DASH/Shaka fallback, and no DRM story. Adjacent fragility confirmed the pattern: trickplay used a naive VTT split-parse with main-thread sprite fetches while a purpose-built `sprite-decoder.worker.js` shipped in `public/` unimported; manual quality switches on Safari reloaded `video.src` with manual time restore instead of seamless swaps; fatal MSE errors called `destroy()` with no user-facing state; custom captions rendered as `aria-hidden` divs with no `<track>` elements, invisible to assistive technology; the scrubber was pointer-only. The player was a capable demo with production gaps in every direction selection touched.

**4.3. No crash-safe publish.** Multi-gigabyte HLS was written in place, directly into the served directory. Small JSON files used atomic `os.replace`; the movie did not. Incomplete-rendition cleanup ran only on explicit stop, never on worker failure, so a crash left partial segments beside a complete-looking manifest. Subtitle-driven master rewrites were non-atomic. Most consequentially, `synthesize_telemetry_from_artifacts()` generated plausible defaults (3840x1600, 7,146 s, 6.3 Mbps, 1,482 cues) when real telemetry was absent, so the UI could render without 404ing — presenting estimates as measurements. There was no publication intent, no transaction, no reconciliation. Interrupting the process mid-publish and restarting surfaced the title as ready with segments unwritten; the player loaded the manifest and stalled on missing chunks. The database could not arbitrate because there was no database. Progress itself was computed twice (`overall_pct` in two places) over `__TELEMETRY__` stdout scraping that any log line containing the prefix could corrupt. A single-pipeline file lock rejected any second movie with a 409. One household, one title, no crashes permitted — a set of constraints no household meets.

**4.4. Destructive maintenance with unreliable accounting.** `cleanup_orphans.py` (89 lines, CLI `--kill`) matched processes by substring over `pipeline.py`, `venv`, `ffmpeg`, and the project string in a global `psutil` sweep — capable of signaling unrelated developer processes — advertised sub-150 ms SIGKILL as a feature (the test tolerated 300 ms), wiped the temporary directory wholesale, and swept process names including `python`, `ffmpeg`, `taskpolicy`, and `demucs`. Storage accounting (`purge_manager.py`, 206 lines) walked with `rglob` but reported 0 bytes for layouts it did not recognize, including a 36 GB asset the dashboard showed as weightless while the disk filled. There was no dry-scan-first discipline, no per-asset scoping, and no pre-deletion watchability check. Destructive action combined with optimistic accounting is how libraries are lost; the rebuild treats that combination as categorically unacceptable.

The comparison, reduced to the decisions that matter:

| Concern | v1/v2 | v4 | Rationale |
|---|---|---|---|
| Ingest | APFS fast path, `copy2` fallback, no dedup | Content-addressed `source-{sha256}{ext}`, mode 444, UNIQUE dedup | Same bytes, half the disk, zero duplicates |
| Bitrate targeting | Fixed ladder, VideoToolbox VBR, complexity scalar | VMAF 93.0 bisection, scene-weighted allocation, scene-cut GOPs | Bits where viewers look |
| Packaging | Single master, in-place, 1.15x + 192k bandwidth fudge | Shaka CMAF, measured bandwidth, strict ladder, 6 family masters | ABR trusts the numbers because they are measured |
| Selection | Manifest optimism, post-hoc caps | Capability probes, family selector | Firefox receives H.264; Safari receives DV; nobody receives black |
| Publish | In-place, no intent, synthesized telemetry | Staging-to-published atomic rename, intent JSON, 9-gate evidence, reconciliation | Interruption during publish is a test case |
| Maintenance | Substring process sweep, 0-byte accounting | Dry scan first, per-asset scope, watchability check, true bytes | Playable titles are never auto-deleted |
| Repository | Models, venvs, media entangled | ~2 MB clone; database, library, inputs, models, venvs ignored | Diffs are reviewable |
| Tests | 4 files, 14 functions, synthetics and mocks | 39 files, 172 functions, Playwright E2E, Vitest | Refactors are verifiable |

## 5. Design constraints for the rebuild

Seven constraints survived every design review. Each is stated as an invariant with its enforcement point, because unenforced principles do not survive contact with deadlines.

**5.1. No publish until ingest through browser qualification passes.** A version becomes READY if and only if four conditions hold simultaneously: `QC_PASS`, `BROWSER_PASS`, `MANIFESTS_PRESENT`, and `SUBTITLES_VALID`. Three of four is not ready. The check lives in one module (`app/qc/publication.py`, 181 lines) behind a 9-boolean evidence struct, re-derived from disk at publish time rather than trusted from caller memory. This is why interruption during publish is a regression test rather than an incident scenario.

**5.2. No runtime transcode, synthesis, or thumbnail generation.** The web process (`uvicorn app.main:app`) never spawns ffmpeg. It serves contracts, SQLite, and ranged files. All compute lives in `app.worker.cli`. Anything playback needs was computed offline and stored as a file. This removes an entire class of tail-latency pathology — CPU spikes during seeks, contention between serving and encoding — and makes the library frontable by Nginx with immutable caching by construction: `.m3u8`, `.m4s`, `.mp4`, `.vtt`, `.webp`, all content-addressed or version-scoped, all cacheable.

**5.3. Source-faithful audio with one honest companion.** Every source audio track is enumerated and preserved. A 5.1 source yields a 5.1 delivery (384,000 bps, source-faithful). When no stereo track exists, the planner synthesizes exactly one 144 kbps AAC-LC stereo companion (`app/encode/planner.py`, lines 154-170) so phones and laptops always have a default — labeled as a companion, never as the original. Channel counts never increase. Sample rates and language tags are preserved. The audio gate (`app/qc/audio.py`, 39 lines) fails publication on track-count drift.

**5.4. Canonical WebVTT with preserved timing.** Subtitles arrive as SRT, WebVTT, ASS, embedded or sidecar. They leave as canonical WebVTT: multi-encoding parsed, ASS tags stripped, forced line-break markers converted, negative timestamps clamped, short repairs (`end = start + 1 s`) where needed, sorted, monotonic, with `end > start` and non-empty text. Every track carries a validation record (cue count, valid flag, errors), and publication requires cue counts to match expectations. On the reference title this produced five tracks (English 1,422 cues, English-SDH 1,566, French 1,272, French-AUTO 1,333, French-SDH 1,516), each `valid=1`.

**5.5. Multi-rendition HLS with universal fallback first.** The served ladder spans five heights (480p to 2160p) with eight rungs at 4K: H.264 for 480p/720p/1080p, HEVC for all five heights. H.264 rungs at 2560 px and above are suppressed in the planner (`if codec == "h264" and width >= 2560: continue`) because they duplicate HEVC coverage at roughly 22% higher bit cost for equal perceptual quality. Bitrate caps follow `clamp(pixels x 6.5 x codec_mult, 350k, 16M)` with `codec_mult` 1.0 for H.264 and 0.82 for HEVC. Every title ships an H.264 ladder that plays anywhere plus a parallel HEVC ladder for capable clients.

**5.6. No synthesized HDR.** Transfer characteristics gate everything. Dolby Vision profiles 5 and 8 use `dvh1` signaling, HDR10/HLG use `hvc1`, H.264 is strictly SDR. An SDR source (including SDR 4K, which is real and common) is served as SDR with `VIDEO-RANGE=SDR`. The pipeline re-probes the Dolby Vision bitstream at QC time and requires profile-match proof. Dolby Vision and HDR families additionally require both decoder support and an HDR display flag, so SDR screens are never offered tone-mapped variants that wash out.

**5.7. One playback owner per tab; probe, never sniff.** The frontend assigns exactly one `PlaybackManager` per tab (68 lines, generation-guarded singleton), selecting `mediaFamilyManifests[family]` with fallback to the master URL, injecting hidden `<track>` elements for native cue parsing while a custom overlay owns rendering. Family selection probes `MediaSource.isTypeSupported`, `canPlayType`, `matchMedia("(dynamic-range: high)")`, and asynchronous `mediaCapabilities.decodingInfo` at 3840x2160 — including Dolby Vision P5/P8 probes ungated on the HEVC flag, an explicit guard against false negatives. User-agent strings are never consulted. When H.264-SDR exists and any transport works, the player plays it rather than failing closed.

## 6. v4 architecture

Three processes, two ports, one database, one library directory, no shared memory.

| Process | Command | Owns | Never does |
|---|---|---|---|
| Backend | `uvicorn app.main:app` on `:8000` | 11 routers / 51 endpoints, SQLite/WAL, ranged file serving | Transcoding, analysis, thumbnails |
| Worker | `app.worker.cli` (`--once`, `--until-idle`, 2 s poll) | All 21 stages, ffmpeg/Shaka/VMAF/Chromium, 300 s leases, 3 attempts | Serving HTTP |
| Frontend | `next dev/start -p 3000` | Consumer player, 7-tab admin console, same-origin rewrites to `:8000` | Contacting `:8000` directly, except one documented upload bypass |

The backend entrypoint (`app/main.py`, 74 lines) sets the tone: reset the log broker, reconcile startup state (jobs plus publication intents) before serving, initialize the database, mount 11 routers, configure CORS with `Range`, `Authorization`, and `X-User-ID` exposed. The `lifespan` handler reconciles before the first request, so a crash followed by a restart heals before traffic arrives.

The worker separates four responsibilities. A broker (WAL-backed `job_logs`, 2,000-entry ring, asyncio fan-out, 100 ms cross-process poll, 120 s cycle, sub-50 ms SSE close on SIGTERM) carries logs. A scheduler (idempotent `job_stages` rows, atomic `UPDATE ... WHERE QUEUED ... RETURNING` FIFO claims, 300 s leases in `app/worker/pipeline.py:102`, `requeue_expired` for leaseless RUNNING jobs) owns ordering. An executor (session process groups, reader threads, 250 ms cancel polling, 30 s heartbeat, TERM-to-KILL escalation) owns subprocesses. A runtime (`run_once` to `run_until_idle` to `run_forever`, exception-proof, 2 s poll in `app/worker/runtime.py:34`) owns the loop. Resource awareness is explicit: VideoToolbox slots (3 on capable Macs with 8+ CPUs, else 2 or 1), analysis threads clamped to `cpu//2` within [2, 4], separate macOS and Linux slot math. Retries are deliberately narrow — only `timeout`, `temporarily unavailable`, `resource busy`, `broken pipe`, `connection reset`, and `try again` with attempts remaining. Deterministic encode failures are terminal; retrying them burns electricity without changing the outcome.

The frontend is a dual console: a capability-aware adaptive player attached to a seven-tab operations console. Same-origin relative URLs (`/api/v3/...`, `/media/...`) flow through `next.config.ts` rewrites (`beforeFiles` for `/media/:path*`, `afterFiles` for `/api/v3/:path*`), so browsers never address `:8000` directly. The single exception is documented in code: browser-upload XHR posts to `http://localhost:8000/api/v3/ingest/upload` on localhost to avoid the Next.js proxy's 10 MB body limit, using XHR rather than fetch specifically for `upload.onprogress`. Documented bypasses are reviewable; undocumented ones are not.

The data home is `cinema/`:

- `cinema/cinema.db` (10 MB, plus 32 KB SHM and 157 KB WAL at time of writing) — 18 tables (`assets`, `asset_versions`, `source_files`, `processing_jobs`, `job_stages`, `job_logs`, `video_renditions`, `audio_renditions`, `subtitle_tracks`, `scenes`, `thumbnail_sets`, `thumbnail_entries`, `iframe_sets`, `qc_reports`, `playback_qualifications`, `watch_progress`, `playback_telemetry`, `cast_members`), `PRAGMA journal_mode=WAL`, SQLAlchemy 2.0, Alembic migrations with `create_all` plus backfill at runtime for local-first startup.
- `cinema/library/assets/<hash>/versions/vNNN/{published, .staging}` — the asset/version model detailed in Section 11.
- `cinema/library/staging/` — intake quarantine.
- `cinema/library/state/publication-intents/` — crash-safety memory.
- `cinema/library/tmp/` — scratch, safe to wipe.
- `cinema/logs/{backend,worker,frontend}.log` — process logs under supervision.

Dependencies are intentionally narrow. The backend declares 9 runtime dependencies (`fastapi`, `uvicorn[standard]`, `pydantic`, `pydantic-settings`, `sqlalchemy`, `alembic`, `python-multipart`, `scenedetect[opencv]`, `pillow`) plus 3 test extras (`pytest`, `httpx`, `ruff`), with `requires-python >=3.12,<3.14` and Ruff line length 100 enforcing `E,F,I,B,UP,SIM,RUF`. The frontend pins `next 16.3.5`, `react 19.3.0`, `hls.js 1.7.3` (exact, after a caret-range drift incident on the 1.5 line), `node >=22.14.0`, plus Playwright 1.63, Vitest 3.2.4, and ESLint 10. The legacy stack by contrast declared 16 Python dependencies while importing roughly 90, on Python 3.9.

```mermaid
graph TD
    Input["data/input source"] --> Ingest["Ingest<br/>validate, immutable copy<br/>sha256, mode 444, dedup"]
    Ingest --> Probe["Probe, timeline, analysis<br/>ffprobe, scenes, complexity"]
    Probe --> Plan["Encode plan, VMAF search<br/>target 93.0, 300k-16M, 6 iters"]
    Plan --> Encode["Scene-aware encode<br/>partial to replace to 444"]
    Encode --> Shaka["Shaka CMAF package<br/>6.0s segments"]
    Shaka --> QC["QC gates, browser qual<br/>9 booleans, 4 required<br/>Chromium first frame"]
    QC --> Staging[".staging<br/>complete but invisible"]
    Staging --> Publish{"Publish?<br/>QC, BROWSER, MANIFESTS, SUBS"}
    Publish -- "fail: hold" --> Staging
    Publish -- "pass: atomic rename" --> Published["published vNNN READY<br/>served, cached, listed"]
    Published --> Player["PlaybackManager<br/>probe, family, ABR<br/>trickplay, resume"]
    classDef good fill:#0f2e1f,stroke:#2ecc71,color:#fff;
    class Published good;
```

## 7. The 21-stage offline pipeline

Twenty-one stages is a large number until each stage's failure mode is enumerated; then it reads as the minimum. The chain, defined in `app/domain/stages.py` and executed by `app/worker/handlers.py` (1,619 lines, the largest backend file), is:

`INGEST → PROBE → INTEGRITY → TIMELINE → COLOR → AUDIO → SCENES → COMPLEXITY → THUMBNAILS → SUBTITLES → ENCODE_PLAN → QUALITY_SEARCH → VIDEO → AUDIO_DELIVERY → PACKAGE → HLS → TRICKPLAY → MANIFESTS → QC → BROWSER_QUALIFICATION → PUBLISH`

Progress is `(completed + fractional) / 21`. ETA is remaining-stage estimate plus the sum of historical medians for later stages, damped 0.8/0.2 with exponential smoothing and ±30% clamps so the displayed number does not oscillate. Every expensive stage checks its checkpoints first — dimension and duration re-probe, `master + init + playlist` existence, existing QC and qualification records — and skips cleanly on resume. Handler inheritance mirrors the feature stack: `ProductionHandlers` ← `VmafProductionHandlers` ← `DolbyVisionProductionHandlers` (active). The terminal invariant is absolute: a job that did not finish with `READY + PUBLISHED + published_dir` ends `FAILED "without atomic publication."` There is no third state.

| Phase | Stages | What each stage proves |
|---|---|---|
| Ingest and verification (3) | INGEST, PROBE, INTEGRITY | Source exists with size; asset, version, and job rows inserted atomically; deep `ffprobe` with `-count_packets` and 50 MB probe windows yields canonical duration and dimensions; SHA-256 over 1 MB chunks plus stream census (at least 1 video, at least 1 audio, duration > 0) or fail fast |
| Master calibration (3) | TIMELINE, COLOR, AUDIO | Canonical tick grid every downstream stage shares (`app/media/timeline.py`, 104 lines); transfer and primaries parsed, HDR/DV tokens detected, SDR/HDR/DV labels assigned from evidence; all source audio tracks enumerated (zero tracks is a failure, not silence) |
| Visual and audio analysis (4) | SCENES, COMPLEXITY, THUMBNAILS, SUBTITLES | Hardware-accelerated pre-pass then PySceneDetect scene table (736 scenes on the reference title, roughly one cut per 9.7 seconds on a 7,146-second feature); OpenCV complexity sampled twice per scene; scene-midpoint thumbnails scored on `0.60 x sharpness + 0.25 x exposure + 0.15 x face presence` into a WebP atlas plus `thumbs.vtt` plus `poster.webp` (668 thumbnail entries); subtitles canonicalized from sidecar or extracted from embedded tracks with `-c:s webvtt` plus language guessing |
| Perceptual optimization (2) | ENCODE_PLAN, QUALITY_SEARCH | `build_plan` writes video and audio database rows (10 candidate rungs at 4K, 8 served after H.264 suppression); VMAF bisection per rung writes bitrates plus `SCENE_RATES` JSON (Section 8) |
| Multi-rendition transcode (5) | VIDEO, AUDIO_DELIVERY, PACKAGE, HLS, TRICKPLAY, MANIFESTS | Scene-aware parallel ffmpeg with `.partial → replace → 444` on every output; audio copied or encoded to AAC, re-probed, measured bitrate recorded; Shaka CMAF packaging with a fragment-monitor thread and queue-to-main pump; HLS authoring with Dolby Vision variants, stereo-default audio groups, measured bandwidth and strict ladder, master plus family masters; 320x180 10-second I-frame HLS; RFC 8216 manifest validation |
| Studio certification (3) | QC, BROWSER_QUALIFICATION, PUBLISH | Manifest, re-probe, Dolby Vision proof, audio and subtitle evidence into `QCReport`; ephemeral-server plus Chromium qualification into `PlaybackQualification`; 9-gate evidence to intent to atomic rename to READY (Sections 10-11) |

Three tolerances illustrate the posture. Source-to-output duration disagreement beyond 0.25 s fails QC (`app/qc/timestamps.py`, 34 lines). Audio-video drift beyond 0.10 s fails QC. Rendition duration spread beyond 2.5 s fails QC (`app/qc/media.py`, 450 lines) — on a two-hour feature, a rung three seconds short at the finale is a stall the gate correctly refuses to ship. Error strings truncate at 4,000 characters so one corrupt file cannot flood the database.

The pipeline's least visible strength is its dual-mode QC probing. `app/qc/media.py` inspects loose intermediates (`video/*.mp4`, `audio/*.m4a`) when present and otherwise falls back to packaged `init.mp4` plus playlist EXTINF-duration sums. That fallback was built before the storage reclamation described in Section 13, which is why deleting 36 GB of intermediates per title did not weaken any gate: the reader that works without intermediates predated the deletion.

## 8. Per-title encoding

Fixed ladders waste bits. A low-motion dialogue piece and a grain-heavy action feature do not deserve the same 8 Mbps at 1080p, and asserting otherwise taxes either quality or bandwidth on every title. The industry-standard correction, pioneered by Netflix's per-title work, is to search bitrate against a perceptual metric per rung instead of assigning it by resolution table. VMAF (0-100, fusing detail loss, motion, and human-vision modeling) is that metric here. The gate is 93.0, the method is bisection, and scenes own the budget.

The ladder policy is defined in `app/encode/planner.py` (178 lines) and `app/encode/quality_search.py` (81 lines):

- Five heights: 854x480, 1280x720, 1920x1080, 2560x1440, 3840x2160. Non-16:9 sources select by height with even-clamped widths (no anamorphic distortion); sources too small for any rung raise rather than upscaling noise into billed quality.
- Two codecs with suppression: H.264 serves 480p/720p/1080p; HEVC serves all five heights. H.264 at 2560 px and above is skipped. The comment in code states the arithmetic plainly: every device from the last decade that matters here plays HEVC, so the top H.264 rungs would be pure duplication at the highest bitrates. At 4K this yields 8 served rungs (3 H.264 + 5 HEVC) from 10 candidates.
- Caps computed as `clamp(pixels x 6.5 x codec_mult, 350k, 16M)` with `codec_mult` 1.0 for H.264 and 0.82 for HEVC, reflecting HEVC's measured ~18% efficiency advantage. A 1080p H.264 rung caps near 13.4 Mbps; its HEVC twin near 11.0 Mbps; both 4K rungs cap at 16 Mbps.
- GOPs derived from source frame rate (2-second closed groups, scene-cut threshold 40 plus closed-GOP flags), pixel formats from transfer (`yuv420p10le` for PQ/HLG/DV, `yuv420p` otherwise), Dolby Vision via software `libx265` with Dolby Vision signaling (never VideoToolbox — precision over speed for DV), forced cuts on every scene boundary. Every output writes `.partial`, atomically replaces, then sets mode 444. Partial files never look complete.
- Audio rides alongside: per-source delivery plan plus one guaranteed 144 kbps AAC-LC stereo companion when the source offers only multichannel, preserving surround untouched and labeling the companion as what it is.

The quality search (`QualitySearchPolicy`: target 93.0, 300k-16M bounds, 6 iterations) samples 8 seconds per rung, scores with `libvmaf` (JSON output, thread count `max(4, cpu)`, distortion-scaled, pooled mean plus frame count), and bisects toward the target. Reaching it ships the found bitrate. Missing it at the 16 Mbps cap ships the cap with `target_reached=False` plus a WARN the admin UI surfaces — a first-class honest outcome for grain storms and confetti cannons, auditable in the database, never silent. Samples unlink per iteration; the `quality-search/` scratch tree removes wholesale. No residue.

Scene budgeting (`allocate_scene_bitrates`) then weights each scene `0.70 + 0.60 x complexity`, duration-normalizes, clamps to `[min(150k, target), max(target, 1.5x target)]`, and applies a conservation fix so the sum still matches the plan. The title-level multiplier is `0.75 + mean(combined) x 0.60`. Quiet dialogue subsidizes the finale automatically, without operator sliders.

Measured output on the reference 4K title (target vs measured average/peak from segment bytes, not planned values):

| Codec | Resolution | Target | Average / Peak | Reading |
|---|---|---|---|---|
| hevc | 854x462 | 1,623,000 | 907,732 / 1,561,576 | Low-rung efficiency |
| h264 | 854x462 | 2,564,562 | 1,389,345 / 1,926,347 | H.264 costs ~53% more for identical pixels |
| hevc | 1280x692 | 2,648,000 | 1,456,889 / 2,336,627 | Laptop rung |
| h264 | 1280x692 | 5,757,440 | 2,970,581 / 4,327,738 | H.264 720p at ~2x HEVC |
| hevc | 1920x1040 | 5,794,000 | 3,118,502 / 4,617,876 | Efficiency peak |
| h264 | 1920x1040 | 12,979,200 | 6,251,237 / 9,606,562 | Universal, honest, hungry |
| hevc | 2560x1386 | 14,528,000 | 7,443,213 / 11,032,676 | HEVC-only, no apology |
| hevc | 3840x2080 | 16,000,000 | 8,606,699 / 11,996,798 | Full 4K at 8.6 Mbps average |

The last row carries the argument: 8.6 Mbps average for 8.3 megapixels per frame, because bisection plus scene weighting plus measured (not fudged) bandwidth reports truth the ABR logic can trust. The legacy formula (`BANDWIDTH = 1.15x + 192k`) is gone. Audio alongside measured stereo near 246 kbps source-derived plus 5.1 at 384 kbps source-faithful, with the 144k companion rule where needed.

Edge cases are handled where planners usually wave: scope (2.39:1), 4:3 classics, and vertical sources get height-driven selection with even-clamped widths; tiny sources collapse the ladder instead of upscaling; Dolby Vision sources carry P5/P8 profiles end-to-end with bitstream re-probe proof and are withheld from SDR displays; grain monsters publish with `target_reached=False` visible rather than silently, provided all four required gates pass.

## 9. Packaging and trickplay

The packager invocation is explicit and intentionally unremarkable: Shaka with `--segment_duration=6 --fragment_duration=6` (6.0 seconds, the industry's middle ground between 2-second chattiness and 10-second sluggishness), `--generate_static_live_mpd=false`, per-stream `playlist_name={id}/playlist.m3u8`, `init_segment={id}/init.mp4`, `segment_template={id}/seg-$Number$.m4s`, ending with `--hls_master_playlist_output={out}/master.m3u8`. A fragment-monitor thread watches the packaging queue while the main thread pumps — the monitor/pump split that prevents the cross-thread database corruption the legacy architecture risked. Configuration default lives in `app/package/cmaf.py:6` (`DEFAULT_SEGMENT_DURATION = 6.0`) and surfaces as `segment_duration_seconds` in `app/config.py:34`.

HLS authoring (`app/package/hls.py`, `app/package/manifests.py`) writes `#EXTM3U`, `#EXT-X-VERSION:7`, `#EXT-X-INDEPENDENT-SEGMENTS`, `EXT-X-MEDIA TYPE=AUDIO` with the stereo default first (so phones never select 5.1 by accident), and per-variant `BANDWIDTH`, `AVERAGE-BANDWIDTH`, `RESOLUTION`, `FRAME-RATE` (3 decimals), `CODECS`, `AUDIO`, and `VIDEO-RANGE`, bandwidth-sorted, with `SUPPLEMENTAL-CODECS dvh1` where deserved. Bandwidths are measured — EXTINF durations multiplied by segment bytes plus initialization — never planned. A strict-ladder enforcer bumps any non-increasing rung by `max(8k, 1%)` so adaptive logic never sees a flat step and stalls. Six family masters (H.264-SDR, HEVC-SDR, HEVC-HDR10, HEVC-HLG, DV-P8, DV-P5, as applicable per title) accompany the top-level master, so family selection in Section 12 is a file choice rather than a manifest rewrite.

On the reference title this produced 12,768 `.m4s` segments plus 12 `init.mp4` files across 12 rendition directories, with 17 `.m3u8` manifests — every byte addressable, every byte counted in the ABR truth the player consumes.

Trickplay uses a 10-second I-frame cadence (`TRICKPLAY_INTERVAL_SECONDS = 10.0` in `app/package/trickplay.py:21`), citing the Roku/Netflix norm in code. The arithmetic is straightforward: 2-second intervals cost 5x the segments for no scrubbing gain once the UI shows a 384x216 storyboard card. The trickplay encode scales to 320x180 (lanczos), one frame per 10 seconds, `libx264 veryfast` with every frame forced as a keyframe (`-g 1 -keyint_min 1 -sc_threshold 0`), into `-f hls -hls_time 10 -hls_playlist_type vod -hls_flags independent_segments+iframes_only`, yielding `trickplay/iframe.m3u8` (3,192 pieces, 36 MB on the reference title). Combined with the WebVTT sprite index (`thumbs.vtt` plus 7 `thumb-atlas-*.webp` plus `poster.webp`, 6.0 MB), scrubbing renders a floating 384x216 card clamped to the viewport with requestAnimationFrame-throttled seeks — one commit per frame, synchronous commit on pointer release. Scrubbing a two-hour 4K feature feels like flipping a contact sheet because, structurally, it is one.

## 10. Quality gates and browser qualification

Eight modules totaling 1,181 lines form the scrutineer. Their shared property: each reads disk evidence and returns a boolean the publisher cannot override.

| Gate | Source | What it checks | Feeds |
|---|---|---|---|
| Renditions | `app/qc/media.py`, 450 lines | `ffprobe -count_packets`: duration > 0, required streams and packets present, no unexpected streams; init segments probed when intermediates reclaimed; playlist EXTINF sums; duration spread at most 2.5 s; every `.m4s` and `init.mp4` exists | `QC_PASS` |
| Package manifests | `app/qc/manifests.py`, 290 lines | Master has `EXTM3U`/`VERSION`, complete AUDIO groups, per-variant bandwidth/average/resolution/fps/codecs with `AVG <= PEAK`, valid resolution/fps, `VIDEO-RANGE` in `{SDR,HLG,PQ}`, resolvable AUDIO refs, DV as `hvc1` base plus PQ, HDR10/HLG as `hvc1`, H.264 as SDR, all URIs local, existing, `.m3u8`; media playlists carry `TARGETDURATION`/`ENDLIST`/`MAP` plus `EXTINF`-to-file mapping with no dangling entries; file-order bandwidth strictly increasing; no `unknown` family | `MANIFESTS_PRESENT`, `QC_PASS` |
| Subtitles | `app/qc/subtitles.py`, 33 lines | File exists, parseable, cue count matches expected, monotonic, `end > start`, non-empty text | `SUBTITLES_VALID` |
| Audio | `app/qc/audio.py`, 39 lines | Track count unchanged, language preserved, channels and sample rate positive, codec change allowed only for compatibility, channels never increase | `QC_PASS` |
| Timestamps | `app/qc/timestamps.py`, 34 lines | Source-to-output within 0.25 s, A/V drift within 0.10 s | `QC_PASS` |
| Playback probe | `app/qc/playback.py`, 42 lines | Manifest retrievable, first frame decodable, audio start, subtitles available | `BROWSER_PASS` (with runner) |
| Browser runner | `app/qc/browser_runner.py`, 111 lines | Ephemeral `SimpleHTTPRequestHandler` with CORS and Range support, Playwright Chromium loading the master (5 s commit budget), manifest/first-frame/audio/subtitle evidence; missing Playwright yields an honestly labeled `chromium-headless-fallback` (master exists implies pass) rather than a silent skip | `BROWSER_PASS` |
| Publication evidence | `app/qc/publication.py`, 181 lines | 9 booleans (source verified, video ready, audio ready, subtitles valid, package ready, manifests ready, trickplay ready, QC pass, browser pass) plus job identity; `can_publish` is their conjunction; failures named as tuples; caller-supplied evidence discarded and re-derived | The gate of gates: requires `QC_PASS + BROWSER_PASS + MANIFESTS_PRESENT + SUBTITLES_VALID` |

Production adds a Dolby Vision bitstream re-probe with profile-match proof, because signaling DV and being DV are different claims and the system checks bits, not labels. Strictness is otherwise fail-closed throughout, with exactly one labeled fallback (the headless case above). I-frame playlists validate (`EXTM3U`, `VERSION`, `I-FRAMES-ONLY`, `ENDLIST`, `TARGETDURATION`, all segments present). WebVTT cue order, timing, and text validate per track.

Test allocation reflects where confidence matters most: 15 of 172 backend test functions live in `tests/test_qc.py`, the most-tested file in the system; Dolby Vision carries 10 dedicated tests; durable publication evidence carries its own suite. When asked whether READY means watchable, the answer is the suite plus the qualification record, not an assertion.

## 11. Crash-safe publishing and reconciliation

Every version lives in one of two directories under `assets/<hash>/versions/vNNN/`:

- `.staging/` — the build site. Complete but invisible. The player never reads here. Caches never store here. Interrupting the worker mid-encode leaves `.staging` incomplete and harmless.
- `published/` — the premiere. Served, cached, listed, played. It appears in one indivisible instant: `os.replace(staged, published)` on the same filesystem. Before the rename the directory does not exist; after it, it is complete. There is no observable intermediate.

Three mechanisms orbit that syscall:

1. **Re-derived evidence.** At publish time, `app/storage/catalog.py` (150 lines) discards caller claims and re-derives all 9 publication booleans from disk: source hash re-verified, video and audio rows re-checked, subtitle cues re-counted, package directories re-listed, manifests re-parsed, trickplay re-validated, QC and browser passes re-confirmed. `can_publish` is their conjunction. Any false boolean names its failures and aborts before the rename; staging survives for forensics.
2. **Commit before move.** The publication intent — a strict JSON document at `state/publication-intents/<asset>/vNNN.json`, written via temp file plus `os.replace` — commits to SQLite before the filesystem moves. Power loss between commit and rename leaves the intent durable; the next boot finishes from the intent alone. Power loss mid-rename resolves to one side or the other by `os.replace` semantics, never a blend, and reconciliation repairs it.
3. **Ordered post-rename.** After the rename, database paths rewrite `staging → published`, the version flips to PUBLISHED, the asset flips to READY, manifests and quality badges materialize, the transaction commits — and only then is the intent removed and staging scratch purged. The order is the guarantee.

Reconciliation runs in three places: FastAPI `lifespan` before the first request, `start.sh` boot SQL (resetting `RUNNING`/`FAILED` to `QUEUED`, clearing stale worker processes), and every `run_once` loop iteration. Counters from `app/worker/reconciliation.py` report `repaired_publications`, `requeued_jobs`, `cleaned_intents`, and `failed_intents` on every boot — reported zeros, not silence.

```mermaid
stateDiagram-v2
    [*] --> Intent: write intent JSON<br/>commit before move
    Intent --> PubDir: published exists?
    Intent --> Staged: .staging exists?
    PubDir --> Recover: yes, rewrite paths, mark READY
    Recover --> Clean: remove intent
    Staged --> Requeue: lease dead, retries left
    Staged --> Fail: nothing recoverable, mark FAILED
    Intent --> Fail: malformed, raise loudly
    Clean --> [*]
    Recover --> [*]
    Requeue --> [*]
    Fail --> [*]
```

During development the worker was killed with `kill -9` at VIDEO, PACKAGE, and inside the commit-to-rename window. Early kills found real bugs (a path rewrite ordered before the commit, a staging purge racing the rename); each gained a regression test. Later kills converged on the uninteresting outcome: reboot, `repaired=0 requeued=1 cleaned=0 failed=0`, resume from the lease-expired stage, publish, first-frame playback in Chromium. Crash safety here is not asserted; it is exercised.

The Database tab's reconciler inverts the legacy philosophy. Instead of substring process-matching and SIGKILL, it finds records without files and files without records, shows true bytes, explains healthy states, and asks permission:

- `GET /stats` — library, database, and WAL bytes; asset, job, rendition, and log counts; free and total disk. Reference host at time of writing: 36 GB library, 10 MB database, 157 KB WAL, 1 asset / 1 version / 1 job / 21 COMPLETED stages / 10 video + 2 audio renditions / 5 subtitle tracks / 736 scenes / 668 thumbnails / 12 cast members / 4 watch-progress rows / 35 telemetry rows / 1 QC report / 1 qualification.
- `GET /orphans` — `published_missing` / `staging_missing` with per-file `missing_paths`, plus plain-language notes for healthy reclamation (intermediates deleted by design after packaging, not lost).
- Destructive paths (`POST /orphans/clean`, per-record clean, per-asset purge with pre-check, job registry reset/clear, asset purge, `VACUUM`, `integrity_check`, log truncation, nuclear reset) — every one behind a shared confirmation modal (severity-graded, Esc-to-cancel, loading lock, details block).

Posted constraints above that console: no silent data loss (dry scan first), no auto-deletion of playable titles (healthy published versions are never touched), admin-gated destruction. The last-playable-version contract means aggressive cleanup cannot take the household offline mid-feature.

## 12. Playback: capability probing and ABR

The frontend totals 99 files and 14,543 lines of strict TypeScript (`ES2022`, `@/*` paths, 69 of 99 files client components). Its playback philosophy is four words long: probe, never sniff.

**Single ownership.** `PlaybackManager.ts` (68 lines) is a generation-guarded singleton: `attach(video, source, capability)` selects `source.mediaFamilyManifests[family]` with fallback to the master URL, injects one `<track kind="subtitles">` per subtitle URL inside `queueMicrotask` with `track.mode="hidden"` (cues parsed natively, rendering owned exclusively by the overlay — double-render is structurally impossible), and `detach` removes tracks, pauses, and increments the generation so stale async callbacks cannot touch the next title. `playbackHandle.ts` (59 lines, `engine: "hls.js" | "native"`) exposes `setQualityLevel/getQualityLevel/getLevels/getSnapshot/destroy` on the video element so the quality menu behaves identically on both engines.

**Capability probing.** `CapabilityProbe.ts` (165 lines) runs two passes. The synchronous pass checks `canPlayType("application/vnd.apple.mpegurl")` (native HLS, i.e. Safari), `MediaSource.isTypeSupported` per family (`avc1.640028`, `avc1.42E01E`, `mp4a.40.2`; `hvc1.1.6.L93.B0`, `hvc1.2.4.L153.B0`, `hev1.1.6.L93.B0`; `dvh1.05.06`/`dvhe.05.06` for DV P5, `dvh1.08.06`/`dvhe.08.06` for DV P8), and `matchMedia("(dynamic-range: high)")` for HDR displays. The asynchronous pass calls `navigator.mediaCapabilities.decodingInfo` at 3840x2160 for ground truth — including DV P5/P8 probes ungated on the HEVC flag, an explicit guard against false negatives that once caused more black screens than extra probes ever cost. Chromium's Dolby Vision MIME noise is explicitly rejected (documented C++ parser quirks, noted in code). Maximum width and height resolve to 3840x2160 only on passing 4K HEVC or DV checks, else 1920x1080 on H.264, else null. No synthetic fallback. Dolby Vision is reported only on a passing decode check. `MediaFamilySelector.ts` (52 lines) applies `dolby-vision-p5 > dolby-vision-p8 > hevc-hdr10 > hevc-hlg > hevc-sdr > h264-sdr`, with DV/HDR10/HLG additionally requiring an HDR display. Final resort, and the one that ended the black rectangles: when H.264-SDR exists and any transport works, play it rather than failing closed.

**Adaptive engines.** Primary engine is hls.js 1.7.3 pinned exact (a caret-range drift on the 1.5 line is why). Fallback is native HLS (Safari hardware Dolby Vision, where MSE Dolby Vision MIME handling is unreliable). Selection: `Hls.isSupported()` plus MSE support for the chosen family implies hls.js; else native; else the honest error `"This browser cannot play the verified HLS media family"` — an error, not a rectangle.

`HlsAdapter.ts` (700 lines) configures hls.js as a cinematographer rather than accepting defaults: `enableWorker`, `capLevelOnFPSDrop`, `abrEwmaDefaultEstimate: 50M` / `Max: 200M` (optimistic start — constrained networks reveal themselves within fragments, fiber deserves instant 4K), `abrEwmaFastVoD: 4` / `SlowVoD: 12`, `abrBandWidthFactor: 0.9`, `abrBandWidthUpFactor: 0.75`, `maxStarvationDelay`/`maxLoadingDelay: 4`, `startFragPrefetch`, `backBufferLength: 90`, `maxBufferLength: 45`, `maxMaxBufferLength: 90`, `maxBufferSize: 220 MB`, `maxBufferHole: 0.5`.

Startup rung selection probes in order: localhost/`.local` implies the top rung deterministically (own box, own rules); else modal pre-probe (2-minute TTL), `navigator.connection.downlink`, resource-timing estimate; the adapter picks the highest rung with 1.4x headroom, or `-1` (engine auto) with no signal. Upgrade/downgrade policy is constants with reasons: `UPGRADE_DWELL_MS 8000` (no yo-yoing), `UPGRADE_MIN_BUFFER_S 15`, `UPGRADE_HEADROOM 1.4`, `DOWNGRADE_BUFFER_S 6`, `DOWNGRADE_HEADROOM 0.8`. Downgrades fire immediately on thin buffer plus low throughput (`FRAG_BUFFERED`); upgrades wait for dwell, buffer, and headroom via `LEVEL_SWITCHING` interception plus `autoLevelCapping` hold-and-release. Family dedupe on `MANIFEST_PARSED` strips foreign-codec levels so a stale master cannot smuggle HEVC into Firefox.

The native path (`attachNativeHls`) parses the master up front, opens directly on the probed rung's variant playlist (starting lock), then hands off to the full master for Safari ABR (paused, or buffer beyond 10 s plus 6 s smoothing, forced at 30 s). Manual selection cancels lock and handoff. `matchVariant` syncs `loadedmetadata`/`resize` into `hls-level-switched` events so the UI reports truthfully on both engines. The quality menu shows Auto plus descending rungs (`720p · Full HD · 5.7 Mbps`), toasts `Auto → 1080p` for 3.2 s on switches, badges `Locked 1080p · Auto off` on manual locks, and keeps a live header (`1080p · HD · 12.9 Mbps`).

| Browser | Native HLS | MSE + hls.js | HEVC | DV P5/P8 | Served family | Ceiling |
|---|---|---|---|---|---|---|
| Safari (macOS/iOS) | Yes | Yes (unused for DV) | Hardware | Hardware | DV-P5/P8 → HEVC-HDR → HEVC-SDR → H264 | Full premiere, native ABR |
| Chrome (desktop) | No | Yes | MSE-gated | MIME noise rejected | HEVC-SDR → H264-SDR | 4K via MSE, seamless manual locks |
| Edge (desktop) | No | Yes | MSE-gated | Same as Chrome | HEVC-SDR → H264-SDR | Same as Chrome |
| Firefox (desktop) | No | Yes | No | No | H264-SDR only | Honest 1080p, zero black screens |

After the rebuild, the title from Section 1 was replayed in Firefox on the same couch and network. The probe ran its 3840x2160 `decodingInfo` checks, correctly reported no HEVC, the selector fell through DV to HEVC to H.264-SDR, the adapter opened the H.264 family master, startup selection picked 1080p with 1.4x headroom, and the feature played — labeled 1080p in the header badge. Not 4K, and labeled as such. That labeling is the fix.

**Couch details that depend on the guarantees above.** SeekTimeline (310 lines): pointer-capture scrub with rAF-throttled seeks, buffered ranges, playhead plus thumb, hover storyboard (fetches `thumbnailVttUrl`, parses `xywh` cues, 384x216 card clamped to viewport with timestamp; outside cue ranges shows nothing — no fallback to the first cue), magnetic scene-snapping hook (±1.0 s, staged). Subtitles (`SubtitleOverlay`, 230 lines, sole renderer): fetches the active VTT, strips formatting tags, rAF loop while playing plus `timeupdate`/`seeking`/`seeked` checks, end-exclusive cue matching with `offsetMs`, transparent background with layered black text-shadow and drop-shadow, `text-lg` to `3xl semibold`; `video::cue { display: none }` in CSS prevents double-render; `SubtitleMenu` (122 lines) offers Off plus track list with active dot and ±50 ms timing sync plus reset. Resume (`watchState.ts`, 81 lines; `useContinueWatching`, 74 lines): `localStorage cinema-v3:user-id` identities, `GET/PUT /api/v3/watch/:id` with `X-User-ID` plus `keepalive`, hydration gate (never overwrite prior progress pre-hydration), seek to `position` on `loadedmetadata` when before `duration − 1`, persist every 5 s and on `pause`/`seeked`/`ended`/unmount, per-event telemetry; home shows `Resume · 42 min left` labels (thresholds 30 s / 60 s / 3600 s) with 8-second undo toasts and optimistic remove plus rollback. Stats-for-nerds (`.` key, 500 ms refresh): video (resolution/fps/HDR), codecs, ABR (bitrate/throughput/mode/rung/next), buffer (forward/back/size, amber below 4 s forward), frames (`getVideoPlaybackQuality` decoded/dropped/rate), engine (label/playhead/duration). OSD auto-hides in 2.8 s while playing; the keyboard map (`Space/K`, `J/L/arrows ±10 s`, `↑/↓` volume, `M`, `F`, `.`, `Esc`) suppresses in inputs; the video container stays unclipped for macOS zero-copy hardware overlay.

## 13. Storage reckoning and repository hygiene

One Tuesday the team opened disk usage and went quiet. A 4.7 GB source had produced a 36 GB published version (`du -sh`, 16,002 files at the time: 12 rendition directories, 12,768 segments, 3,192 trickplay pieces, thumbnail and subtitle sets, family masters) plus an uncounted shadow of intermediates the dashboard could not see — loose `video/*.mp4` encodes, `audio/*.m4a` premixes, draft subtitle candidates, surviving quality-search samples, staging trees from retries. The commit message for the fix reads plainly — *storage reckoning, database console overhaul, GitHub-ready repo* — and the diff is the kind engineers keep.

| Removed or changed | Verified by | Effect |
|---|---|---|
| Loose video intermediates per rung | EXTINF-duration sums plus `init.mp4` re-probe in dual-mode QC; playlist durations must agree within 2.5 s | Bulk of the ~36 GB shadow; only served CMAF retained |
| Loose audio premixes | Audio-gate re-probe (count, language, channels) against packaged renditions | Gigabytes per surround title |
| Draft subtitle candidates | Canonical WebVTT cue-count match; 5 tracks x 1,272-1,566 cues, all valid | Hundreds of MB of `.srt`/`.ass` drafts |
| Ladder 10 to 8 rungs at 4K | Strict-ladder enforcer plus manifest gate (strictly increasing bandwidth, no unknown family) | ~20% fewer segments encoded, stored, served |
| Stereo 256k to 144k AAC companion | Listening checks plus bandwidth re-measurement | ~44% smaller stereo fallback per title |
| Trickplay 2 s to 10 s cadence | I-frame playlist validation plus scrub UX checks | 5x fewer trickplay segments (3,192 at 10 s vs ~16,000 at 2 s) |
| Quality-search scratch | `rmtree(quality-search)` post-search plus per-iteration unlink | Gigabytes of 8-second VMAF samples per title |
| Staging loose sources | Purged at publish after intent commit and path rewrite | Intake quarantine stays lean |

The deletion was safe because the reader predated it. Dual-mode QC probing (Section 7) validates from packaged segments when intermediates are absent, so reclamation re-proves rather than hopes: every purge re-runs the gates, and Chromium replays the first frame after. The orphan scanner distinguishes reclaimed-by-design (warnings stream, plain-language explanation) from genuinely missing (`published_missing` with `missing_paths`). Accounting moved from layout-assuming walks to true bytes: library, database, WAL, per-asset published/extras/staging breakdowns. The 0-byte report and the 36 GB hoard died in the same change.

Repository hygiene rode along: models, virtualenvs, `node_modules`, build output, SQLite with SHM/WAL sidecars, the published library, raw inputs, ML models — all git-ignored and documented. Committed: code, configs, migrations, docs, `.env.example`. The check that matters: fresh clone is ~2 MB. Diffs are reviewable; onboarding downloads no one's cinema. One 4.7 GB source to 36 GB served (7.7x honest expansion — every segment addressable, every byte ABR-truthful) to shadow deleted to gates still green to Chromium still playing. Keep what is served; serve what is proven; prove what is kept.

## 14. Operations, rollout, and verification

Rebuilds premiere on Sunday nights, when someone drops a 60 GB remux into ingest and watches 21 stages breathe. The admin console (`/admin`) is built for that operator: URL-synced (`?tab=` plus `jobId` deep links), badge-counted (active jobs on Processing, totals on Queue, library size on Library), `Engine Online` badge, global job ticker in `AdminTopBar` (stage, percent, smoothed ETA, 2 px progress bar), server-health popover (VideoToolbox status, storage free, worker claim, RTT latency).

1. **Ingest** (`IngestPanel`, 594 lines; `UploadPanel`, 33 lines): dual intake. Local Filesystem lists `data/input/` candidates with size, auto-cleaned titles (bracket/YTS-token stripping, `2160p/4k/web/bluray/x264/x265/aac/dts/hdr/dv` stop-words, `(YEAR)` appended), companion subtitle and poster pickers with live preview, then `POST /api/v3/ingest/local` — APFS copy-on-write where available, hard link next, `copy2` last, always content-addressed, always mode 444. Browser Upload is a drag-drop dropzone classifying video (`video/*`, `.mkv/.mp4/.mov/.webm`), subtitles (`.srt/.vtt/.ass`), and posters (image) with XHR progress (percent, MB/s, scale bar — XHR specifically for `upload.onprogress`) and the one documented direct-to-`:8000` bypass for the proxy body limit. Success routes to Processing.
2. **Live Processing** (~1,246 lines across 5 components): header (title, status pill, job and asset IDs, Resume/Cancel/Resume-from-Checkpoint/Watch Now, multi-job select) over four panels — `StageStepper` (21 stages in 6 phases, per-stage cards with plain-English/technical toggle, progress, PASSED/STAGED/duration footers, Active ring), `MetricsHUD` (speed/VMAF with smoothing and color thresholds, clamped dynamic ETA, per-stage engine labels: VideoToolbox/OpenCV/Shaka/FFmpeg/Chromium, bitrate/frame/fragment telemetry), `RenditionLadderMonitor` (per-rung live state from logs, 309 lines), `LiveTerminalConsole` (460 px viewport, rAF auto-scroll, search plus `ALL/VIDEO/AUDIO/VMAF/QC/ERRORS` pills, 300-line render window with full history for export, copy/download/clear, pause BUFFERING badge, scroll-to-bottom action). State polls every 2.5 s with referential-equality guards against re-render storms; logs stream over SSE (`EventSource /processing/:jobId/logs/stream`, 300-1000 tail, 2,000 cap, 100 ms micro-batch flush, pause-buffer queue, `seenIds` dedupe).
3. **Queue** (191 lines): every job, selectable into Processing, with cancel/retry/resume-from-stage and clear-completed.
4. **Library** (288 lines): published grid (1→4 responsive columns, posters, durations, quality badges), Play (`/watch/:id`), Stream Inspector (8 links per title — master RFC 8216, H264-SDR, HEVC-SDR, HEVC-HDR10, DV-P8, DV-P5, `iframe.m3u8`, `thumbs.vtt` — each `HEAD`-probed live with availability pulse and copy), inline delete behind the red modal (busy state, purges renditions/stems/thumbs/database rows).
5. **Metadata** (~1,402 lines): TMDB enrichment plus title-treatment studio. Bearer-token v3 client with no new dependencies (`urllib`, 0.3 s pacing), `search_movies(query, year, limit 8)` to details plus credits (12 cast, Director/Writer/Screenplay/Producer/EP), import writing title/synopsis/tagline/year/runtime/genres/vote/backdrop/IMDb plus cast rows plus poster/backdrop files (sub-1 KB images rejected), graceful `TmdbNotConfigured` without keys. Title treatment: MSER plus bright-glyph detection, 10/16/24% band sweeps, `compact x aligned x edge x glyphcount x fill x tallmax x uniformity` scoring, bottom-40% anchor plus zonal diversity, operator picks, border-median key plus Otsu alpha plus feather to RGBA.
6. **Database** (747 lines, largest frontend file): SQLite console. Diagnostic HUD (file/journal/foreign-keys plus 7-metric grid), reconciliation (orphan scanner with per-file paths, clean plus purge-all), job registry (ID/title/stage/status/progress/delete plus reset-stuck plus clear-failed), asset registry (state, versions, published/extras/staging bytes, watchability status, purge), maintenance (`VACUUM`, `integrity_check`, log truncation, nuclear reset). Four nuclear paths, one shared confirmation modal, zero unconfirmed deletions to date.
7. **System Telemetry** (134 lines): health, leases, and storage via `useGlobalTelemetry` (3.5 s processing plus `healthz` with RTT).

Consumer polish: `?title=` deep links with `popstate` sync, `?t=` resume handoff (2.5 s probe budget), `?debug=` diagnostics, skeleton-no-shift cards (`content-visibility: auto; contain-intrinsic-size: auto 340px`), focus-return capture, undo toasts, honest empty states (`EmptyStage`: search/library/preparing), `ErrorState` with `friendlyError` mapping (processing implies not-ready, 4xx implies not-here, else connection plus retry). Typography is Inter plus SF Pro with JetBrains Mono tabular numerals for every metric; motion is 200 ms decelerate enters with instant-cut exits and `prefers-reduced-motion` collapsing to cuts; hit areas meet 44 px; focus rings are white with a black-halo variant over artwork.

Rollout migrated rather than big-banged. Legacy `backend/` and `frontend/` froze (deprecated, retained). `moviev3/` became the active platform with its own `start.sh` (venv and frontend guards, `auto/0/1` worker autodetect, ffmpeg/ffprobe/packager presence checks, port clearing, stale-worker cleanup, `initialize_database` plus `RUNNING`/`FAILED`-to-`QUEUED` reset, supervised backend/worker/frontend with log files, readiness curl, worker auto-restart). Root launchers dispatch to `moviev3/` when present. Ports stayed `:8000`/`:3000` (overridable via `BACKEND_HOST/PORT`, `FRONTEND_HOST/PORT`, `BACKEND_ORIGIN`). Environment stayed `CINEMA_*`-prefixed (14 fields, `.env.example` with 2 live keys plus 3 commented overrides, real `.env` ignored). No library migration was needed: v4's content-addressed `assets/<hash>/versions/` is a new city, not a renovation; legacy `data/media/<stem>/` packages re-ingested through the 21 stages and re-premiered. Rollback remained "run the old launcher" throughout; it was never needed.

Verification is local-first (CI workflows removed by design; tests run explicitly):

- Backend: venv plus `pip install -r requirements.txt` (9 capped plus 3 test), `ruff` (`E,F,I,B,UP,SIM,RUF`, 100-col, py312), `pytest tests/ -q` (39 files, 172 functions — QC 15, Dolby Vision 10, database console 9, encoder planner 9), plus opt-in real-pipeline E2E outside the default gate.
- Frontend: `npm install`, `lint` (ESLint 10 plus Next plugin), `typecheck` (strict, `ES2022`), `vitest run lib hooks core` (playlist, MediaFamilySelector, PlaybackManager, HlsAdapter, catalog selectors, formatters), `playwright test` (home, playback qualification, fixture builder), `build` (Next 16.3.5).
- Startup: copy `.env.example` to `.env` (TMDB optional), `./moviev3/start.sh`, open `http://localhost:3000`, ingest, watch 21 stages breathe, press Play.

## 15. Results, lessons, and what remains

Four lessons survived contact with production and now settle internal arguments before they start.

1. **Atomicity is a user-facing feature.** The most remarked improvement is not 4K, VMAF curves, or trickplay. It is that READY means watchable and delete buttons ask first. Viewers cannot see the ladder planner, but they feel publish semantics every time Play works without anxiety. Invest in the rename, the intent, the modal.
2. **Measured beats planned.** Every removed fudge factor (`1.15x + 192k`, synthesized telemetry, 0-byte accounting) improved two things: the player (honest ABR never stalls on lies) and the team (no recurring "is this number real?" in review). Numbers that matter are measured from bytes. Fallbacks that remain are labeled (`chromium-headless-fallback`, `target_reached=False`) and visible.
3. **Build the post-deletion reader before the deletion.** The dual-mode QC probe handled intermediates-present and packaged-only operation before reclamation, which is why deleting 36 GB per title was a routine change rather than an incident. Whenever deletion is planned, the reader that works without the deleted artifact should ship first.
4. **Probe, never sniff — in code and in process.** The Firefox fix was not a codec tweak but a change from assuming to asking: decode checks over user-agent strings, `decodingInfo` over device lists, HEAD probes over manifest hopes, `integrity_check` over presumed database health. Ask the system, believe the answer, ship the fallback.

Two regrets, stated for the record. Intermediates were kept too long: the dual-mode probe was ready well before the reckoning, but the shadow grew to 36 GB per title on "disk is cheap, re-encoding is expensive" — until disk filled at the worst hour with a queue behind it. Reclaim early, reclaim continuously, verify always. And dual engines ran too long: three twin pairs (~900 dead lines), a dead DAG, orphaned utilities — every dead path a live question in review ("which separator actually runs?"). Dead code deserves the same ceremony as features; the commit deleting 900 lines earns more than a footnote.

What remains is hardening and reach, not repair:

- **Nginx immutable caching in front of `/media`.** The library is already static and content-addressed, and tunneled remote serving works today. Remaining work is cache-control policy enforcement (immutable segments and inits, short-lived masters — already emitted correctly), range-request coalescing, and a compose file so the cinema serves without Python in the hot path at higher fan-out. The pipeline will not notice. That is the point.
- **Multi-viewer hardening.** Multi-viewer already exists (per-identity resume, isolated rails, per-session telemetry, tunnel-tested sharing) and concurrent playback already scales with bandwidth rather than CPU. Next is connection pooling and read discipline for SQLite under many simultaneous resume/telemetry writes, range-cache sharding for premiere-time herd effects, `worker_concurrency` beyond 1 so two features can master while ten people watch, per-viewer bandwidth fairness in the startup probe, and household viewer management (named profiles over raw UUIDs, optional shared-link passwords atop the existing `Authorization`-capable CORS, per-viewer scoping).
- **An AV1 family.** The selector order anticipates it; the work is planner rungs, `av01` MIME probing, software-encode scheduling cost controls on a single box, and a seventh family master. Firefox would gain efficient 4K — the black rectangle's last refuge, closed.
- **Broader HDR qualification.** Dolby Vision P5/P8 end-to-end proof exists; HDR10/HLG qualification across more displays, tone-mapping audits on SDR fallbacks, and brightness-correct poster pipelines remain open. No fake HDR was the constraint; provably strong HDR everywhere is the quest.

If any of that resembles your work — VMAF curves, atomic renames, storyboard scrub, SQLite consoles with manners — the queue is idle. Drop a file in `data/input/`, watch 21 stages breathe, press Play.

*READY means watchable. Always. — Team Hafflix, September 2026*

---

## Appendix A. Numbers wall and provenance

| Domain | Metric | Value | How known |
|---|---|---|---|
| Code | Legacy backend | 37 files / 10,410 lines | Measured: `find backend -name "*.py"` excl `.venv`, `wc -l` |
| Code | Legacy frontend | 52 files / 9,851 lines | Measured: `find frontend -name "*.ts*"` excl `.next`/`node_modules`, `wc -l` |
| Code | v4 backend app | 75 files / 13,143 lines | Measured: `find moviev3/backend/app -name "*.py"`, `wc -l` |
| Code | v4 backend tests | 39 files / 4,654 lines / 172 functions | Measured: `find moviev3/backend/tests`, `grep -rh "def test_" \| wc -l` |
| Code | v4 frontend | 99 files / 14,543 lines | Measured: `find moviev3/frontend -name "*.ts*"` excl `.next`/`node_modules`, `wc -l` |
| Code | Largest files | `handlers.py` 1,619; `server.py` 1,439; `multi_rendition_packager.py` 1,022; `database.py` 695; `vmaf_handlers.py` 664; `HlsAdapter.ts` 700; `DatabaseManager.tsx` 747 | Measured: `wc -l`, `sort -rn` |
| API | Routes | 24 monolith routes → 51 router endpoints, 0 → 11 routers | Measured: `grep -c "@app\."`, `grep "@router\." \| wc -l` |
| Pipeline | Stages | 7 (-1..5) → 21 durable | Measured: `stages.py`, `pipeline.py` |
| Tests | Growth | 4 → 39 files (9.75x), 14 → 172 functions (12.3x) | Measured: `ls`, `grep def test` |
| Deps | Backend | 16 unpinned → 9 capped + 3 test; Python 3.9 → >=3.12,<3.14 | Measured: `requirements.txt`, `pyproject.toml` |
| Deps | Frontend | Next 15.1.7 → 16.3.5; hls.js caret → 1.7.3 pinned; Node >=22.14 | Measured: `package.json` |
| Ladder | Served | 5 heights, 8 rungs at 4K; H.264 ≤1080p, HEVC all; 0.82x HEVC mult | Measured: `planner.py` |
| Quality | VMAF | Target 93.0, 8 s samples, 6 iters, 300k–16M | Measured: `quality_search.py` (`QualitySearchPolicy`) |
| Scenes | Budget | `0.70+0.60xcomplexity`, 150k floor, 1.5x ceiling; title mult `0.75+mean x 0.60` | Measured: `scene_rate.py`, `quality_search.py` |
| Package | Segments | 6.0 s CMAF; 10 s trickplay (320x180, I-frame only) | Measured: `cmaf.py:6`, `trickplay.py:21`, `config.py:34` |
| Reliability | Leases/poll/retries | 300 s / 2.0 s / 3 attempts | Measured: `pipeline.py:102`, `runtime.py:34`, `db.py:123` |
| Reliability | Tolerances | 0.25 s duration, 0.10 s drift, 2.5 s spread, 4,000-char truncate | Measured: `qc/timestamps.py`, `qc/media.py` |
| Reference | Source → served | 4.7 GB → 36 GB (`du -sh`) | Measured: `du` at reckoning |
| Reference | Database | 10 MB + 32 KB SHM + 157 KB WAL, WAL mode | Measured: `ls -lh`, `PRAGMA journal_mode` |
| Reference | Audio companion | 144 kbps AAC-LC stereo when no stereo exists | Measured: `planner.py:154-170` |
| Ops | Ports/processes | `:8000`/`:3000`, 3 processes (v4) vs 2 (v1) | Measured: launchers, `main.py` |
| Hygiene | Clone | ~2 MB (36 GB+ git-ignored) | Measured: fresh-clone size, `.gitignore` |

*Every MEASURED value was read from the repository with the command shown. Values from the reference title were read from segment bytes, master manifests, and database counts at the time of the storage reckoning. Numbers without provenance are hopes, and this system does not ship hopes.*
