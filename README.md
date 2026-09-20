# Hafflix Cinema Platform — v4

A self-hosted, cinema-grade movie streaming platform. Drop in a movie file,
the offline pipeline prepares it (multi-bitrate HLS, thumbnails, trickplay,
subtitles, quality checks), and you watch it in a Netflix-style web player
with an admin console for ingest, processing, library, and database.

## Repository layout

| Path | What it is | Status |
|---|---|---|
| `moviev3/` | **The active platform (v4).** Backend + frontend + docs. | ✅ Use this |
| `moviev3/backend/` | FastAPI API, SQLite database, worker pipeline, storage engine. | ✅ Active |
| `moviev3/frontend/` | Next.js 16 consumer player + admin console (port 3000). | ✅ Active |
| `data/` | Local drop zone for source files (`data/input/`). **Never committed** (multi-GB). | 📥 Local only |
| `frontend/` | Legacy v1/v2 player. Superseded by `moviev3/frontend`. | 🧊 Deprecated |
| `backend/` | Legacy v1/v2 pipeline. Superseded by `moviev3/backend`. | 🧊 Deprecated |
| `start.sh` / `start.py` | Launchers (dispatch to `moviev3/` when present). | ✅ Active |

Each folder documents itself — see its `README.md`.

## Quick start (v4)

Prerequisites: Python 3.12, Node 22+, `ffmpeg`/`ffprobe` with libx264/libx265,
Shaka Packager (`packager`) on `PATH`.

```bash
# 1. Backend env (TMDB keys optional — enrichment is skipped without them)
cp moviev3/backend/.env.example moviev3/backend/.env
# edit .env only if you want TMDB metadata/artwork

# 2. Backend deps
python3 -m venv moviev3/backend/.venv
moviev3/backend/.venv/bin/pip install -r moviev3/backend/requirements.txt

# 3. Frontend deps
cd moviev3/frontend && npm install && cd ../..

# 4. Run everything (backend :8000 + frontend :3000)
./moviev3/start.sh
```

Open `http://localhost:3000` — drop a movie in the admin Ingest tab
(or copy a file into `data/input/`), wait for processing, press Play.

## How a movie flows through the system

```
data/input/*.mkv
  → Ingest (validation, immutable source copy, asset + version rows)
  → Pipeline (probe → timeline → analysis → VMAF-guided per-title encode
               → audio delivery → CMAF/HLS package → trickplay → manifests)
  → QC gates (rendition integrity, manifest ladder, subtitles, playback probe)
  → Publish (atomic .staging → published rename, version vNNN goes READY)
  → Watch (HLS multi-bitrate, trickplay scrub, subtitles, resume)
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

- Folder READMEs: `moviev3/`, `moviev3/backend/`, `moviev3/frontend/`, `data/`.
- Admin console (`/admin`): Ingest, Live Processing, Library, Database
  (stats, reconciliation, job registry, asset records, maintenance).
- API docs (backend running): `http://127.0.0.1:8000/docs`.
