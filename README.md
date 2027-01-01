# Hafflix Cinema Platform

[Pipeline results and limits](docs/pipeline-final-report.md) · [Interactive movie comparison](docs/pipeline-review.html)

A self-hosted, cinema-grade movie streaming platform. Drop in a movie file,
the offline pipeline prepares it (multi-bitrate HLS, thumbnails, trickplay,
subtitles, quality checks), and you watch it in a Netflix-style web player
with an admin console for ingest, processing, library, and database.

## Repository layout

| Path | What it is |
|---|---|
| `backend/` | FastAPI API, SQLite database, worker pipeline, storage engine. |
| `frontend/` | Next.js 16 consumer player + admin console (port 3000 dev, 3001 prod). |
| `data/` | Local drop zone for source files (`data/input/`). **Never committed** (multi-GB). |
| `start.sh` | Launcher: backend :8000 + frontend dev :3000 + frontend prod :3001. |

Each folder documents itself — see its `README.md`.

## Quick start

The processing worker requires macOS with VideoToolbox hardware, Python 3.12,
Node 22+, FFmpeg and FFprobe, and Shaka Packager (`packager`) on `PATH`. The
FFmpeg build needs VideoToolbox decoding, `h264_videotoolbox`,
`hevc_videotoolbox`, `scale_vt` and `libvmaf`. Video decoding and encoding
fail if the required hardware path is unavailable. The CPU still runs filters,
quality scoring, audio work and packaging. Install Google Chrome on the worker
Mac and include the frontend development dependencies. The final playback
check uses Playwright and esbuild to run the player locally in Chrome with a
temporary profile. Publication requires a working hardware video decoder.

```bash
# 1. Backend env
cp backend/.env.example backend/.env
# Set CINEMA_PLAYBACK_SECRET to a random value. Use the SAME value as
# HAFFLIX_PLAYBACK_SECRET in Convex. TMDB keys remain optional.

# 2. Backend deps
python3 -m venv backend/.venv
backend/.venv/bin/python -m pip install -e ./backend

# 3. Frontend deps
cd frontend && npm ci --include=dev && cd ..
cd tui && npm ci --include=dev && cd ..
./doctor.sh

# 4. Run everything (backend :8000 + frontend dev :3000 + frontend prod :3001)
./start.sh
```

Open `http://localhost:3000` — drop a movie in the admin Ingest tab
(or copy a file into `data/input/`), wait for processing, press Play.
Set the Convex `HAFFLIX_PLAYBACK_SECRET` environment variable to the same
random value before using remote playback. The supervisor can launch a
Cloudflare tunnel when cloudflared is installed. Set `HAFFLIX_NO_TUNNEL=1`
for local use. Gateway sync reads `CONVEX_SYNC_SECRET` from the environment,
`backend/.env` or `frontend/.env.local`.

## Local controls

| Command | Behavior |
| --- | --- |
| `./doctor.sh` | Checks dependencies, ports and free space. |
| `./start.sh` | Starts one supervisor for the checkout and opens the terminal dashboard. |
| `./start.sh --detach` | Leaves services under the supervisor after the launcher exits. |
| `./start.sh --no-dashboard` | Runs in the foreground. Ctrl+C stops a stack this command started. |
| `./status.sh` | Shows service health, owners and restart counts. |
| `./dashboard.sh` | Reattaches to the dashboard. |
| `./rebuild` | Stages the public build, verifies readiness and restores the previous build on failure. |
| `./restart.sh` | Restarts the managed studio. |
| `./stop.sh` | Stops this checkout's managed services. Existing unrelated listeners remain running. |

A service started with the old scripts has no supervisor lock. Close that
service from its original terminal if it occupies a configured port.
The default worker mode is automatic. Set `CINEMA_START_WORKER=1` to require
the worker at startup or `0` to run the web services alone. A failed hardware
preflight never enables a software video encoder.

## How a movie flows through the system

```
data/input/*.mkv
  → Ingest (validation, immutable source copy, asset + version rows)
  → Pipeline (probe → timeline → analysis → VMAF-guided per-title encode
               → audio delivery → CMAF/HLS package → trickplay → manifests)
  → QC gates (rendition integrity, manifest ladder, subtitles, playback probe)
  → Publish (atomic .staging → published rename, version vNNN goes READY)
  → Watch (authenticated HLS multi-bitrate, trickplay scrub, subtitles, resume)
```

## Video delivery

For a standard 4K master the worker creates separate adaptive playlists.

| Format | Resolutions | Color |
| --- | --- | --- |
| HEVC (H.265) | 720p, 1080p, 1440p, 2160p | Source SDR, PQ or HLG |
| AVC (H.264) | 720p, 1080p | SDR, tone-mapped for HDR inputs |

The source sets the upper resolution and aspect ratio. HEVC reaches 4K
for capable clients. The H.264 compatibility track tops out at 1080p.
Players consider the codecs and resolutions available for that title.
Screen size never limits Auto.

Auto treats continuous playback time ahead of the playhead as a buffer
battery. For packaged VOD, the player requests optional segment sizes in
the master playlist. It forecasts up to ten transfers using the actual
video sizes, peak audio, playback speed, latency, jitter and buffer. This
lets Auto choose 4K for a quiet opening even if a later burst is expensive.
Without those sizes it uses standard HLS peak and average rates.
With six-second segments, less than six seconds can request a step
down and less than three requests two steps. At 21 seconds the player can
step up if the connection and decoder can sustain the next level. Two
consecutive fast main-segment transfers with a growing buffer can promote
directly to a sustainable higher quality sooner. A seek
gets a short grace period. The player keeps buffered frames on upgrades and
lets the streaming engine react to an urgent bandwidth drop. Native HLS
chooses the actual stream. Where WebKit supports a peak bitrate hint, the
player uses it temporarily while the buffer recovers.

The worker scores up to seven four-second windows directly against the source,
including motion and fine-detail peaks. The highest resolution in each format targets
94 VMAF and lower resolutions target 92. The weakest rolling second must be
within two points of the target for the candidate to pass. If the maximum rate
misses the target the worker logs a warning and uses that maximum. Sampling
cannot guarantee a minimum score for every frame of the finished movie.

4K evaluation uses both the standard and UHD models on aligned frames.
On long constant-frame-rate 4K encodes, the worker rechecks up to two risky
chunks. A near miss far below the ceiling can try an intermediate bitrate
before the upper limit. The best measured result wins.
The final check reads the packaged media, inspects fragment boundaries and
scores fresh windows where duration permits. It remeasures the hardest
search window too. A capped search can retain a review flag only if the
same window holds its score. A failed independent sample, a recheck below
the lesser of the target and search score, or missing evidence blocks release.
The publisher rechecks these decisions before switching versions.
VMAF normally uses six threads on the eight-core M2. Under elevated macOS
memory pressure a UHD measurement uses one thread. Set
`CINEMA_VMAF_THREADS` to override it. See the
[verification notes](docs/film-pipeline-verification.md) for measurements.

### 4K video bitrate

The first search ceiling in bits per second is the pixel count multiplied by
6.5, the HEVC factor of 0.82, the frame-rate factor
(`fps / 24` clamped to 1–1.5), and `0.75 + 0.60 × mean scene complexity`.
If the first ceiling fails, the 3840-wide rendition can search up to the
same formula with complexity set to 1. These are bounds on the requested
average video bitrate. Audio is separate.

| 3840 × 2160 | Maximum average target at 24 fps | Maximum average target at 60 fps |
| --- | ---: | ---: |
| HEVC | 59.68 Mbps | 89.52 Mbps |

For segmented 4K encodes, only chunks whose scenes all received lower budgets
can have their average target reduced. A sampled scene keeps at least the
tested target. The temporary peak allowance uses twice the largest of the
title, chunk and individual scene targets, bounded by twice the upper limit.
VideoToolbox can spend fewer bits on easy material. The player receives peak
and average bandwidth measurements from the packaged segments.

Extra compression trials are off by default. Only with
`CINEMA_EXACT_RATE_TRIALS=1` can long, scene-segmented CFR titles
try a lower average rate on up to two
quiet chunks per rendition, totaling at most 4% of the running time.
Motion spikes, detail peaks, missing analysis and search windows exclude
a chunk. The trial respects the existing bitrate floor and peak allowance.
The worker first compares 12 frames, then checks the entire candidate if
it is smaller. Both decodes require VideoToolbox. Every decoded frame
hash, timestamp and frame count must match the normal encode. A difference
keeps the normal file. The log records bytes saved, which can be zero.

VideoToolbox output uses the compatible base layer for Dolby Vision profiles
8.1 (HDR10) and 8.4 (HLG). It does not preserve Dolby Vision dynamic metadata.
The worker rejects unsupported profiles, including profile 5.

### Storage during processing

Packaging runs one track at a time, largest first. Allow space for the
encoded inputs plus one additional copy of the largest track, room for
container overhead and other working files, the source and any prior release.
The worker forecasts the remaining ladder before encoding, checks again as
tracks finish, and checks available space before each mux. It accounts for
reusable chunks, overlapping HD joins, audio and a working reserve. It verifies the playlist,
fragment grid for video and SHA-256 of the ordered compressed media bytes
before committing the playlist path and retiring that track's temporary
MP4 or M4A. Audio alignment can adjust the audio tail. It cannot trim video.
Final QC and playback qualification still run on the complete package.
See the [storage planner](docs/movie-storage-planner.html) for an estimate
and the [packaging checks](docs/packaging-verification.md) for M2 measurements.

Interrupted jobs reuse verified tracks and retain completed encode chunks.
Trial files and partial packaging directories are disposable. After publication,
cleanup drops staging receipts while retaining quality reports and logs.
Frontend builds clear Turbopack and webpack caches in the inactive rollback
build, preserving its runnable files and the active build.

Already published titles retain their original video quality and codec set.
To apply new encoding settings, process the original source as a new version.

## Retries and progress

The worker verifies staged output before reuse. A completed chunk must match
the input, encoder settings, timing, verification evidence and file stamp.
Transient errors use bounded attempts with cooldowns. Damaged package output
can be regenerated without discarding valid encodes. Missing source material
or unsupported hardware needs intervention. Start and restart do not requeue
terminal failures.

Progress uses fixed stage weights for the measured source duration. Running
ETAs use elapsed wall time and historical encode rates by codec, resolution
and concurrency. The web and terminal dashboards share the job ETA,
warm-up state, estimated range and current worker step. The range is
heuristic. Only a successful publish
and cleanup reach 100%.

## Key guarantees

- **Playable titles are never auto-deleted.** The orphan reconciler only
  removes rows whose files are genuinely gone, and never touches an asset
  with a healthy published version. Destructive admin actions sit behind
  confirmation modals.
- **Crash-safe publishing.** Publication intents + startup reconciliation
  finish or roll back interrupted publishes; no half-live states.
- **Project-local everything.** Runtimes, DB, library, models, and caches
  live under the repo — nothing pollutes home directories.

## What is (and isn't) in git

Committed: code, configs, migrations, docs, `.env.example`.
**Never committed** (see `.gitignore`): `*.env` with real keys, the SQLite
database, the published library (tens of GB), raw inputs, ML models,
virtualenvs, `node_modules`, build output. A fresh clone is ~2 MB.

## Docs & admin

- Folder READMEs: `backend/`, `frontend/`, `data/`.
- Admin console (`/admin`): Ingest, Live Processing, Library, Database
  (stats, reconciliation, job registry, asset records, maintenance).
- API docs (backend running): `http://127.0.0.1:8000/docs`.


## Playback security

Application authentication and media authorization are separate boundaries.
A signed, asset-bound playback ticket is minted by Convex only after a live
Hafflix session is validated. FastAPI verifies the ticket locally, sets a
short-lived HttpOnly playback cookie, and requires that cookie for HLS
playlists, segments, audio, and subtitles. Playback uses versioned media URLs and a short
directory cache. A cache miss reads the local catalog. The media route
validates tickets locally even for an already cached directory.

The ticket signing secret is shared only between Convex and the local backend:
`HAFFLIX_PLAYBACK_SECRET` in Convex and `CINEMA_PLAYBACK_SECRET` in
`backend/.env`. Do not commit either value.
