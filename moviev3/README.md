# Cinema v3

A private, browser-only VOD platform for a small circle of friends and family. This repository is a clean-slate rebuild: processing is offline and durable; playback consumes only prebuilt media; the browser performs decoding, rendering, native/HLS ABR, and subtitle display.

## Non-negotiable architecture

- A title is not published until ingest, validation, analysis, encoding, packaging, subtitles, trick-play assets, QC, and browser qualification complete successfully.
- Playback performs no server-side transcoding, AI, scene analysis, thumbnail generation, audio enhancement, or subtitle generation.
- Audio remains source-faithful. Compatibility transcodes are delivery-format conversions only.
- Subtitle timing is preserved; uploaded subtitles are canonicalized to WebVTT/HLS.
- Multiple pre-encoded video renditions are delivered through HLS. The browser selects among them using its native HLS stack or hls.js based on detected capability, not user-agent caps.
- HDR/Dolby Vision metadata is preserved only when actually present and supported by the selected media family. SDR is never relabeled as HDR.
- One browser/tab owns one `PlaybackManager`; switching titles destroys the previous media controller and releases its buffers.
- Media delivery is designed for Nginx/static immutable assets, not application-layer video streaming.

## Repository

```text
backend/
  app/
    api/          HTTP contracts
    domain/       durable VOD state and processing stages
    ingest/       source intake contracts
    media/        immutable source/probe/timeline contracts
    package/      HLS/CMAF manifest contracts
    qc/           publication gates
    storage/      content-addressed layout helpers
    worker/       offline processing orchestration and worker entrypoint
  tests/          local regression and integration tests
frontend/
  app/            Next.js App Router
  components/     library/player/admin UI
  core/playback/  capability-driven browser playback
  types/          shared client contracts
start.sh          local backend + worker + frontend launcher
```

## Local development

### One-command startup

From the repository root:

```bash
./start.sh
```

The launcher starts the local web application and, when the media toolchain is available, the durable offline worker as well:

- FastAPI backend at `http://127.0.0.1:8000`
- Next.js frontend at `http://127.0.0.1:3000`
- offline worker polling the durable job queue when FFmpeg, FFprobe, and Shaka Packager are installed

Backend, worker, and frontend logs are written to `backend/cinema/logs/`. Press `Ctrl-C` once to stop everything started by the script.

### First-time setup

After cloning on macOS or another Unix-like development environment:

```bash
cd backend
python3 -m venv .venv
.venv/bin/python -m pip install -e '.[test]'

cd ../frontend
npm install

cd ..
chmod +x start.sh
```

The web application can run without the production media toolchain. To enable automatic worker startup, install and verify the media executables used by the offline pipeline:

```bash
ffmpeg -version
ffprobe -version
packager --version
```

You can override executable paths with `CINEMA_FFMPEG_BINARY`, `CINEMA_FFPROBE_BINARY`, and `CINEMA_SHAKA_PACKAGER_BINARY`.

The launcher uses automatic worker detection by default. When a required media tool is missing it keeps the backend and frontend running and prints a warning instead of preventing the application from starting. Once the tools are installed, running `./start.sh` again will start the worker automatically.

To deliberately run only the backend and frontend while working on the web application:

```bash
CINEMA_START_WORKER=0 ./start.sh
```

To require the worker and fail fast when its media dependencies are missing:

```bash
CINEMA_START_WORKER=1 ./start.sh
```

### Local configuration

The defaults are suitable for a local clone. Override hosts or ports when needed:

```bash
BACKEND_HOST=127.0.0.1 BACKEND_PORT=8001 \
FRONTEND_HOST=127.0.0.1 FRONTEND_PORT=3001 \
BACKEND_ORIGIN=http://127.0.0.1:8001 ./start.sh
```

`BACKEND_ORIGIN` controls where the Next.js frontend sends `/api/v3/*` requests.

### Local verification

The repository is local-first. GitHub Actions workflows have been removed; tests remain available for explicit local verification.

Backend:

```bash
cd backend
.venv/bin/python -m compileall -q app tests
.venv/bin/ruff check app tests
.venv/bin/pytest
```

Frontend:

```bash
cd frontend
npm run lint
npm run typecheck
npm run test:unit
npm run build
```

For an actual media smoke test, run `./start.sh` with the worker enabled, ingest a real video, and inspect `backend/cinema/logs/worker.log` as the durable job moves through processing and publication.

## Current project status

Cinema v3 is in local-first integration mode. The repository contains the durable ingestion, offline processing, publication/reconciliation, browser playback, and watch-state subsystems, but a successful local run still depends on the source media, installed media toolchain, and platform-specific encoder support. The project should now be treated as a locally testable application rather than assuming that automated CI proves every real-world media workflow.
