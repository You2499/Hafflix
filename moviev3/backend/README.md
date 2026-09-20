# Backend — Hafflix Cinema v3 (`moviev3/backend`)

FastAPI API + SQLite database + offline worker pipeline + filesystem storage.
Everything runs locally; see `moviev3/README.md` for architecture.

## Layout

```text
app/
  api/          HTTP routes: ingest, library, playback, processing,
                assets, database (admin console), media (file serving),
                tmdb, watch (progress), admin ops
  worker/       Offline pipeline: broker/scheduler/CLI, stage handlers
                (ingest → … → publish), VMAF quality search, reconciliation
  encode/       Ladder planner, ffmpeg command builders, VMAF runner,
                audio delivery, Dolby Vision, scene-rate allocation
  package/      Shaka-based CMAF/HLS packaging, trickplay builder
  qc/           Publication gates: media/manifest/subtitle/audio checks
  media/        Source probing, timeline assembly
  analysis/     Scenes, thumbnails, subtitles, complexity, title treatment
  ingest/       Upload validation, discovery, integrity
  storage/      Library layout (assets/versions, staging, publish rename)
  tmdb/         Metadata/artwork/cast enrichment (needs API keys)
  domain/       Stage + status models
  db.py         SQLAlchemy models, engine, session factory
  config.py     Settings (env prefix CINEMA_, see .env.example)
migrations/     Alembic versions (initial schema, worker engine)
tests/          pytest suite (unit + integration; e2e needs real encodes)
pyproject.toml  Package metadata + tool config
alembic.ini     Alembic config
```

## Run

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt   # if present, else pyproject
cp .env.example .env                        # optional; TMDB keys only
.venv/bin/python -m uvicorn app.main:app --reload --port 8000
# worker (separate process, started automatically by start.sh):
.venv/bin/python -m app.worker.cli --poll-interval 2
```

Tests: `.venv/bin/python -m pytest tests/ -q` (skip `tests/e2e` and
`test_real_pipeline_e2e.py` unless you intend full local encodes).

## Runtime data (local only, never committed)

`cinema/` holds `cinema.db` (+WAL), `library/` (published titles — tens of
GB), staging/tmp/state dirs. The pipeline reclaims ingest sources and
pre-package intermediates after verified packaging; only served CMAF
segments, manifests, thumbs, trickplay, and subtitles are retained.
