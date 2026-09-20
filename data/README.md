# `data/` — local source drop zone (never committed)

Raw movie files live here and **never enter git** (multi-GB). The pipeline
ingests from `data/input/` and copies sources immutably into the library;
the originals may be removed or archived after a title is READY.

```text
data/
  input/    Drop source files here (*.mkv, *.mp4). Watched by ingest.
```

Nothing in this folder is required to clone, build, or run the platform —
it starts empty on every new machine.
