"""
Master Offline Ingestion & Synthesis DAG CLI.

Usage:
  python3 backend/pipeline/pipeline.py run <input_video> [output_dir]
  python3 backend/pipeline/pipeline.py stop
  python3 backend/pipeline/pipeline.py status
  python3 backend/pipeline/pipeline.py --check-models
  python3 backend/pipeline/pipeline.py --download-models
  python3 backend/pipeline/pipeline.py --purge <all|models|cache|media> [-f]
"""

import argparse
import json
import os
import shutil
import signal
import sys
import time
from pathlib import Path
from typing import Optional

# Force unbuffered / line-buffered stdout and stderr
if hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(line_buffering=True, write_through=True)
    except Exception:
        pass
if hasattr(sys.stderr, "reconfigure"):
    try:
        sys.stderr.reconfigure(line_buffering=True, write_through=True)
    except Exception:
        pass

# Ensure project root is on sys.path
PROJECT_ROOT = Path(__file__).resolve().parents[2]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

import concurrent.futures
import threading

# 1. Early-bootstrap isolation before ANY framework import
import backend.config.env_init as env_init
from backend.core.device_manager import configure_m2_environment, flush_m2_memory
from backend.core.model_manager import ModelManager
from backend.core.pid_manager import PIDManager
from backend.core.process_controller import ProcessController
from backend.core.purge_manager import PurgeManager
from backend.pipeline.m2_audio_separator import M2AudioSeparator
from backend.pipeline.m2_speech_engine import M2SpeechEngine
from backend.pipeline.m2_vision_engine import M2VisionEngine
from backend.pipeline.m2_ambient_engine import M2AmbientEngine
from backend.pipeline.metadata_worker import extract_metadata
from backend.pipeline.multi_rendition_packager import MultiRenditionPackager
from backend.pipeline.ground_truth_extractor import GroundTruthExtractor
import logging
from backend.pipeline.telemetry_multiplexer import TelemetryMultiplexer, MultiplexerLogHandler
from backend.pipeline.zero_loss_packager import package_zero_loss_hls, update_master_manifest_with_subtitles

configure_m2_environment()

try:
    from rich import print as rprint
    from rich.console import Console
    from rich.panel import Panel
    from rich.table import Table
    console = Console(file=sys.stdout, highlight=False, force_terminal=True)
except ImportError:
    console = None

    def rprint(*args, **kwargs):
        print(*args, **kwargs, flush=True)

_global_mux = TelemetryMultiplexer(cache_dir=env_init.CACHE_DIR)

# Attach root logging bridge so all library/worker logging flows through multiplexer & dual disk
logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] [%(name)s] %(message)s")
_root_logger = logging.getLogger()
_root_logger.setLevel(logging.INFO)
_root_logger.addHandler(MultiplexerLogHandler(_global_mux, default_worker="Pipeline"))


def emit_telemetry(stage_idx: int, pct: float, spd: str = "1.0x", msg: str = "", extra: Optional[dict] = None):
    """Emit high-resolution structured telemetry line with explicit newline delimiter."""
    _global_mux.emit_telemetry(stage_idx, pct, spd, msg, extra=extra)


def _log_stage(stage_num: int, name: str, details: str = ""):
    ts = time.strftime("%H:%M:%S")
    msg = f"STAGE {stage_num}: {name} {details}".strip()
    if console:
        console.print(f"[bold cyan][{ts}] STAGE {stage_num}:[/bold cyan] [bold white]{name}[/bold white] {details}")
    else:
        print(f"[{ts}] STAGE {stage_num}: {name} {details}", flush=True)
    _global_mux.emit_log("Pipeline", "INFO", msg)


def run_pipeline(
    input_video_path: str,
    output_dir_path: Optional[str] = None,
    subtitle_path: Optional[str] = None,
):
    input_video = Path(input_video_path).resolve()
    if not input_video.exists():
        rprint(f"[bold red]Error:[/bold red] Input video '{input_video}' does not exist.")
        sys.exit(1)

    if not output_dir_path:
        stem = input_video.stem
        output_dir = env_init.PROJECT_ROOT / "data" / "media" / stem
    else:
        output_dir = Path(output_dir_path).resolve()

    output_dir.mkdir(parents=True, exist_ok=True)
    _global_mux.set_output_dir(output_dir)

    # Acquire PID Lock
    pid = os.getpid()
    pgid = os.getpgrp()
    pid_mgr = PIDManager()

    is_supervised = os.environ.get("HAFFLIX_SUPERVISED") == "1"
    if is_supervised:
        # Running under server.py supervisor which already holds the supervisor lock
        pid_mgr.set_subordinate(True)
    else:
        active = pid_mgr.get_active_process()
        if active and active.get("pid") != pid:
            rprint(f"[bold red]Error:[/bold red] Another pipeline instance is already running (PID: {active['pid']}).")
            sys.exit(1)

        if not pid_mgr.acquire_lock(pid, pgid, f"run {input_video.name}"):
            # If lock held by self, continue
            if not (active and active.get("pid") == pid):
                rprint("[bold red]Error:[/bold red] Could not acquire process lock.")
                sys.exit(1)

    # Register termination signal handlers with immediate clean halt
    def _handle_sigterm(signum, frame):
        try:
            rprint("\n[bold yellow]Termination signal received. Releasing locks and halting...[/bold yellow]")
            pid_mgr.release_lock()
        except Exception:
            pass
        os._exit(0)

    signal.signal(signal.SIGTERM, _handle_sigterm)
    signal.signal(signal.SIGINT, _handle_sigterm)

    start_total = time.time()
    banner = f"=== INGESTION & SYNTHESIS PIPELINE STARTING for {input_video.name} ==="
    rprint(f"\n[bold green]{banner}[/bold green]")
    rprint(f"Input:  [cyan]{input_video}[/cyan]")
    rprint(f"Output: [cyan]{output_dir}[/cyan]")
    rprint(f"PID:    [bold]{pid}[/bold] (PGID: [bold]{pgid}[/bold])\n")
    _global_mux.emit_log("Pipeline", "INFO", banner)

    try:
        # Pre-flight: Check and download required models locally
        _log_stage(-1, "Verifying Project-Scoped Machine Learning Models")
        model_mgr = ModelManager()
        model_status = model_mgr.check_model_status()
        total_models = len(model_status)
        for idx, (k, v) in enumerate(model_status.items(), start=1):
            st = "Ready" if v["is_valid"] else "Missing"
            _global_mux.emit_telemetry(
                -1,
                round((idx / max(1, total_models)) * 100.0, 1),
                "1.0x",
                f"Model [{v['name']}]: {st} ({v['size_mb']} MB)",
                extra={
                    "sub_step_id": "-1A",
                    "sub_step_name": "Model Verification",
                    "active_item": idx,
                    "total_items": total_models,
                    "item_unit": "model",
                },
            )
            rprint(f"  • {v['name']}: {'[green]Ready[/green]' if v['is_valid'] else '[yellow]Missing[/yellow]'} ({v['size_mb']} MB)")

        # Stage 0: Metadata & Palette
        _log_stage(0, "Metadata Parsing & 4-Color Dominant Palette Extraction")
        emit_telemetry(
            0,
            20.0,
            "1.0x",
            "Extracting video metadata & duration probe",
            extra={"sub_step_id": "0A", "sub_step_name": "Container Metadata Probe"},
        )
        meta_file = output_dir / "metadata.json"
        if meta_file.exists() and (output_dir / "backdrop.jpg").exists():
            with open(meta_file, "r") as f:
                meta = json.load(f)
            rprint("  ✓ Found existing metadata.json (checkpoint resume)")
        else:
            meta = extract_metadata(input_video, output_dir)

        exact_duration = float(meta.get("duration") or 0.0)
        if exact_duration <= 0.0:
            try:
                from backend.pipeline.multi_rendition_packager import probe_video_stream
                vp = probe_video_stream(input_video)
                exact_duration = float(vp.get("duration") or 0.0)
                meta["duration"] = exact_duration
                with open(meta_file, "w") as f:
                    json.dump(meta, f, indent=2)
            except Exception:
                exact_duration = 60.0

        emit_telemetry(
            0,
            75.0,
            "1.0x",
            "Clustering k-Means dominant color palette",
            extra={"sub_step_id": "0B", "sub_step_name": "Dominant Palette Extraction"},
        )
        rprint(f"  ✓ Extracted palette: Primary {meta['palette']['primary']} | Dark {meta['palette']['dark_neutral']} | Duration: {exact_duration:.1f}s")
        emit_telemetry(
            0,
            100.0,
            "1.0x",
            f"Metadata & palette complete (Duration: {exact_duration:.1f}s)",
            extra={"sub_step_id": "0B", "sub_step_name": "Metadata & Palette Ready"},
        )

        # =====================================================================
        # Concurrent Multi-Stage DAG Engine (Apple Silicon M2 Accelerated)
        # Worker 1: Video Bitstream Remux & Downsampling (Media Engine ASIC)
        # Worker 2: Audio Stem Separation & Subtitles (Audio DSP / MPS)
        # Worker 3: VideoToolbox Keyframing & Ambient Light (Media Engine ASIC)
        # =====================================================================
        _log_stage(1, "Concurrent Multi-Stage DAG Execution (M2 Hardware Accelerated)")
        rprint("  • [cyan]Worker 1:[/cyan] Zero-Loss Bitstream Packaging & Multi-Rendition ABR Ladder")
        rprint("  • [cyan]Worker 2:[/cyan] Audio Stem Separation & Subtitle Extraction")
        rprint("  • [cyan]Worker 3:[/cyan] VideoToolbox Keyframe Sprites & Ambient Lighting Graph\n")

        def _update_stage_progress(stg_idx: int, pct: float, spd: str = "1.0x", msg: str = "", extra: Optional[dict] = None):
            _global_mux.update_stage_progress(stg_idx, pct, spd, msg, extra=extra)

        def _worker_1_packaging():
            packager = MultiRenditionPackager(input_video, output_dir)

            def _prog_packaging(*args, **kwargs):
                if args and isinstance(args[0], dict):
                    telemetry = args[0]
                elif kwargs:
                    telemetry = kwargs
                elif len(args) >= 2:
                    telemetry = {"stage_pct": args[0], "spd": str(args[1])}
                else:
                    telemetry = {}
                stage_pct = telemetry.get("stage_pct", 0.0)
                spd = telemetry.get("spd", "1.0x")
                msg = telemetry.get("msg", "")
                _update_stage_progress(1, stage_pct, spd, msg, extra=telemetry)

            # Step 1A: Lossless Native Master Packaging (Level 0)
            _global_mux.emit_log("Packaging", "INFO", "Step 1A: Starting lossless native master remux...")
            packager.package_native_master(progress_callback=_prog_packaging)
            rprint("  ✓ Worker 1A: Native master bitstream copy complete (Level 0)")

            # Step 1B: Scene Complexity Estimation & Dynamic Bitrate Allocation
            _global_mux.emit_log("Packaging", "INFO", "Step 1B: Evaluating SI/TI scene complexity...")
            packager.estimate_scene_complexity(progress_callback=_prog_packaging)
            rprint("  ✓ Worker 1B: Evaluated SI/TI scene complexity & dynamic ladder")

            # Steps 1B2-1F: Apple Media Engine Hardware Downsampling
            _global_mux.emit_log("Packaging", "INFO", "Steps 1B2-1F: Apple Media Engine Hardware Downsampling (2160p, 1440p, 1080p, 720p, 480p, 360p)...")
            rprint("  • Worker 1B2-1F: Apple Media Engine Hardware Downsampling (2160p, 1440p, 1080p, 720p, 480p, 360p)...")
            downsampled = packager.downsample_renditions(progress_callback=_prog_packaging)

            # Step 1G: RFC 8216 & RFC 6381 Multi-Variant Master Manifest Authoring
            _global_mux.emit_log("Packaging", "INFO", "Step 1G: Authoring RFC 8216 multi-variant master manifest...")
            packager.author_master_manifest(downsampled, progress_callback=_prog_packaging)
            _global_mux.update_stage_progress(1, 100.0, "1.0x", "Multi-rendition packaging complete", force=True)
            rprint("  ✓ Worker 1: Multi-rendition ABR packaging complete (master.m3u8)")

        def _worker_2_audio_subtitles():
            _global_mux.emit_log("Audio", "INFO", "Worker 2: Initializing audio stems and subtitle processing...")
            # Check for existing subtitles (companion SRT/VTT or embedded stream)
            sub_p = Path(subtitle_path).resolve() if subtitle_path else None
            if not sub_p:
                from backend.pipeline.forced_alignment import find_companion_subtitle
                sub_p = find_companion_subtitle(input_video)

            speech_eng = M2SpeechEngine()
            sub_done = (output_dir / "word_timings.json").exists() and (output_dir / "subtitles.vtt").exists()

            # FAST PATH: Check if companion or embedded subtitles exist in container
            # 95%+ of movies have embedded or companion subtitles. If present, extract & synthesize in ~0.1s!
            if not sub_done:
                has_existing_subs = False
                if sub_p and Path(sub_p).exists():
                    has_existing_subs = True
                else:
                    # Probe embedded container subtitle streams
                    embedded_segs = speech_eng._extract_embedded_subtitles(input_video)
                    if embedded_segs:
                        has_existing_subs = True

                if has_existing_subs:
                    def _prog_align_fast(pct, msg):
                        _update_stage_progress(3, pct, "1.0x", f"Subtitles: {msg}")
                    rprint("  ✓ Detected existing subtitle track (embedded/companion). Fast-pathing in 0.1s...")
                    _global_mux.emit_log("Subtitles", "INFO", "Extracting existing subtitle track (embedded/companion)...")
                    speech_eng.process_subtitles_and_alignment(
                        input_video, Path(""), output_dir, companion_subtitle=sub_p, progress_callback=_prog_align_fast
                    )
                    update_master_manifest_with_subtitles(output_dir)
                    _update_stage_progress(3, 100.0, "1.0x", "Subtitles complete (Fast-Path)")
                    _global_mux.emit_log("Subtitles", "SUCCESS", "Subtitles complete (Zero-Delay Subtitle Extraction; Speech models bypassed)")
                    rprint("  ✓ Worker 2: Subtitles complete (Zero-Delay Subtitle Extraction; Speech models bypassed)")

            # Stage 2: Audio Stems
            audio_done = (output_dir / "dialogue.m4a").exists() and (output_dir / "atmosphere.m4a").exists()
            if audio_done:
                rprint("  ✓ Found existing dialogue.m4a and atmosphere.m4a (checkpoint resume)")
                _global_mux.emit_log("Audio", "INFO", "Found existing dialogue.m4a and atmosphere.m4a (checkpoint resume)")
                _update_stage_progress(2, 100.0, "1.0x", "Audio stems verified")
            else:
                def _prog_audio(pct, spd):
                    _update_stage_progress(2, pct, spd, f"Stem separation {pct:.1f}%")
                _global_mux.emit_log("Audio", "INFO", "Executing dual-stem separation (dialogue.m4a, atmosphere.m4a)...")
                sep = M2AudioSeparator()
                sep.separate_dual_stems(input_video, output_dir, progress_callback=_prog_audio)
                _update_stage_progress(2, 100.0, "1.0x", "Audio stems complete")
                _global_mux.emit_log("Audio", "SUCCESS", "Created dialogue.m4a and atmosphere.m4a")
                rprint("  ✓ Worker 2: Created dialogue.m4a and atmosphere.m4a (SOTA)")

            # Stage 3: If not already completed via fast-path, run heavy MLX Whisper + CTC Trellis ONLY now
            sub_done = (output_dir / "word_timings.json").exists() and (output_dir / "subtitles.vtt").exists()
            if sub_done:
                update_master_manifest_with_subtitles(output_dir)
                _update_stage_progress(3, 100.0, "1.0x", "Subtitles verified")
            else:
                def _prog_align(pct, msg):
                    _update_stage_progress(3, pct, "1.0x", f"Subtitles: {msg}")
                dia_m4a = output_dir / "dialogue.m4a"
                rprint("  [yellow]No embedded or companion subtitles found. Launching MLX Whisper large-v3-turbo...[/yellow]")
                _global_mux.emit_log("Subtitles", "INFO", "Launching MLX Whisper large-v3-turbo + CTC Trellis forced alignment...")
                speech_eng.process_subtitles_and_alignment(
                    input_video, dia_m4a, output_dir, companion_subtitle=sub_p, progress_callback=_prog_align
                )
                update_master_manifest_with_subtitles(output_dir)
                _update_stage_progress(3, 100.0, "1.0x", "Subtitles complete")
                _global_mux.emit_log("Subtitles", "SUCCESS", "Worker 2: Subtitles complete (MLX Whisper + CTC Trellis)")
                rprint("  ✓ Worker 2: Subtitles complete (MLX Whisper + CTC Trellis)")

        def _worker_3_visuals():
            _global_mux.emit_log("Visuals", "INFO", "Worker 3: Initializing keyframe sprites and ambient lighting...")
            # Stage 4: Keyframe Sprites
            thumb_done = (output_dir / "thumbnails.vtt").exists() and (output_dir / "scenes.json").exists()
            dur = exact_duration if exact_duration > 0.0 else 60.0
            if thumb_done:
                rprint("  ✓ Found existing thumbnails.vtt and scenes.json (checkpoint resume)")
                _global_mux.emit_log("Visuals", "INFO", "Found existing thumbnails.vtt and scenes.json (checkpoint resume)")
                _update_stage_progress(4, 100.0, "1.0x", "Thumbnails verified")
            else:
                def _prog_thumb(pct, msg):
                    _update_stage_progress(4, pct, "1.0x", f"Thumbnails: {msg}")
                _global_mux.emit_log("Visuals", "INFO", f"Stage 4: Generating timeline scrubber sprites (Duration: {dur:.1f}s)...")
                vision_eng = M2VisionEngine()
                thumb_res = vision_eng.generate_thumbnails_and_scenes(
                    input_video, output_dir, duration=dur, interval_sec=2.0, progress_callback=_prog_thumb
                )
                _update_stage_progress(4, 100.0, "1.0x", "Thumbnails complete")
                _global_mux.emit_log("Visuals", "SUCCESS", "Worker 3: Keyframe sprites complete")
                rprint("  ✓ Worker 3: Keyframe sprites complete (VideoToolbox + ANE)")

            # Stage 5: Temporal Ambient Color Graph
            amb_done = (output_dir / "ambient.json").exists()
            if amb_done:
                rprint("  ✓ Found existing ambient.json (checkpoint resume)")
                _global_mux.emit_log("Ambient", "INFO", "Found existing ambient.json (checkpoint resume)")
                _update_stage_progress(5, 100.0, "1.0x", "Ambient verified")
            else:
                def _prog_amb(pct, msg):
                    _update_stage_progress(5, pct, "1.0x", f"Ambient: {pct:.1f}%")
                _global_mux.emit_log("Ambient", "INFO", "Stage 5: Calculating 2Hz Oklab ambient color lighting graph...")
                amb_eng = M2AmbientEngine()
                amb_res = amb_eng.generate_ambient_graph(
                    input_video, output_dir, duration=dur, progress_callback=_prog_amb
                )
                _update_stage_progress(5, 100.0, "1.0x", "Ambient complete")
                _global_mux.emit_log("Ambient", "SUCCESS", "Worker 3: Oklab ambient color graph complete")
                rprint("  ✓ Worker 3: Oklab ambient color graph complete (VideoToolbox)")

        # Execute Workers Concurrently with Resilient Error Handling
        executor = concurrent.futures.ThreadPoolExecutor(max_workers=3)
        futures = {
            executor.submit(_worker_1_packaging): "Worker 1 (Packaging)",
            executor.submit(_worker_2_audio_subtitles): "Worker 2 (Audio & Subtitles)",
            executor.submit(_worker_3_visuals): "Worker 3 (Visuals & Ambient)",
        }
        failed_worker = None
        failed_exc = None
        try:
            for fut in concurrent.futures.as_completed(futures):
                try:
                    fut.result()
                except Exception as e:
                    failed_worker = futures[fut]
                    failed_exc = e
                    rprint(f"  [red]Fatal error in {failed_worker}: {e}[/red]")
                    break
        finally:
            if failed_exc:
                executor.shutdown(wait=False, cancel_futures=True)
                raise RuntimeError(f"{failed_worker} failed: {failed_exc}") from failed_exc
            else:
                executor.shutdown(wait=True)

        # Final post-processing, ground truth diagnostics, and cleanup
        update_master_manifest_with_subtitles(output_dir)

        # Calculate and serialize ground truth diagnostics (telemetry.json)
        try:
            rprint("  • Calculating ingestion ground-truth diagnostics (telemetry.json)...")
            gt_extractor = GroundTruthExtractor(input_video, output_dir)
            gt_doc = gt_extractor.extract_full_telemetry()
            rprint(f"  ✓ Serialized ground-truth telemetry: {gt_doc['video']['width']}x{gt_doc['video']['height']} @ {gt_doc['video']['fps']}fps, {len(gt_doc['scene_complexity']['ladder'])} renditions")
        except Exception as gte:
            rprint(f"  [yellow]Warning: Ground-truth extraction non-fatal error: {gte}[/yellow]")

        flush_m2_memory()
        emit_telemetry(5, 100.0, "1.0x", "All pipeline stages finished")

        # Clean up source files from data/input/ only if explicitly requested
        if os.environ.get("HAFFLIX_PURGE_INPUT_ON_COMPLETE") == "1":
            try:
                input_dir = env_init.PROJECT_ROOT / "data" / "input"
                if input_dir.exists():
                    rprint("  [cyan]Emptying data/input/ source repository post-completion (HAFFLIX_PURGE_INPUT_ON_COMPLETE=1)...[/cyan]")
                    for f_item in input_dir.iterdir():
                        if f_item.name in [".gitkeep", ".probe_cache.json"]:
                            continue
                        if f_item.is_file():
                            f_item.unlink(missing_ok=True)
                        elif f_item.is_dir():
                            shutil.rmtree(f_item, ignore_errors=True)
                    rprint("  ✓ Cleared processed source video & companion files from data/input/.")
            except Exception as cle:
                rprint(f"  [yellow]Notice: unable to empty input folder: {cle}[/yellow]")
        else:
            rprint("  • Preserving source files in data/input/ (set HAFFLIX_PURGE_INPUT_ON_COMPLETE=1 to auto-delete).")

        elapsed = round(time.time() - start_total, 2)
        _global_mux.finalize(
            "completed",
            details={
                "elapsed_seconds": elapsed,
                "input_video": str(input_video),
                "output_dir": str(output_dir),
                "timestamp": time.time(),
            }
        )
        rprint(f"\n[bold green]✓ PIPELINE COMPLETED SUCCESSFULLY in {elapsed}s[/bold green]")
        rprint(f"Artifacts ready in: [cyan]{output_dir}[/cyan]\n")

    except Exception as e:
        _global_mux.finalize("failed", details={"error": str(e), "timestamp": time.time()})
        _global_mux.emit_log("Pipeline", "ERROR", f"Pipeline failed: {str(e)}")
        raise
    finally:
        pid_mgr.release_lock()


def stop_pipeline():
    """Emergency hard-kill stop of active pipeline process group."""
    rprint("[bold yellow]Initiating pipeline termination...[/bold yellow]")
    controller = ProcessController()
    res = controller.terminate_active_pipeline()
    if res["status"] == "no_process":
        rprint("[bold green]No active pipeline process was running.[/bold green]")
    elif res["status"] == "terminated":
        esc = " (escalated to SIGKILL)" if res.get("escalated_to_sigkill", True) else " (SIGTERM)"
        rprint(f"[bold red]✓ Pipeline process group terminated successfully{esc}.[/bold red]")
        rprint(f"PID: {res.get('pid')} | PGID: {res.get('pgid')}")
    else:
        rprint(f"Termination result: {res}")


def check_status():
    """Report active pipeline status."""
    pid_mgr = PIDManager()
    active = pid_mgr.get_active_process()
    if active:
        runtime = round(time.time() - active.get("timestamp", time.time()), 1)
        rprint(f"[bold green]Status:[/bold green] RUNNING")
        rprint(f"  • PID:        {active['pid']}")
        rprint(f"  • PGID:       {active.get('pgid')}")
        rprint(f"  • Command:    {active.get('command')}")
        rprint(f"  • Runtime:    {runtime}s")
    else:
        rprint("[bold cyan]Status:[/bold cyan] IDLE (No active process)")


def handle_models(action: str):
    """Inspect or download registered models."""
    mgr = ModelManager()
    if action == "check":
        status = mgr.check_model_status()
        if console:
            table = Table(title="Project-Isolated Machine Learning Models")
            table.add_column("Key", style="cyan")
            table.add_column("Name", style="white")
            table.add_column("Status", style="bold")
            table.add_column("Size (MB)", justify="right")
            table.add_column("Local Target Path", style="dim")
            for k, v in status.items():
                st_str = "[green]Ready[/green]" if v["is_valid"] else "[red]Missing[/red]"
                table.add_row(k, v["name"], st_str, str(v["size_mb"]), v["target_path"])
            console.print(table)
        else:
            print("Project-Isolated Machine Learning Models:")
            for k, v in status.items():
                st = "READY" if v["is_valid"] else "MISSING"
                print(f" - {k}: {st} ({v['size_mb']} MB) -> {v['target_path']}")
    elif action == "download":
        rprint("[bold cyan]Downloading missing models into backend/.models/...[/bold cyan]")
        def _cb(k, pct, dl, tot):
            print(f"  [{k}] {pct:.1f}% ({round(dl/1024/1024,1)}MB / {round(tot/1024/1024,1)}MB)", end="\r")
        res = mgr.ensure_models(progress_callback=_cb)
        print()
        for k, ok in res.items():
            st = "[green]OK[/green]" if ok else "[red]FAILED[/red]"
            rprint(f"  • {k}: {st}")


def handle_purge(target: str, force: bool):
    """Purge target directory or reset all."""
    rprint(f"[bold yellow]Executing purge for target: '{target}' (force={force})...[/bold yellow]")
    mgr = PurgeManager()
    res = mgr.purge(target, force=force)
    if res["status"] == "blocked":
        rprint(f"[bold red]Purge blocked:[/bold red] {res['message']}")
    elif res["status"] == "success":
        rprint(f"[bold green]✓ Purge completed successfully:[/bold green]")
        rprint(f"  • Target:        {res['target']}")
        rprint(f"  • Freed:         {res['mb_freed']} MB ({res['bytes_freed']} bytes)")
        rprint(f"  • Time:          {res['duration_ms']} ms")
        for d in res["purged_directories"]:
            rprint(f"    - Cleaned: {d}")


def main():
    parser = argparse.ArgumentParser(description="Cinema Ingestion DAG & Admin CLI")
    subparsers = parser.add_subparsers(dest="subcommand")

    # run
    run_parser = subparsers.add_parser("run", help="Run ingestion pipeline on a video file")
    run_parser.add_argument("input", help="Path to input video file")
    run_parser.add_argument("output", nargs="?", default=None, help="Destination media directory")
    run_parser.add_argument("--subtitle", "-s", default=None, help="Path to external subtitle file (.srt, .vtt, .ass)")

    # stop
    subparsers.add_parser("stop", help="Emergency hard kill of active pipeline")

    # status
    subparsers.add_parser("status", help="Check active pipeline process status")

    # options
    parser.add_argument("--check-models", action="store_true", help="Check status of all models")
    parser.add_argument("--download-models", action="store_true", help="Download missing models")
    parser.add_argument("--purge", choices=["all", "models", "cache", "media", "uploads"], help="Purge storage target")
    parser.add_argument("-f", "--force", action="store_true", help="Force action (e.g. kill process before purge)")

    args = parser.parse_args()

    if args.subcommand == "run":
        run_pipeline(args.input, args.output, subtitle_path=args.subtitle)
    elif args.subcommand == "stop":
        stop_pipeline()
    elif args.subcommand == "status":
        check_status()
    elif args.check_models:
        handle_models("check")
    elif args.download_models:
        handle_models("download")
    elif args.purge:
        handle_purge(args.purge, args.force)
    else:
        parser.print_help()


if __name__ == "__main__":
    main()
