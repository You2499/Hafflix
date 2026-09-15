# Cinema-Grade Video Streaming Platform

A high-fidelity, Apple Music/visionOS-inspired video streaming platform pairing an asynchronous **Offline Ingestion & Synthesis DAG** on the backend with a hardware-accelerated **60/120 FPS WebGL & Composited Frontend** on the client, backed by an **Admin Control Plane & Isolation Subsystem** offering 100% parity between the terminal CLI and the browser UI.

---

## Non-Negotiable Guarantees & Core Pillars

### 1. Process Group Hard-Kill Capabilities (Zero Orphan Leaks)
- Subprocesses (FFmpeg, Demucs, WhisperX, PyTorch, OpenCV) are spawned inside an isolated POSIX process group (`start_new_session=True` / `setsid`).
- Teardown protocol executes a two-stage escalation: `SIGTERM` with a 1.5s grace timeout, immediately escalating to non-cooperative `SIGKILL` to the entire process group (`os.killpg(pgid, signal.SIGKILL)`).
- Active processes are tracked via `backend/.cache/pipeline.pid` protected by advisory kernel locks (`fcntl.flock(LOCK_EX | LOCK_NB)`) and validated against OS process creation timestamps (`psutil.Process(pid).create_time()`) to eliminate PID recycling risks.
- PyTorch CUDA and Apple Silicon MPS VRAM are immediately evicted via `torch.cuda.empty_cache()` and `torch.mps.empty_cache()`.
- Controllable from the **terminal CLI** (`python3 backend/pipeline/pipeline.py stop`) and the **browser UI** (Big Red "Emergency Stop" button).

### 2. 100% Project-Scoped Isolation (Zero Host Pollution)
- All neural models, weights, tokenizers, compiler artifacts, and temporary caches are stored strictly inside the project directory:
  - `TORCH_HOME` $\to$ `<project>/backend/.models/torch`
  - `HF_HOME` / `TRANSFORMERS_CACHE` $\to$ `<project>/backend/.models/huggingface/hub`
  - `TORCHINDUCTOR_CACHE_DIR`, `NUMBA_CACHE_DIR`, `XDG_CACHE_HOME`, `TMPDIR` $\to$ `<project>/backend/.cache/...`
- Bootstrapped before any framework load via `backend/config/env_init.py`. Zero files ever touch `~/.cache`, `~/.torch`, `/tmp`, or user home directories.

### 3. Automatic Model Verification & On-Demand Re-Download
- `ModelManager` checks presence and file sizes for all models before each run:
  - OpenCV YuNet Face Detector (ONNX)
  - Faster-Whisper Base Speech Model
  - Wav2Vec2 Acoustic Trellis Alignment Model
- If missing (e.g. after a purge), models are automatically downloaded with live streaming progress into `backend/.models`.
- Controllable from terminal (`python3 backend/pipeline/pipeline.py --download-models`) and browser UI ("Download Missing Models").

### 4. Complete Admin Purge & Repository Factory Reset
- Granular atomic purges for `models`, `cache`, `media`, or `all` (factory reset).
- Employs the **Atomic Rename-Then-Delete pattern**:
  - Target directory is moved via `os.replace()` to sibling `.trash_<uuid>`.
  - Base directory is immediately re-created with `.gitkeep` so paths remain valid.
  - Trash is deleted with read-only permission clearing (`stat.S_IWRITE`).
- Controllable from terminal (`python3 backend/pipeline/pipeline.py --purge all|models|cache|media [-f]`) and browser UI (`POST /api/admin/purge`).

---

## Offline Ingestion Stages

1. **Stage 0: Metadata & Palette**: Guessit parsing, backdrop extraction, $k$-means 4-color clustering (`primary`, `secondary`, `accent`, `dark_neutral`), and WCAG contrast validation.
2. **Stage 1: Zero-Loss Packaging**: Lossless CMAF fMP4 remuxing (`-c:v copy -tag:v hvc1`), Dolby Vision RPU verification, and trickplay I-Frame playlist generation (`keyframes.m3u8`).
3. **Stage 2: Computational Audio**: Meta HTDemucs v4 vocal/atmosphere split, strict sample-parity enforcement, and 192k/256k AAC-LC `.m4a` encoding (`dialogue.m4a`, `atmosphere.m4a`).
4. **Stage 3: Micro-Acoustic Alignment**: WhisperX CTC trellis acoustic alignment, gap interpolation, and `word_timings.json` export.
5. **Stage 4: Aesthetic Keyframes**: PySceneDetect shot boundary cuts, multi-factor scoring $S(f) = w_1 \sigma^2 + w_2 H + w_3 \text{NIMA} - w_4 P_{\text{artifacts}}$, $10 \times 10$ WebP sprite sheets, and `thumbnails.vtt`.
6. **Stage 5: Temporal Ambient Color**: 2 Hz sampling via FFmpeg pipe, active-rect letterbox crop, Rec.709 linear luminance, vibrance boost with skin tone protection, OLED black-floor clamping into `ambient.json`.

---

## Quick Start & Execution Guide

### 1. Terminal CLI Commands

```bash
# Activate virtual environment
source backend/.venv/bin/activate

# Generate 32s 1080p synthetic test video
python3 backend/fixtures/generate_test_fixture.py

# Check local neural models status
python3 backend/pipeline/pipeline.py --check-models

# Download missing models strictly into backend/.models
python3 backend/pipeline/pipeline.py --download-models

# Run the complete ingestion DAG
python3 backend/pipeline/pipeline.py run data/input/synthetic_test.mp4 data/media/demo

# Check status of running pipeline
python3 backend/pipeline/pipeline.py status

# Emergency Hard Kill (SIGTERM -> 1.5s grace -> SIGKILL to PGID)
python3 backend/pipeline/pipeline.py stop

# Purge cache, media, models, or factory reset
python3 backend/pipeline/pipeline.py --purge cache -f
python3 backend/pipeline/pipeline.py --purge media -f
python3 backend/pipeline/pipeline.py --purge all -f
```

### 2. Browser UI & Servers

```bash
# Start backend media server and admin control API (Port 8000)
python3 backend/server/server.py

# In another terminal, start Next.js frontend (Port 3000)
cd frontend && npm run dev
```

Open **`http://localhost:3000`** in your browser:
- **Cinema Player**: Watch the generated stream with hardware-accelerated 60/120 FPS ambient bloom halo, kinetic karaoke captions, and dialogue boost slider (+10dB vocal formant boost).
- **Admin HUD**: Press **`Cmd+K`** or click the **Admin HUD** button in the header.
  - View real-time DAG status and live SSE terminal log stream.
  - Click the Big Red **Emergency Stop** button to kill ongoing runs mid-stream.
  - View interactive storage gauges and trigger atomic purges with confirmation modals.
