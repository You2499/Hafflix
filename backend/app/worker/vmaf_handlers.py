from __future__ import annotations

import json
import queue
import shutil
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import suppress
from dataclasses import replace
from pathlib import Path
from typing import TYPE_CHECKING, Any

from sqlalchemy import select

from app.db import Scene, VideoRendition
from app.domain.models import ProcessingStage
from app.encode.ffmpeg import video_filter
from app.encode.planner import VideoRenditionSpec, build_verified_plan
from app.encode.quality_search import QualitySearchPolicy, search_bitrate
from app.encode.scene_rate import (
    SceneRateAllocation,
    allocate_scene_bitrates,
    deserialize_scene_rates,
    protect_uhd_samples,
    serialize_scene_rates,
)
from app.encode.vmaf import run_vmaf
from app.qc.identity import digest, encode_identity, matches_receipt, record_receipt
from app.media.probe import probe_file, snap_cfr_expr
from app.package.incremental import PLAYLIST, packaged_track, raw_path
from app.worker.handlers import ProductionHandlers, ProductionServices, _parse_time_seconds
from app.worker.space import video_space_budget
from app.worker.video_eta import EncodeClock, historical_fps, queue_eta

if TYPE_CHECKING:
    from app.worker.pipeline import StageContext, StageHandler

_SAMPLE_DURATION_SECONDS = 4.0
_SCENE_RATE_PREFIX = "SCENE_RATES:"


def _sample_offsets(
    scenes, peaks: list[float], duration: float, details: tuple[float, ...] = (),
) -> list[float]:
    """Reserve two motion windows and a distinct high-detail window."""
    span = min(_SAMPLE_DURATION_SECONDS, duration)
    offsets: list[float] = []

    def add(center: float) -> None:
        start = round(min(max(0.0, center - span / 2), duration - span), 3)
        if len(offsets) < 7 and all(abs(start - other) >= span / 2 for other in offsets):
            offsets.append(start)

    for center in peaks:
        if len(offsets) == 2:
            break
        add(center)
    for center in details:
        before = len(offsets)
        add(center)
        if len(offsets) > before:
            break
    ranked = sorted(scenes, key=lambda scene: scene.complexity, reverse=True)
    if ranked:
        def midpoint(scene) -> float:
            return (scene.start_seconds + scene.end_seconds) / 2

        add(midpoint(ranked[0]))
        short = next((s for s in ranked if s.end_seconds - s.start_seconds < span), None)
        if short is not None:
            add(midpoint(short))
        for fraction in (0.1, 0.35, 0.65, 0.85):
            add(midpoint(ranked[int(fraction * len(ranked))]))
    for fraction in (0.15, 0.25, 0.35, 0.50, 0.65, 0.80, 0.90, 0.0, 1.0):
        add(duration * fraction)
    return offsets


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
        try:
            return self._search_renditions(context)
        finally:
            shutil.rmtree(self._version_dir(context) / "quality-search", ignore_errors=True)

    def _search_renditions(self, context: StageContext) -> tuple[str, ...]:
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
                f"[QUALITY_SEARCH] Dolby Vision P{profile} uses its hardware-compatible base layer: "
                f"searching in {fallback.upper()} instead of DV (VMAF compares consistent grades)",
                "WARNING",
            )
        from app.encode.planner import mean_complexity as _mean_cplx

        _cmean = _mean_cplx([getattr(s, "complexity", 0.0) for s in scenes])
        specs = {
            (spec.codec, spec.width, spec.height): spec
            for spec in build_verified_plan(
                self._probe(context),
                source_path=self._source(context),
                on_dolby_vision_fallback=_note_dolby_vision_fallback,
                complexity_mean=_cmean,
                scene_count=len(scenes),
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
        # Result cache: retries re-runs pay zero. Key covers source bytes +
        # rung + cap + target (complexity-mean changes move the cap).
        # Stored OUTSIDE sample_root (wiped in finally below).
        import hashlib as _hl
        _cache_path = self._version_dir(context) / "quality-search-results.json"
        try:
            _src_sha = getattr(version, "source_sha256", "") or ""
        except Exception:
            _src_sha = ""
        _search_cache: dict[str, dict] = {}
        try:
            if _cache_path.is_file():
                _search_cache = json.loads(_cache_path.read_text(encoding="utf-8"))
        except Exception:
            _search_cache = {}
        policy_version = encode_identity()
        def _cache_key(spec: VideoRenditionSpec) -> str:
            key = f"{policy_version}|{_src_sha}|{spec!r}|{slice_offsets}|{slice_duration}|{fps}|{is_vfr}"
            return _hl.sha256(key.encode()).hexdigest()[:32]

        _saturated_codecs: set[str] = set()
        outputs: list[str] = []
        total_renditions = len(rows)

        source_path = self._source(context)
        encoder = self.encoder
        use_vt = self.services.use_videotoolbox
        ffmpeg_binary = self.services.ffmpeg_binary
        probe = self._probe(context)
        video = getattr(probe, "video", None)
        fps = getattr(video, "fps", None) or 24.0
        is_vfr = bool(getattr(video, "vfr", False))
        cfr = snap_cfr_expr(str(fps), None)[0] if is_vfr else None
        total_duration = getattr(probe, "duration_seconds", None) or 7200.0
        slice_duration = min(_SAMPLE_DURATION_SECONDS, total_duration)
        previous = getattr(context, "previous_outputs", {}).get(ProcessingStage.COMPLEXITY, ())
        peaks = [float(o.split(":", 1)[1]) for o in previous if o.startswith("MOTION_PEAK:")]
        details = tuple(float(o.split(":", 1)[1]) for o in previous if o.startswith("DETAIL_PEAK:"))
        slice_offsets = _sample_offsets(scenes, peaks, total_duration, details)
        outputs.extend(f"WINDOW:{start:.6f}" for start in slice_offsets)
        cancelled = getattr(context, "is_cancel_requested", lambda: False)
        _safe_log(
            context,
            f"[QUALITY_SEARCH] Testing {len(slice_offsets)} windows across {total_renditions} "
            "renditions with VideoToolbox. Checking slice means and weakest rolling second.",
            "INFO", {"total_renditions": total_renditions, "offsets_seconds": slice_offsets},
        )
        _safe_update_progress(context, 0.0, {"total_renditions": total_renditions})

        def search_one(snapshot: dict[str, Any]) -> dict[str, Any]:
            row_id = snapshot["id"]
            r_codec = snapshot["codec"]
            r_width = snapshot["width"]
            r_height = snapshot["height"]
            base_spec = snapshot["spec"]
            maximum_bitrate = base_spec.max_bitrate_bps
            frames_by_rate: dict[int, int] = {}
            sample_rates: dict[int, int] = {}
            worst_start_by_rate: dict[int, float] = {}
            window_order = list(slice_offsets)
            r_idx = snapshot["r_idx"]
            eval_iter = 0
            _ck = _cache_key(base_spec)
            _hit = _search_cache.get(_ck)
            if (isinstance(_hit, dict) and _hit.get("timestamp") in slice_offsets
                    and int(_hit.get("bitrate_bps", 0) or 0) > 0):
                # Legacy guard: entries written by the old saturated-ladder
                # shortcut carry vmaf 0.0 / 0 frames (never measured). Treat
                # as a miss so the rung gets a real search this time.
                if not (0 < float(_hit.get("vmaf", 0.0) or 0.0) <= 100) or int(_hit.get("frames", 0) or 0) <= 0:
                    pass
                else:
                    _safe_log(context, f"[QUALITY_SEARCH] [{r_idx}/{total_renditions}] cache hit: {int(_hit['bitrate_bps']) // 1000:,} kbps")
                    return {
                        "row_id": row_id, "r_idx": r_idx, "codec": r_codec,
                        "width": r_width, "height": r_height,
                        "bitrate_bps": int(_hit["bitrate_bps"]), "vmaf": float(_hit.get("vmaf", 0.0)),
                        "frames": int(_hit.get("frames", 0) or 0),
                        "saturated": bool(_hit.get("saturated", False)),
                        "sample_bps": _hit.get("sample_bps"),
                        "timestamp": _hit["timestamp"], "cached": True,
                    }
            # Every rung gets a real measurement, even when a same-codec
            # sibling already saturated: caps scale with pixels (e.g. 4K cap
            # ~2.25x the 1440p cap), so the top rung can still converge
            # where a lower rung failed. Shipping an unmeasured 0.0 is never
            # acceptable — below-target results ship the cap with their real
            # measured score instead.
            if r_codec in _saturated_codecs:
                _safe_log(
                    context,
                    f"[QUALITY_SEARCH] [{r_idx}/{total_renditions}] {r_codec.upper()} {r_width}x{r_height} "
                    f"searching anyway (same-codec sibling saturated, but this rung has its own cap "
                    f"{maximum_bitrate // 1000:,} kbps)",
                    "INFO",
                )

            def record(msg: str, lvl: str = "INFO", payload: dict | None = None) -> None:
                _safe_log(context, msg, lvl, payload)

            def metric(bitrate: int, _multiplier: float) -> float:
                nonlocal eval_iter
                if cancelled():
                    raise RuntimeError("video encode cancelled")
                eval_iter += 1
                spec = replace(base_spec, max_bitrate_bps=bitrate)

                record(
                    f"[QUALITY_SEARCH] [{r_idx}/{total_renditions}] {r_codec.upper()} {r_width}x{r_height} | "
                    f"Test #{eval_iter}: Testing {bitrate // 1000:,} kbps across {len(slice_offsets)} representative scenes...",
                    "INFO",
                    {"bitrate_kbps": bitrate // 1000, "rendition": f"{r_codec.upper()} {r_width}x{r_height}", "step": f"Rendition {r_idx}/{total_renditions} (iter {eval_iter})"},
                )

                scores: list[float] = []
                sample_bytes = 0
                total_frames = 0
                for s_idx, offset in enumerate(window_order):
                    if cancelled():
                        raise RuntimeError("video encode cancelled")
                    sample_path = sample_root / row_id / f"{bitrate}_s{s_idx}.mp4"
                    sample_path.parent.mkdir(parents=True, exist_ok=True)
                    try:
                        encoder.encode_video_sample(
                            source_path,
                            spec,
                            sample_path,
                            duration_seconds=slice_duration,
                            start_seconds=offset, fps=fps, is_vfr=is_vfr,
                            use_videotoolbox=use_vt,
                            cancel=cancelled,
                        )
                        res = run_vmaf(
                            source_path,
                            sample_path,
                            ffmpeg_binary=ffmpeg_binary,
                            duration_seconds=slice_duration,
                            width=r_width,
                            height=r_height,
                            reference_start=offset,
                            reference_filter=video_filter(spec, cfr),
                            ten_bit=spec.is_10bit, fps=fps,
                        )
                        if res.frames < max(1, int(fps * slice_duration * 0.9)):
                            raise RuntimeError(f"Truncated VMAF window at {offset:.3f}s")
                        # Tolerate two points below the slice target for a brief dip.
                        score = res.guarded_score
                        sample_bytes += sample_path.stat().st_size if sample_path.is_file() else 0
                        scores.append(score)
                        total_frames += res.frames
                        _safe_heartbeat = getattr(context, "heartbeat", lambda: None)
                        _safe_heartbeat()
                        record(
                            f"[QUALITY_SEARCH] [{r_idx}/{total_renditions}] Scene {s_idx + 1}/{len(slice_offsets)}: "
                            f"at {offset:.2f}s VMAF {res.score:.2f} (guarded {score:.2f}, {res.frames} frames)",
                            "DEBUG",
                            {"vmaf": round(res.score, 2), "scene": s_idx + 1, "bitrate_kbps": bitrate // 1000},
                        )
                        # A rejected candidate cannot recover on later samples.
                        # Always measure the entire cap and every passing candidate.
                        if bitrate < maximum_bitrate and score < policy.target_vmaf:
                            break
                    finally:
                        sample_path.unlink(missing_ok=True)
                        with suppress(OSError):
                            sample_path.parent.rmdir()

                if not scores or total_frames <= 0:
                    raise RuntimeError("VMAF produced no comparable frames")

                # Try the weakest window first on the next iteration.
                # Every accepted candidate still has to pass all windows.
                worst_score = min(scores)
                weakest = scores.index(worst_score)
                worst_start_by_rate[bitrate] = window_order[weakest]
                window_order.insert(0, window_order.pop(weakest))
                mean_score = sum(scores) / len(scores)
                frames_by_rate[bitrate] = total_frames
                sample_rates[bitrate] = round(8 * sample_bytes / (len(scores) * slice_duration))

                record(
                    f"[QUALITY_SEARCH] [{r_idx}/{total_renditions}] {r_codec.upper()} {r_width}x{r_height} | "
                    f"Test #{eval_iter}: {bitrate // 1000:,} kbps -> worst VMAF {worst_score:.2f} (mean {mean_score:.2f}) ({total_frames} frames across {len(scores)} scenes)",
                    "INFO",
                    {"vmaf": round(worst_score, 2), "vmaf_mean": round(mean_score, 2), "vmaf_min": round(worst_score, 2), "bitrate_kbps": bitrate // 1000, "rendition": f"{r_codec.upper()} {r_width}x{r_height}", "step": f"Rendition {r_idx}/{total_renditions} (iter {eval_iter})"},
                )

                # Smoothly glide intermediate progress bar across test iterations
                iter_fraction = min(0.95, eval_iter / (action_iters + 1))
                rung_base_pct = ((r_idx - 1) / total_renditions) * 100.0
                rung_span_pct = (1.0 / total_renditions) * 100.0
                current_pct = round(rung_base_pct + (iter_fraction * rung_span_pct), 1)
                _safe_update_progress(
                    context,
                    current_pct,
                    {
                        "step": f"Rendition {r_idx}/{total_renditions} · test #{eval_iter} ({bitrate // 1000:,} kbps -> VMAF {worst_score:.1f} worst)",
                        "rendition": f"{r_codec.upper()} {r_width}x{r_height}",
                        "bitrate_kbps": bitrate // 1000,
                        "vmaf": round(worst_score, 2),
                    },
                )
                return worst_score

            from app.encode.quality_search import (
                early_stop_for_title,
                iterations_for_title,
            )

            baseline_policy = QualitySearchPolicy()
            min_floor = getattr(base_spec, "min_bitrate_bps", baseline_policy.minimum_bitrate_bps)
            # Action-class: 5 guesses + tight 0.5 stop; calm: 3 + 0.8.
            # Strictly sequential (slots=1), HW-only samples, no parallel.
            action_iters = iterations_for_title(scene_inputs)
            action_stop = early_stop_for_title(scene_inputs)
            policy = QualitySearchPolicy(
                target_vmaf=base_spec.quality_target,
                minimum_bitrate_bps=min(min_floor, maximum_bitrate),
                maximum_bitrate_bps=maximum_bitrate,
                iterations=action_iters,
                early_stop_vmaf=action_stop,
                defer_maximum=len(slice_offsets) > 1,
            )
            record(
                f"[QUALITY_SEARCH] [{r_idx}/{total_renditions}] Starting worst-case VMAF search for {r_codec.upper()} {r_width}x{r_height} "
                f"(floor: {policy.minimum_bitrate_bps // 1000:,} kbps, cap: {maximum_bitrate // 1000:,} kbps, target worst: {getattr(policy, 'target_vmaf', 92.0):.1f}, "
                f"slices: {len(slice_offsets)}, iters: {action_iters})...",
                "INFO",
                {"rendition": f"{r_codec.upper()} {r_width}x{r_height}", "step": f"Rendition {r_idx}/{total_renditions}"},
            )
            result = search_bitrate(scene_inputs, metric, policy)
            # The mean complexity of a quiet title must not become a hard
            # limit on its most demanding window. Reopen only the untested
            # upper interval, once, and measure the full cap before shipping.
            limit = base_spec.uhd_limit_bps
            if not result.target_reached and limit is not None and limit > maximum_bitrate:
                record(
                    f"[QUALITY_SEARCH] {r_codec.upper()} {r_width}x{r_height} missed "
                    f"{policy.target_vmaf:.1f} at {maximum_bitrate / 1e6:.2f} Mbps. "
                    f"Testing up to {limit / 1e6:.2f} Mbps for difficult windows."
                )
                policy = replace(
                    policy, minimum_bitrate_bps=min(maximum_bitrate + 1000, limit),
                    maximum_bitrate_bps=limit, defer_maximum=False,
                )
                maximum_bitrate = limit
                result = search_bitrate(scene_inputs, metric, policy)
            if result.bitrate_bps not in frames_by_rate:
                raise RuntimeError("quality search completed without a VMAF result")
            if not result.target_reached:
                record(
                    f"[QUALITY_SEARCH] [{r_idx}/{total_renditions}] {r_codec.upper()} {r_width}x{r_height} "
                    f"could not reach worst-case target VMAF {getattr(policy, 'target_vmaf', 90.0):.1f} "
                    f"(worst {result.vmaf:.2f} at cap {maximum_bitrate // 1000:,} kbps) — "
                    "shipping capped bitrate, flagged for review",
                    "WARN",
                    {"rendition": f"{r_codec.upper()} {r_width}x{r_height}", "target_reached": False},
                )
            elif result.bitrate_bps >= int(maximum_bitrate * 0.80):
                # Near-cap saturation: +50% bits buys <1 VMAF on grain/noise.
                # Ship it (cap prevents explosion) but surface it loudly —
                # admin UI + logs show this as diminishing-returns, never silent.
                record(
                    f"[QUALITY_SEARCH] [{r_idx}/{total_renditions}] {r_codec.upper()} {r_width}x{r_height} "
                    f"near-cap saturation: {result.bitrate_bps // 1000:,} kbps is >=80% of cap "
                    f"(worst {result.vmaf:.2f}) — diminishing returns, review grain/noise",
                    "WARNING",
                    {"rendition": f"{r_codec.upper()} {r_width}x{r_height}", "target_reached": True, "saturated": True},
                )
            return {
                "row_id": row_id,
                "r_idx": r_idx,
                "codec": r_codec,
                "width": r_width,
                "height": r_height,
                "bitrate_bps": result.bitrate_bps,
                "vmaf": result.vmaf,
                "frames": frames_by_rate[result.bitrate_bps],
                "sample_bps": sample_rates[result.bitrate_bps],
                "timestamp": worst_start_by_rate[result.bitrate_bps],
                "cached": False,
                "saturated": not result.target_reached,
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
        # The session and progress callbacks belong to the worker thread.
        done_count = 0
        for snapshot in snapshots:
            if cancelled():
                raise RuntimeError("quality search cancelled")
            outcome = search_one(snapshot)
            done_count += 1
            if outcome.get("saturated"):
                outputs.append(f"SATURATED:{outcome['row_id']}")
                _saturated_codecs.add(outcome["codec"])
            outputs.append("SEARCH_WINDOW:" + outcome["row_id"] + ":" + json.dumps({
                "timestamp": outcome["timestamp"], "score": outcome["vmaf"],
                "rate": outcome["bitrate_bps"], "frames": outcome["frames"],
                "at_limit_below_target": outcome["saturated"], "sample_bps": outcome["sample_bps"],
            }, separators=(",", ":"), allow_nan=False))
            if not outcome.get("cached"):
                _search_cache[_cache_key(snapshot["spec"])] = {
                    "bitrate_bps": outcome["bitrate_bps"], "vmaf": outcome["vmaf"],
                    "timestamp": outcome["timestamp"],
                    "frames": outcome["frames"], "sample_bps": outcome["sample_bps"],
                    "saturated": bool(outcome.get("saturated", False)),
                }
                try:
                    _cache_path.write_text(json.dumps(_search_cache), encoding="utf-8")
                except Exception:
                    pass
            row = by_id[outcome["row_id"]]
            row.bitrate_bps = outcome["bitrate_bps"]
            outputs.append(
                "QUALITY_SEARCH:"
                f"{outcome['codec']}:{outcome['width']}x{outcome['height']}:"
                f"{outcome['bitrate_bps']}:{outcome['vmaf']:.3f}:{outcome['frames']}"
            )

            _safe_log(
                context,
                f"[QUALITY_SEARCH] [{outcome['r_idx']}/{total_renditions}] {outcome['codec'].upper()} {outcome['width']}x{outcome['height']} "
                f"{'SHIPPED cap below target' if outcome.get('saturated') else 'CONVERGED worst-case'}: {outcome['bitrate_bps'] // 1000:,} kbps with worst VMAF {outcome['vmaf']:.2f}"
                + (" (target not reached — closest achievable, shipped as-is)" if outcome.get("saturated") else ""),
                "WARNING" if outcome.get("saturated") else "SUCCESS",
                {"vmaf": round(outcome["vmaf"], 2), "bitrate_kbps": outcome["bitrate_bps"] // 1000, "rendition": f"{outcome['codec'].upper()} {outcome['width']}x{outcome['height']}", "rendition_index": outcome["r_idx"], "rendition_total": total_renditions, "saturated": bool(outcome.get("saturated", False))},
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

        # Enforce Monotonic Ladder & Minimum Bitrate Invariants
        # New pipeline: floor is dynamic (pixels*0.08*fps for action-class,
        # 500k baseline otherwise) via planner.dynamic_floor_bps — never a
        # hardcoded constant. HW-only, calm titles unaffected.
        from app.encode.planner import dynamic_floor_bps

        try:
            _probe_fps = float(getattr(self._probe(context).video, "fps", 0.0) or 0.0) or None
        except Exception:
            _probe_fps = None
        try:
            _mean_c = sum(getattr(s, "complexity", 0.0) for s in scenes) / max(1, len(scenes))
        except Exception:
            _mean_c = None
        for row in rows:
            spec = specs.get((row.codec, row.width, row.height))
            planned_floor = getattr(spec, "min_bitrate_bps", 500_000) if spec else 500_000
            dyn_floor = dynamic_floor_bps(row.width, row.height, _probe_fps, _mean_c, len(scenes))
            floor = max(int(planned_floor or 0), int(dyn_floor or 0), 500_000)
            if row.bitrate_bps < floor:
                _safe_log(
                    context,
                    f"[QUALITY_SEARCH] Enforcing dynamic action floor on {row.codec.upper()} {row.width}x{row.height}: "
                    f"raising from {row.bitrate_bps // 1000:,} kbps to floor {floor // 1000:,} kbps "
                    f"(pixels*0.08*fps guardrail for action-class)",
                    "WARNING",
                    {"rendition": f"{row.codec.upper()} {row.width}x{row.height}", "floor_kbps": floor // 1000},
                )
                row.bitrate_bps = floor

        for codec_group in ["h264", "hevc", "av1"]:
            group_rows = sorted(
                [r for r in rows if r.codec == codec_group],
                key=lambda r: (r.width, r.height),
            )
            for i in range(1, len(group_rows)):
                if group_rows[i].bitrate_bps < group_rows[i - 1].bitrate_bps:
                    _safe_log(
                        context,
                        f"[QUALITY_SEARCH] Enforcing ladder monotonic invariant for {codec_group.upper()}: "
                        f"{group_rows[i].width}x{group_rows[i].height} ({group_rows[i].bitrate_bps // 1000:,} kbps) "
                        f"was below {group_rows[i - 1].width}x{group_rows[i - 1].height} ({group_rows[i - 1].bitrate_bps // 1000:,} kbps). "
                        f"Clamping to {group_rows[i - 1].bitrate_bps // 1000:,} kbps.",
                        "WARNING",
                    )
                    group_rows[i].bitrate_bps = group_rows[i - 1].bitrate_bps

        for row in rows:
            allocs = allocate_scene_bitrates(scene_inputs, row.bitrate_bps)
            spec = specs[(row.codec, row.width, row.height)]
            if spec.uhd_limit_bps is not None:
                allocs = protect_uhd_samples(
                    allocs, row.bitrate_bps, spec.min_bitrate_bps, slice_offsets, slice_duration,
                )
            outputs.append(f"{_SCENE_RATE_PREFIX}{row.id}:{serialize_scene_rates(allocs)}")

        context.session.commit()
        _safe_update_progress(context, 100.0, {"step": "All renditions complete"})
        if _saturated_codecs:
            _safe_log(context, f"[QUALITY_SEARCH] All {total_renditions} renditions measured; "
                        f"codec(s) {sorted(_saturated_codecs)} shipped cap(s) below target (closest achievable, flagged for review)", "WARNING")
        else:
            _safe_log(context, f"[QUALITY_SEARCH] All {total_renditions} renditions successfully optimized with motion-aware VMAF", "SUCCESS")
        return tuple(outputs)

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
                f"[VIDEO] Dolby Vision P{profile} uses its hardware-compatible base layer: "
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
        windows = [float(s.split(":")[1]) for s in quality_outputs if s.startswith("WINDOW:")]
        # First motion window, then reserved detail window if available.
        priority = windows[:1] + (windows[2:3] or windows[1:2])
        centers = tuple(t + _SAMPLE_DURATION_SECONDS / 2 for t in dict.fromkeys(priority + windows))
        analysis = context.previous_outputs.get(ProcessingStage.COMPLEXITY, ())
        centers += tuple(float(o.split(":", 1)[1]) for o in analysis
                         if o.startswith(("MOTION_PEAK:", "DETAIL_PEAK:")))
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

        from app.worker.resources import detect_profile
        slots = detect_profile().encode_slots
        source_path = self._source(context)
        encoder = self.encoder
        use_vt = self.services.use_videotoolbox
        cancel_event = threading.Event()
        try:
            source_fps: float | None = self._probe(context).video.fps
        except Exception:
            source_fps = None
        try:
            source_vfr: bool = bool(self._probe(context).video.vfr)
        except Exception:
            source_vfr = False
        expected_duration = float(
            getattr(asset, "duration_seconds", None)
            or getattr(self._probe(context), "duration_seconds", None)
            or 1.0
        )
        # Granular progress: workers parse ffmpeg stderr and push metrics
        # into this queue (no session touches off-thread); the main thread
        # below replays them as throttled logs + progress commits.
        prog_queue: "queue.Queue[tuple[str, str, dict[str, Any]]]" = queue.Queue()

        def encode_one(work: dict[str, Any]) -> tuple[str, tuple[dict, ...]]:
            row_id = work["row_id"]

            def _report(metrics: dict[str, Any]) -> None:
                prog_queue.put(("progress", row_id, dict(metrics)))

            if work["allocations"]:
                encoded = encoder.encode_video_scene_aware(
                    source_path,
                    work["spec"],
                    work["output_dir"],
                    work["allocations"],
                    verify_centers=centers,
                    use_videotoolbox=use_vt,
                    cancel=cancel_event.is_set,
                    heartbeat=None,
                    on_line=None,
                    on_progress=_report,
                    fps=source_fps,
                    is_vfr=source_vfr,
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
                    is_vfr=source_vfr,
                )
            prog_queue.put(("done", row_id, {}))
            return str(encoded.path), encoded.chunk_checks

        policy_version = encode_identity()
        pending: list[dict[str, Any]] = []
        for r_idx, row in enumerate(rows, start=1):
            target_path = Path(row.path)
            plan_key = digest(policy_version, getattr(version, "source_sha256", ""), source_fps,
                              source_vfr, specs[(row.codec, row.width, row.height)],
                              row.bitrate_bps, scene_rates.get(row.id, ()), centers)
            if target_path.name == PLAYLIST:
                root = self._version_dir(context)
                if packaged_track(root, row, version.source_sha256, plan_key):
                    _safe_log(context, f"[VIDEO] Reused verified package for {row.codec} {row.height}p", "INFO")
                    continue
                target_path = raw_path(root, row, True)
                row.path = str(target_path)
                row.ready = False
            if not target_path.name.endswith(".mp4"):
                target_path = target_path.parent / f"{row.codec}-{row.width}x{row.height}.mp4"
            else:
                expected_filename = f"{row.codec}-{row.width}x{row.height}.mp4"
                if target_path.name != expected_filename:
                    candidate = target_path.parent / expected_filename
                    if candidate.exists():
                        target_path = candidate

            if matches_receipt(target_path, plan_key) and target_path.stat().st_size > 10_000:
                # Verify — not just size: a killed run never leaves a final
                # path (encoder swaps .partial atomically), but a foreign or
                # truncated file must never pass as a rendition. Color tags
                # included: Mutiny's tonemapped H.264 carried PQ VUI at the
                # right size/duration/dims and would otherwise be reused.
                try:
                    probe_res = probe_file(target_path)
                    dur_ok = (abs(probe_res.duration_seconds - expected_duration) < 0.25
                              and probe_res.video.video_codec == row.codec
                              and probe_res.video.pixel_format == row.pixel_format)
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

            row.ready = False
            base = specs[(row.codec, row.width, row.height)]
            pending.append(
                {
                    "row_id": row.id,
                    "r_idx": r_idx,
                    "codec": row.codec,
                    "width": row.width,
                    "height": row.height,
                    "bitrate_bps": row.bitrate_bps,
                    "plan_key": plan_key,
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

        context.session.commit()
        # Parallel encode: workers run pure ffmpeg (no session); this thread
        # owns commits, progress, heartbeat and cancel.
        by_id = {row.id: row for row in rows}
        work_by_id = {work["row_id"]: work for work in pending}
        space = None
        if pending and getattr(version, "source_sha256", None) and hasattr(context, "storage"):
            samples = {key: json.loads(data) for line in quality_outputs
                       if line.startswith("SEARCH_WINDOW:")
                       for _, key, data in [line.split(":", 2)]}
            space = video_space_budget(context, version, rows, work_by_id, samples,
                                       expected_duration, self._version_dir(context))
            space.check(context)
        fractions: dict[str, float] = {}
        history = historical_fps(context.session)
        clocks = {r.id: EncodeClock.plan(r, expected_duration, source_fps or 24, slots, history)
                  for r in rows}
        last_log_time: dict[str, float] = {}
        last_log_pct: dict[str, float] = {}
        last_emit_time = 0.0
        done_count = total_renditions - len(pending)
        # Fixed wall-time weights, including the sharing of the HD slots.
        costs = {k: c.prior / c.lanes for k, c in clocks.items()}
        total_cost = sum(costs.values())
        def video_progress():
            left = sum(costs[k] * (1 - fractions.get(k, 0)) for k in work_by_id)
            return round(100 * (1 - left / total_cost), 1)

        # Bound in-flight buffers. Keep UHD + its VMAF checks exclusive.
        backlog = sorted(pending, key=lambda w: w["width"] * w["height"])
        schedule = [clocks[w["row_id"]] for w in backlog]
        with ThreadPoolExecutor(max_workers=slots, thread_name_prefix="cinema-encode") as pool:
            future_to_work = {}
            while future_to_work or backlog:
                while backlog and len(future_to_work) < slots and not cancel_event.is_set():
                    work = backlog[0]
                    if future_to_work and (work["width"] > 1920 or work["height"] > 1080):
                        break
                    backlog.pop(0)
                    clocks[work["row_id"]].observe(time.monotonic(), 0, "warmup")
                    future_to_work[pool.submit(encode_one, work)] = work
                if not future_to_work:
                    raise RuntimeError("video encode cancelled by user")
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
                    if "scene_trial" in m:
                        _safe_log(context, f"[VIDEO] {work['codec']} {work['height']}p "
                                  f"chunk {m['scene_trial']}: {m['saved_bytes']:,} bytes saved "
                                  "with exact frame matching", "INFO", m)
                        continue
                    time_sec = _parse_time_seconds(m.get("time"))
                    now = time.monotonic()
                    clock = clocks[row_id]
                    if clock.fraction == 1:
                        continue
                    clock.observe(now, time_sec / expected_duration, m.get("phase", "encode"),
                                  bool(m.get("resumed")))
                    fractions[row_id] = clock.fraction
                    if "phase" in m:
                        continue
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
                    overall_pct = video_progress()
                    stage_eta = queue_eta(schedule, slots, last_emit_time)
                    in_flight = ", ".join(
                        f"{work['codec'].upper()} {work['width']}x{work['height']} "
                        f"{clocks[work['row_id']].phase} "
                        f"{fractions.get(work['row_id'], 0.0) * 100.0:.1f}%"
                        for work in pending
                        if 0 < fractions.get(work["row_id"], 0) < 1
                    )
                    _safe_update_progress(
                        context,
                        overall_pct,
                        {
                            "rendition_total": total_renditions,
                            "eta_seconds": stage_eta,
                            "step": f"{done_count}/{total_renditions} renditions ready"
                            + (f" · {in_flight}" if in_flight else ""),
                        },
                    )
                    safe_heartbeat()
                # Collect finished encodes without blocking progress.
                for future in [f for f, _w in future_to_work.items() if f.done()]:
                    work = future_to_work.pop(future)
                    if getattr(context, "is_cancel_requested", lambda: False)():
                        cancel_event.set()
                    try:
                        output_path, checks = future.result()
                    except Exception:
                        cancel_event.set()
                        raise
                    record_receipt(Path(output_path), work["plan_key"], checks)
                    for check in checks:
                        _safe_log(
                            context, f"[VIDEO] {work['codec']} at {check['timestamp']}s "
                            f"guarded VMAF {check['score']:.2f} at {check['rate'] / 1e6:.2f} Mbps",
                            "INFO" if check["score"] >= work["spec"].quality_target else "WARNING", check,
                        )
                    done_count += 1
                    timing = clocks[work["row_id"]].finish(time.monotonic())
                    fractions[work["row_id"]] = 1.0
                    row = by_id[work["row_id"]]
                    row.path = output_path
                    row.ready = True
                    context.session.commit()
                    safe_heartbeat()
                    if space:
                        space.completed(row.id, Path(output_path).stat().st_size)
                        try:
                            space.check(context)
                        except Exception:
                            cancel_event.set()
                            raise

                    _safe_log(
                        context,
                        f"[VIDEO] [{work['r_idx']}/{total_renditions}] Completed transcode: {work['codec'].upper()} {work['width']}x{work['height']} (100%)",
                        "SUCCESS",
                        {"rendition": f"{work['codec'].upper()} {work['width']}x{work['height']}", "rendition_index": work["r_idx"], "rendition_total": total_renditions, **timing},
                    )
                    rendition_done_pct = video_progress()
                    _safe_update_progress(
                        context,
                        rendition_done_pct,
                        {
                            "rendition": f"{work['codec'].upper()} {work['width']}x{work['height']}",
                            "rendition_index": work["r_idx"],
                            "rendition_total": total_renditions,
                            "eta_seconds": queue_eta(schedule, slots, time.monotonic()),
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
