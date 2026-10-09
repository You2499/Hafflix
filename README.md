# Hafflix Cinema Platform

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

Prerequisites: Python 3.12, Node 22+, `ffmpeg`/`ffprobe` with libx264/libx265,
Shaka Packager (`packager`) on `PATH`.

```bash
# 1. Backend env
cp backend/.env.example backend/.env
# Set CINEMA_PLAYBACK_SECRET to a random value. Use the SAME value as
# HAFFLIX_PLAYBACK_SECRET in Convex. TMDB keys remain optional.

# 2. Backend deps
python3 -m venv backend/.venv
backend/.venv/bin/pip install -r backend/requirements.txt

# 3. Frontend deps
cd frontend && npm install && cd ..

# 4. Run everything (backend :8000 + frontend dev :3000 + frontend prod :3001)
./start.sh
```

Open `http://localhost:3000` — drop a movie in the admin Ingest tab
(or copy a file into `data/input/`), wait for processing, press Play.
Set the Convex `HAFFLIX_PLAYBACK_SECRET` environment variable to the same
random value before using remote playback. Public access can use the
Tailscale Funnel managed by `start.sh`.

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

Current ladder policy: H.264 to 1080p (universal fallback incl. Firefox),
HEVC for 1440p/4K. Intermediates are reclaimed after packaging — only the
served CMAF segments are stored.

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
playlists, segments, audio, and subtitles. HLS segment requests therefore do
not query Convex or the database.

The ticket signing secret is shared only between Convex and the local backend:
`HAFFLIX_PLAYBACK_SECRET` in Convex and `CINEMA_PLAYBACK_SECRET` in
`backend/.env`. Do not commit either value.
