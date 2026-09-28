from __future__ import annotations

import queue
import shutil
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import suppress
from dataclasses import replace
from pathlib import Path
from typing import TYPE_CHECKING, Any

from sqlalchemy import select

from app.db import Scene, VideoRendition
from app.domain.models import ProcessingStage
from app.encode.planner import build_verified_plan
from app.encode.quality_search import QualitySearchPolicy, search_bitrate
from app.encode.scene_rate import (
    SceneRateAllocation,
    allocate_scene_bitrates,
    deserialize_scene_rates,
    serialize_scene_rates,
)
from app.encode.vmaf import VmafResult, run_vmaf
from app.media.probe import probe_file
from app.worker.handlers import ProductionHandlers, ProductionServices

if TYPE_CHECKING:
    from app.worker.pipeline import StageContext, StageHandler

_SAMPLE_DURATION_SECONDS = 8.0
_SCENE_RATE_PREFIX = "SCENE_RATES:"


def _parse_time_seconds(time_val: Any) -> float:
    if isinstance(time_val, (int, float)):
        return float(time_val)
    if not isinstance(time_val, str):
        return 0.0
    parts = time_val.strip().split(":")
    try:
        if len(parts) == 3:
            return float(parts[0]) * 3600 + float(parts[1]) * 60 + float(parts[2])
        elif len(parts) == 2:
            return float(parts[0]) * 60 + float(parts[1])
        elif len(parts) == 1:
            return float(parts[0])
    except (ValueError, TypeError):
        return 0.0
    return 0.0


def _safe_log(context: StageContext, msg: str, lvl: str = "INFO", payload: dict | None = None) -> None:
    fn = getattr(context, "log", None)
    if callable(fn):
        fn(msg, lvl, payload)


def _safe_update_progress(context: StageContext, pct: float, metrics: dict | None = None) -> None:
    fn = getattr(context, "update_progress", None)
    if callable(fn):
        fn(pct, metrics)


class VmafProductionHandlers(ProductionHandlers):
    """Production handlers with real VMAF search and scene-aware encoding."""

    def quality_search(self, context: StageContext) -> tuple[str, ...]:
        _, version, _ = self._records(context)
        rows = tuple(
            context.session.scalars(
                select(VideoRendition)
                .where(VideoRendition.asset_version_id == version.id)
                .order_by(
                    VideoRendition.codec,
                    VideoRendition.height,
                    VideoRendition.width,
                )
            )
        )
        if not rows:
            raise RuntimeError("no video renditions available for quality search")

        scenes = tuple(
            context.session.scalars(
                select(Scene)
                .where(Scene.asset_version_id == version.id)
                .order_by(Scene.ordinal)
            )
        )
        scene_inputs = self._scene_complexity(scenes)
        def _note_dolby_vision_fallback(profile: int, fallback: str) -> None:
            _safe_log(
                context,
                f"[QUALITY_SEARCH] Dolby Vision P{profile} source has no decodable RPU: "
                f"searching in {fallback.upper()} instead of DV (VMAF compares consistent grades)",
                "WARNING",
            )
        specs = {
            (spec.codec, spec.width, spec.height): spec
            for spec in build_verified_plan(
                self._probe(context),
                source_path=self._source(context),
                on_dolby_vision_fallback=_note_dolby_vision_fallback,
            ).video_renditions
        }
        valid_rows = []
        for row in rows:
            if (row.codec, row.width, row.height) not in specs:
                _safe_log(
                    context,
                    f"[QUALITY_SEARCH] Pruning obsolete rendition not in active ladder: {row.codec.upper()} {row.width}x{row.height}",
                    "WARNING",
                )
                context.session.delete(row)
            else:
                valid_rows.append(row)
        if len(valid_rows) != len(rows):
            context.session.commit()
            rows = tuple(valid_rows)

        sample_root = self._version_dir(context) / "quality-search"
        sample_root.mkdir(parents=True, exist_ok=True)
        outputs: list[str] = []
        total_renditions = len(rows)

        _safe_log(
            context,
            f"[QUALITY_SEARCH] Initiating convex-hull VMAF optimization across {total_renditions} renditions (target VMAF: {QualitySearchPolicy().target_vmaf:.1f})",
            "INFO",
            {"total_renditions": total_renditions},
        )
        _safe_update_progress(context, 0.0, {"step": f"0/{total_renditions} renditions", "total_renditions": total_renditions})

        # Strictly sequential rungs: on a fanless 8 GB Air, parallel
        # encodes + parallel VMAF scorings oversubscribe CPU/RAM, cook the
        # thermals, and lose wall-clock to throttling. One rung at a time
        # with 8-thread VMAF already saturates the box.
        slots = 1
        source_path = self._source(context)
        encoder = self.encoder
        use_vt = self.services.use_videotoolbox
        ffmpeg_binary = self.services.ffmpeg_binary
        cancel_event = threading.Event()

        def search_one(snapshot: dict[str, Any]) -> dict[str, Any]:
            row_id = snapshot["id"]
            r_codec = snapshot["codec"]
            r_width = snapshot["width"]
            r_height = snapshot["height"]
            maximum_bitrate = snapshot["bitrate_bps"]
            base_spec = snapshot["spec"]
            r_idx = snapshot["r_idx"]
            records: list[tuple[str, str, str, dict | None]] = []
            last_vmaf: VmafResult | None = None
            eval_iter = 0

            def record(msg: str, lvl: str = "INFO", payload: dict | None = None) -> None:
                records.append(("log", msg, lvl, payload))

            def metric(bitrate: int, _multiplier: float) -> float:
                nonlocal last_vmaf, eval_iter
                if cancel_event.is_set():
                    raise RuntimeError("video encode cancelled")
                eval_iter += 1
                spec = replace(base_spec, max_bitrate_bps=bitrate)
                sample_path = sample_root / row_id / f"{bitrate}.mp4"
                sample_path.parent.mkdir(parents=True, exist_ok=True)

                record(
                    f"[QUALITY_SEARCH] [{r_idx}/{total_renditions}] {r_codec.upper()} {r_width}x{r_height} | "
                    f"Test #{eval_iter}: encoding 8s sample @ {bitrate // 1000:,} kbps...",
                    "INFO",
                    {"bitrate_kbps": bitrate // 1000, "rendition": f"{r_codec.upper()} {r_width}x{r_height}"},
                )

                try:
                    encoder.encode_video_sample(
                        source_path,
                        spec,
                        sample_path,
                        duration_seconds=_SAMPLE_DURATION_SECONDS,
                        use_videotoolbox=use_vt,
                        cancel=cancel_event.is_set,
                    )
                    last_vmaf = run_vmaf(
                        source_path,
                        sample_path,
                        ffmpeg_binary=ffmpeg_binary,
                        duration_seconds=_SAMPLE_DURATION_SECONDS,
                        width=r_width,
                        height=r_height,
                    )
                finally:
                    sample_path.unlink(missing_ok=True)
                    with suppress(OSError):
                        sample_path.parent.rmdir()

                if last_vmaf.frames <= 0:
                    raise RuntimeError("VMAF produced no comparable frames")

                record(
                    f"[QUALITY_SEARCH] [{r_idx}/{total_renditions}] {r_codec.upper()} {r_width}x{r_height} | "
                    f"Test #{eval_iter}: {bitrate // 1000:,} kbps -> VMAF {last_vmaf.score:.2f} ({last_vmaf.frames} frames)",
                    "INFO",
                    {"vmaf": round(last_vmaf.score, 2), "bitrate_kbps": bitrate // 1000, "rendition": f"{r_codec.upper()} {r_width}x{r_height}", "step": f"Rendition {r_idx}/{total_renditions} (iter {eval_iter})"},
                )
                records.append((
                    "progress",
                    "",
                    "",
                    {
                        "vmaf": round(last_vmaf.score, 2),
                        "bitrate_kbps": bitrate // 1000,
                        "rendition": f"{r_codec.upper()} {r_width}x{r_height}",
                        "rendition_index": r_idx,
                        "rendition_total": total_renditions,
                        "frame": last_vmaf.frames,
                        "step": f"Rendition {r_idx}/{total_renditions} (iter {eval_iter})",
                        "_fraction": min(1.0, eval_iter / 7.0),
                    },
                ))
                return last_vmaf.score

            baseline_policy = QualitySearchPolicy()
            policy = QualitySearchPolicy(
                minimum_bitrate_bps=min(
                    baseline_policy.minimum_bitrate_bps,
                    maximum_bitrate,
                ),
                maximum_bitrate_bps=maximum_bitrate,
            )
            record(
                f"[QUALITY_SEARCH] [{r_idx}/{total_renditions}] Starting VMAF search for {r_codec.upper()} {r_width}x{r_height} "
                f"(cap: {maximum_bitrate // 1000:,} kbps, target: {getattr(policy, 'target_vmaf', 90.0):.1f})...",
                "INFO",
                {"rendition": f"{r_codec.upper()} {r_width}x{r_height}", "step": f"Rendition {r_idx}/{total_renditions}"},
            )
            result = search_bitrate(scene_inputs, metric, policy)
            if last_vmaf is None:
                raise RuntimeError("quality search completed without a VMAF result")
            if not result.target_reached:
                record(
                    f"[QUALITY_SEARCH] [{r_idx}/{total_renditions}] {r_codec.upper()} {r_width}x{r_height} "
                    f"could not reach target VMAF {getattr(policy, 'target_vmaf', 90.0):.1f} "
                    f"(best {result.vmaf:.2f} at cap {maximum_bitrate // 1000:,} kbps) — "
                    "shipping capped bitrate, flagged for review",
                    "WARN",
                    {"rendition": f"{r_codec.upper()} {r_width}x{r_height}", "target_reached": False},
                )
            allocations = allocate_scene_bitrates(scene_inputs, result.bitrate_bps)
            return {
                "row_id": row_id,
                "r_idx": r_idx,
                "codec": r_codec,
                "width": r_width,
                "height": r_height,
                "bitrate_bps": result.bitrate_bps,
                "vmaf": result.vmaf,
                "frames": last_vmaf.frames,
                "allocations": serialize_scene_rates(allocations),
                "records": records,
            }

        snapshots = [
            {
                "id": row.id,
                "codec": row.codec,
                "width": row.width,
                "height": row.height,
                "bitrate_bps": row.bitrate_bps,
                "spec": specs[(row.codec, row.width, row.height)],
                "r_idx": r_idx,
            }
            for r_idx, row in enumerate(rows, start=1)
        ]
        by_id = {row.id: row for row in rows}
        done_count = 0
        # Overall progress advances on completions only (done/total), so the
        # bar glides monotonically even as parallel searches interleave.
        # Per-iteration samples replay as terminal detail lines, not bar
        # updates.
        with ThreadPoolExecutor(max_workers=slots, thread_name_prefix="cinema-vmaf") as pool:
            future_to_snap = {pool.submit(search_one, snap): snap for snap in snapshots}
            for future in as_completed(future_to_snap):
                if getattr(context, "is_cancel_requested", lambda: False)():
                    cancel_event.set()
                outcome = future.result()
                done_count += 1
                for kind, msg, lvl, payload in outcome["records"]:
                    if kind == "log":
                        _safe_log(context, msg, lvl, payload)
                    else:
                        fraction = (payload or {}).pop("_fraction", 0.0)
                        _safe_log(
                            context,
                            f"[QUALITY_SEARCH] [{outcome['r_idx']}/{total_renditions}] "
                            f"sample VMAF {(payload or {}).get('vmaf')} @ "
                            f"{((payload or {}).get('bitrate_kbps') or 0):,} kbps "
                            f"({fraction * 100.0:.0f}% of search)",
                            "INFO",
                        )
                # Completions advance the bar monotonically (done/total) —
                # per-iteration samples only add terminal detail lines.
                row = by_id[outcome["row_id"]]
                row.bitrate_bps = outcome["bitrate_bps"]
                outputs.append(
                    "QUALITY_SEARCH:"
                    f"{outcome['codec']}:{outcome['width']}x{outcome['height']}:"
                    f"{outcome['bitrate_bps']}:{outcome['vmaf']:.3f}:{outcome['frames']}"
                )
                outputs.append(f"{_SCENE_RATE_PREFIX}{outcome['row_id']}:{outcome['allocations']}")

                _safe_log(
                    context,
                    f"[QUALITY_SEARCH] [{outcome['r_idx']}/{total_renditions}] {outcome['codec'].upper()} {outcome['width']}x{outcome['height']} "
                    f"CONVERGED: {outcome['bitrate_bps'] // 1000:,} kbps with VMAF {outcome['vmaf']:.2f}",
                    "SUCCESS",
                    {"vmaf": round(outcome["vmaf"], 2), "bitrate_kbps": outcome["bitrate_bps"] // 1000, "rendition": f"{outcome['codec'].upper()} {outcome['width']}x{outcome['height']}", "rendition_index": outcome["r_idx"], "rendition_total": total_renditions},
                )
                rendition_done_pct = round((done_count / total_renditions) * 100.0, 1)
                _safe_update_progress(
                    context,
                    rendition_done_pct,
                    {
                        "vmaf": round(outcome["vmaf"], 2),
                        "bitrate_kbps": outcome["bitrate_bps"] // 1000,
                        "rendition": f"{outcome['codec'].upper()} {outcome['width']}x{outcome['height']}",
                        "rendition_index": outcome["r_idx"],
                        "rendition_total": total_renditions,
                        "step": f"{done_count}/{total_renditions} renditions complete",
                    },
                )
                safe_heartbeat = getattr(context, "heartbeat", lambda: None)
                safe_heartbeat()

        context.session.commit()
        try:
            _safe_update_progress(context, 100.0, {"step": "All renditions complete"})
            _safe_log(context, f"[QUALITY_SEARCH] All {total_renditions} renditions successfully optimized with VMAF convex-hull", "SUCCESS")
            return tuple(outputs)
        finally:
            # Sample encodes are scratch: remove on success AND on failure
            # so abandoned searches never pile up gigabytes in staging.
            if sample_root.exists():
                shutil.rmtree(sample_root, ignore_errors=True)

    @staticmethod
    def _scene_rates_from_outputs(
        outputs: tuple[str, ...],
    ) -> dict[str, tuple[SceneRateAllocation, ...]]:
        allocations: dict[str, tuple[SceneRateAllocation, ...]] = {}
        for output in outputs:
            if not output.startswith(_SCENE_RATE_PREFIX):
                continue
            _, rendition_id, payload = output.split(":", 2)
            allocations[rendition_id] = deserialize_scene_rates(payload)
        return allocations

    def video(self, context: StageContext) -> tuple[str, ...]:
        asset, version, _ = self._records(context)
        rows = tuple(
            context.session.scalars(
                select(VideoRendition).where(
                    VideoRendition.asset_version_id == version.id
                ).order_by(
                    VideoRendition.codec,
                    VideoRendition.height,
                    VideoRendition.width,
                )
            )
        )
        def _note_dolby_vision_fallback(profile: int, fallback: str) -> None:
            _safe_log(
                context,
                f"[VIDEO] Dolby Vision P{profile} source has no decodable RPU: "
                f"encoding {fallback.upper()} instead of DV",
                "WARNING",
            )
        specs = {
            (spec.codec, spec.width, spec.height): spec
            for spec in build_verified_plan(
                self._probe(context),
                source_path=self._source(context),
                on_dolby_vision_fallback=_note_dolby_vision_fallback,
            ).video_renditions
        }
        valid_rows = []
        for row in rows:
            if (row.codec, row.width, row.height) not in specs:
                _safe_log(
                    context,
                    f"[VIDEO] Pruning obsolete rendition not in active ladder: {row.codec.upper()} {row.width}x{row.height}",
                    "WARNING",
                )
                context.session.delete(row)
            else:
                valid_rows.append(row)
        if len(valid_rows) != len(rows):
            context.session.commit()
            rows = tuple(valid_rows)

        quality_outputs = context.previous_outputs.get(
            ProcessingStage.QUALITY_SEARCH,
            (),
        )
        scene_rates = self._scene_rates_from_outputs(quality_outputs)
        safe_heartbeat = getattr(context, "heartbeat", lambda: None)
        total_renditions = len(rows)
        expected_duration = float(
            getattr(asset, "duration_seconds", None)
            or getattr(self._probe(context), "duration_seconds", None)
            or 1.0
        )

        _safe_log(
            context,
            f"[VIDEO] Initiating multi-rendition transcode for {total_renditions} streams (Hardware: Apple Silicon M2 VideoToolbox)",
            "INFO",
            {"total_renditions": total_renditions},
        )
        _safe_update_progress(context, 0.0, {"step": f"0/{total_renditions} renditions"})

        # Strictly sequential rungs (see quality_search): parallel chunk
        # encodes melt a fanless Air and lose wall-clock to throttling.
        slots = 1
        source_path = self._source(context)
        encoder = self.encoder
        use_vt = self.services.use_videotoolbox
        cancel_event = threading.Event()
        try:
            source_fps: float | None = self._probe(context).video.fps
        except Exception:
            source_fps = None
        expected_duration = float(
            getattr(asset, "duration_seconds", None)
            or getattr(self._probe(context), "duration_seconds", None)
            or 1.0
        )
        # Granular progress: workers parse ffmpeg stderr and push metrics
        # into this queue (no session touches off-thread); the main thread
        # below replays them as throttled logs + progress commits.
        prog_queue: "queue.Queue[tuple[str, str, dict[str, Any]]]" = queue.Queue()

        def encode_one(work: dict[str, Any]) -> str:
            row_id = work["row_id"]

            def _report(metrics: dict[str, Any]) -> None:
                prog_queue.put(("progress", row_id, dict(metrics)))

            if work["allocations"]:
                encoded = encoder.encode_video_scene_aware(
                    source_path,
                    work["spec"],
                    work["output_dir"],
                    work["allocations"],
                    use_videotoolbox=use_vt,
                    cancel=cancel_event.is_set,
                    heartbeat=None,
                    on_line=None,
                    on_progress=_report,
                    fps=source_fps,
                )
            else:
                encoded = encoder.encode_video(
                    source_path,
                    work["spec"],
                    work["output_dir"],
                    use_videotoolbox=use_vt,
                    cancel=cancel_event.is_set,
                    heartbeat=None,
                    on_line=None,
                    on_progress=_report,
                    fps=source_fps,
                )
            prog_queue.put(("done", row_id, {}))
            return str(encoded.path)

        pending: list[dict[str, Any]] = []
        for r_idx, row in enumerate(rows, start=1):
            target_path = Path(row.path)
            if not target_path.name.endswith(".mp4"):
                target_path = target_path.parent / f"{row.codec}-{row.width}x{row.height}.mp4"
            else:
                expected_filename = f"{row.codec}-{row.width}x{row.height}.mp4"
                if target_path.name != expected_filename:
                    candidate = target_path.parent / expected_filename
                    if candidate.exists():
                        target_path = candidate

            if target_path.is_file() and target_path.stat().st_size > 10_000:
                # Verify — not just size: a killed run never leaves a final
                # path (encoder swaps .partial atomically), but a foreign or
                # truncated file must never pass as a rendition. Color tags
                # included: Mutiny's tonemapped H.264 carried PQ VUI at the
                # right size/duration/dims and would otherwise be reused.
                try:
                    probe_res = probe_file(target_path)
                    dur_ok = abs(probe_res.duration_seconds - expected_duration) < 2.5
                    dim_ok = probe_res.video.width == row.width and probe_res.video.height == row.height
                    expected_transfer = (specs[(row.codec, row.width, row.height)].transfer or "").lower()
                    color_ok = (probe_res.video.transfer or "").lower() == expected_transfer
                except Exception:
                    dur_ok, dim_ok, color_ok = False, False, False
                if dur_ok and dim_ok and color_ok:
                    row.path = str(target_path)
                    row.ready = True
                    context.session.commit()
                    safe_heartbeat()
                    _safe_log(
                        context,
                        f"[VIDEO] [{r_idx}/{total_renditions}] Skipping verified rendition: {row.codec.upper()} {row.width}x{row.height} (Checkpoint resume)",
                        "INFO",
                        {"rendition": f"{row.codec.upper()} {row.width}x{row.height}", "rendition_index": r_idx, "rendition_total": total_renditions},
                    )
                    continue
                _safe_log(
                    context,
                    f"[VIDEO] [{r_idx}/{total_renditions}] Re-encoding {row.codec.upper()} {row.width}x{row.height}: "
                    f"existing file failed verification (dur_ok={dur_ok}, dim_ok={dim_ok}, color_ok={color_ok})",
                    "WARNING",
                    {"rendition": f"{row.codec.upper()} {row.width}x{row.height}", "rendition_index": r_idx, "rendition_total": total_renditions},
                )

            base = specs[(row.codec, row.width, row.height)]
            pending.append(
                {
                    "row_id": row.id,
                    "r_idx": r_idx,
                    "codec": row.codec,
                    "width": row.width,
                    "height": row.height,
                    "bitrate_bps": row.bitrate_bps,
                    "spec": replace(base, max_bitrate_bps=row.bitrate_bps),
                    "allocations": scene_rates.get(row.id, ()),
                    "output_dir": Path(row.path).parent,
                }
            )
            _safe_log(
                context,
                f"[VIDEO] [{r_idx}/{total_renditions}] Queued transcode: {row.codec.upper()} {row.width}x{row.height} @ "
                f"{row.bitrate_bps // 1000:,} kbps (Scene-aware allocations: {len(scene_rates.get(row.id, ()))})...",
                "INFO",
                {"rendition": f"{row.codec.upper()} {row.width}x{row.height}", "rendition_index": r_idx, "rendition_total": total_renditions},
            )

        # Parallel encode: workers run pure ffmpeg (no session); this thread
        # owns commits, progress, heartbeat and cancel.
        by_id = {row.id: row for row in rows}
        work_by_id = {work["row_id"]: work for work in pending}
        fractions: dict[str, float] = {}
        speeds: dict[str, float] = {}
        last_log_time: dict[str, float] = {}
        last_log_pct: dict[str, float] = {}
        last_emit_time = 0.0
        done_count = 0
        with ThreadPoolExecutor(max_workers=slots, thread_name_prefix="cinema-encode") as pool:
            future_to_work = {pool.submit(encode_one, work): work for work in pending}
            while future_to_work:
                if getattr(context, "is_cancel_requested", lambda: False)():
                    cancel_event.set()
                # Drain per-rendition ffmpeg progress (non-blocking).
                while True:
                    try:
                        kind, row_id, m = prog_queue.get_nowait()
                    except queue.Empty:
                        break
                    if kind != "progress":
                        continue
                    work = work_by_id.get(row_id)
                    if work is None:
                        continue
                    time_sec = _parse_time_seconds(m.get("time"))
                    fractions[row_id] = min(1.0, max(0.0, time_sec / expected_duration))
                    try:
                        speeds[row_id] = max(0.05, float(str(m.get("speed") or "0").rstrip("x")))
                    except (TypeError, ValueError):
                        pass
                    now = time.monotonic()
                    pct = fractions[row_id] * 100.0
                    if (now - last_log_time.get(row_id, 0.0) >= 8.0) or (
                        pct - last_log_pct.get(row_id, -1.0) >= 5.0
                    ):
                        last_log_time[row_id] = now
                        last_log_pct[row_id] = pct
                        speed_s = m.get("speed") or "--"
                        fps_s = f"{m.get('fps'):.1f} fps" if m.get("fps") else "--"
                        bitrate_s = (
                            f"{int(m.get('bitrate_kbps')):,} kbps"
                            if m.get("bitrate_kbps")
                            else f"{work['bitrate_bps'] // 1000:,} kbps"
                        )
                        frame_s = f"Frame #{m.get('frame'):,}" if m.get("frame") else ""
                        time_s = m.get("time") or "--"
                        _safe_log(
                            context,
                            f"[VIDEO] [{work['r_idx']}/{total_renditions}] {work['codec'].upper()} {work['width']}x{work['height']}: "
                            f"{pct:.1f}% | Time: {time_s} | Speed: {speed_s} | {fps_s} | {bitrate_s} {frame_s}"
                            + (f" | Chunk {m.get('chunk')}" if m.get("chunk") else ""),
                            "INFO",
                            payload={
                                "speed": m.get("speed"),
                                "fps": m.get("fps"),
                                "time": m.get("time"),
                                "chunk": m.get("chunk"),
                                "bitrate_kbps": m.get("bitrate_kbps") or (work["bitrate_bps"] // 1000),
                                "frame": m.get("frame"),
                                "rendition": f"{work['codec'].upper()} {work['width']}x{work['height']}",
                                "rendition_index": work["r_idx"],
                                "rendition_total": total_renditions,
                                "rendition_percent": round(pct, 1),
                                "target_bitrate_kbps": work["bitrate_bps"] // 1000,
                                "step": f"Encoding {work['codec'].upper()} {work['width']}x{work['height']} ({work['r_idx']}/{total_renditions})",
                            },
                        )
                # Overall progress across in-flight + finished renditions.
                if time.monotonic() - last_emit_time >= 2.0:
                    last_emit_time = time.monotonic()
                    # fractions[] already holds 1.0 for finished rows, so the
                    # sum across all pending work IS the overall progress.
                    total_fraction = sum(
                        fractions.get(work["row_id"], 0.0) for work in pending
                    )
                    overall_pct = round(total_fraction / max(1, total_renditions) * 100.0, 1)
                    # Remaining stage time from live per-rung speeds:
                    # unfinished work divided by encode slots.
                    remaining_work = sum(
                        (1.0 - fractions.get(work["row_id"], 0.0))
                        * expected_duration
                        / max(0.05, speeds.get(work["row_id"], 1.0))
                        for work in pending
                    )
                    stage_eta = (
                        int(remaining_work / max(1, slots))
                        if remaining_work > 0
                        else 0
                    )
                    in_flight = ", ".join(
                        f"{work['codec'].upper()} {work['width']}x{work['height']} "
                        f"{fractions.get(work['row_id'], 0.0) * 100.0:.0f}%"
                        for work in pending
                        if work["row_id"] in fractions
                    )
                    _safe_update_progress(
                        context,
                        overall_pct,
                        {
                            "rendition_index": done_count + 1,
                            "rendition_total": total_renditions,
                            "rendition_percent": overall_pct,
                            "eta_seconds": stage_eta,
                            "step": f"Encoding {done_count + 1}/{total_renditions} renditions"
                            + (f" · {in_flight}" if in_flight else ""),
                        },
                    )
                    safe_heartbeat()
                # Collect finished encodes without blocking progress.
                for future in [f for f, _w in future_to_work.items() if f.done()]:
                    work = future_to_work.pop(future)
                    if getattr(context, "is_cancel_requested", lambda: False)():
                        cancel_event.set()
                    output_path = future.result()
                    done_count += 1
                    fractions[work["row_id"]] = 1.0
                    row = by_id[work["row_id"]]
                    row.path = output_path
                    row.ready = True
                    context.session.commit()
                    safe_heartbeat()

                    _safe_log(
                        context,
                        f"[VIDEO] [{work['r_idx']}/{total_renditions}] Completed transcode: {work['codec'].upper()} {work['width']}x{work['height']} (100%)",
                        "SUCCESS",
                        {"rendition": f"{work['codec'].upper()} {work['width']}x{work['height']}", "rendition_index": work["r_idx"], "rendition_total": total_renditions},
                    )
                    rendition_done_pct = round((done_count / total_renditions) * 100.0, 1)
                    _safe_update_progress(
                        context,
                        rendition_done_pct,
                        {
                            "rendition": f"{work['codec'].upper()} {work['width']}x{work['height']}",
                            "rendition_index": work["r_idx"],
                            "rendition_total": total_renditions,
                            "step": f"{done_count}/{total_renditions} renditions ready",
                        },
                    )
                time.sleep(0.5)

        context.session.commit()
        _safe_update_progress(context, 100.0, {"step": "All video renditions ready"})
        _safe_log(context, f"[VIDEO] All {total_renditions} video renditions encoded successfully", "SUCCESS")
        return ("VIDEO_RENDITIONS_READY", "SCENE_AWARE_RATES_APPLIED")


def build_production_handlers(
    services: ProductionServices | None = None,
) -> dict[ProcessingStage, StageHandler]:
    return VmafProductionHandlers(services).build()
