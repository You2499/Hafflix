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
from app.encode.dolby_vision import (
    HLG_FALLBACK_COLORS,
    HDR10_FALLBACK_COLORS,
    dolby_vision_fallback_kind,
)
from app.encode.planner import VideoRenditionSpec, build_verified_plan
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


def sample_search_spec(base_spec: VideoRenditionSpec) -> VideoRenditionSpec:
    """Spec actually encoded during VMAF quality search.

    DV sample encodes are impossible by construction: search samples are
    cut from SDR reference slices (CRF-0 libx264), which can never carry
    per-frame RPU — x265 hard-fails on frame 0 demanding
    AV_FRAME_DATA_DOVI_METADATA. So DV rungs search their compatibility
    twin instead (same codec/geometry, HDR10 or HLG base, tonemapped SDR
    for Profile 5): VMAF needs consistent grades on both sides anyway.
    The converged bitrate still applies to the DV rung; the real DV encode
    happens at VIDEO time from the true source, where the plan-time RPU
    probe governs. Non-DV specs pass through untouched (identity).
    """
    if base_spec.dolby_vision_profile is None:
        return base_spec
    fallback = dolby_vision_fallback_kind(
        base_spec.dolby_vision_profile,
        base_spec.dolby_vision_compatibility_id,
    ) or "hdr10"
    if fallback == "sdr":
        return replace(
            base_spec,
            dolby_vision_profile=None,
            dolby_vision_level=None,
            dolby_vision_compatibility_id=None,
            color_primaries="bt709",
            transfer="bt709",
            matrix="bt709",
            tonemap_sdr=True,
            source_transfer=base_spec.transfer,
            is_10bit=False,
        )
    primaries, transfer, matrix = (
        HLG_FALLBACK_COLORS if fallback == "hlg" else HDR10_FALLBACK_COLORS
    )
    return replace(
        base_spec,
        dolby_vision_profile=None,
        dolby_vision_level=None,
        dolby_vision_compatibility_id=None,
        color_primaries=primaries,
        transfer=transfer,
        matrix=matrix,
    )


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
        import json as _json
        _cache_path = self._version_dir(context) / "quality-search-results.json"
        try:
            _src_sha = getattr(version, "source_sha256", "") or ""
        except Exception:
            _src_sha = ""
        _search_cache: dict[str, dict] = {}
        try:
            if _cache_path.is_file():
                _search_cache = _json.loads(_cache_path.read_text(encoding="utf-8"))
        except Exception:
            _search_cache = {}
        def _cache_key(codec, w, h, cap, tgt) -> str:
            return _hl.sha256(f"{_src_sha}|{codec}|{w}x{h}|{cap}|{tgt}".encode()).hexdigest()[:32]
        _saturated_codecs: set[str] = set()
        outputs: list[str] = []
        total_renditions = len(rows)

        _safe_log(
            context,
            f"[QUALITY_SEARCH] Initiating worst-case VMAF optimization across {total_renditions} renditions "
            f"(target worst VMAF: {QualitySearchPolicy().target_vmaf:.1f}, 7 slices incl. short hard cuts + max, "
            f"HW-only VT samples, strictly sequential)",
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

        total_duration = getattr(self._probe(context), "duration_seconds", 0.0) or 7200.0
        start_bound = 180.0 if total_duration >= 600.0 else (total_duration * 0.10)
        end_bound = (total_duration - 300.0) if total_duration >= 600.0 else (total_duration * 0.90)
        slice_duration = 4.0
        # New pipeline: 7 slices incl. short hard cuts + max. Long scenes
        # (>=4.5s) take centered 4s slices as before; short hard scenes
        # (2.0-4.5s, complexity>=0.40) are tested via a 4s window centered
        # on the scene and clamped into bounds — so 2s swings count instead
        # of being thrown away (Spider-Man lost 66% of scenes before).
        # Quantiles p15/p30/p50/p70/p85/p95/max guarantee the hardest slice
        # is always in the set. Sequential, HW-only, no parallel.
        long_candidates = [
            s for s in scenes
            if s.start_seconds >= start_bound
            and (s.end_seconds - s.start_seconds) >= (slice_duration + 0.5)
            and getattr(s, "complexity", 0.0) >= 0.15
        ]
        if len(long_candidates) < 7:
            long_candidates = [
                s for s in scenes
                if s.start_seconds >= start_bound
                and (s.end_seconds - s.start_seconds) >= (slice_duration + 0.5)
                and getattr(s, "complexity", 0.0) >= 0.05
            ]
        short_hard = [
            s for s in scenes
            if s.start_seconds >= start_bound
            and 2.0 <= (s.end_seconds - s.start_seconds) < (slice_duration + 0.5)
            and getattr(s, "complexity", 0.0) >= 0.40
        ]
        short_hard = sorted(short_hard, key=lambda s: getattr(s, "complexity", 0.0), reverse=True)[:2]
        candidates = list(long_candidates)
        # Merge short-hards if they outrank the soft tail (avoid duplicates).
        seen_ids = {id(s) for s in candidates}
        for s in short_hard:
            if id(s) not in seen_ids:
                candidates.append(s)

        def _slice_offset_for(scene) -> float:
            dur = scene.end_seconds - scene.start_seconds
            if dur >= slice_duration + 0.5:
                return scene.start_seconds + max(0.5, (dur - slice_duration) / 2.0)
            center = (scene.start_seconds + scene.end_seconds) / 2.0
            off = center - slice_duration / 2.0
            return min(max(off, max(0.0, start_bound)), max(0.0, end_bound - slice_duration))

        if len(candidates) >= 7:
            sorted_scenes = sorted(candidates, key=lambda s: getattr(s, "complexity", 0.0))
            n = len(sorted_scenes)
            picks = [
                sorted_scenes[min(n - 1, int(n * 0.15))],
                sorted_scenes[min(n - 1, int(n * 0.30))],
                sorted_scenes[min(n - 1, int(n * 0.50))],
                sorted_scenes[min(n - 1, int(n * 0.70))],
                sorted_scenes[min(n - 1, int(n * 0.85))],
                sorted_scenes[min(n - 1, int(n * 0.95))],
                sorted_scenes[n - 1],
            ]
            # De-dupe while keeping max guaranteed last.
            uniq: list = []
            for s in picks:
                if all(s is not u for u in uniq):
                    uniq.append(s)
            # Top up from hardest shorts if dedupe shrank us.
            for s in sorted(short_hard, key=lambda s: getattr(s, "complexity", 0.0), reverse=True):
                if len(uniq) >= 7:
                    break
                if all(s is not u for u in uniq):
                    uniq.insert(len(uniq) - 1, s)
            selected = uniq[:7]
            # Guarantee max-complexity scene overall is represented.
            hardest = max(candidates, key=lambda s: getattr(s, "complexity", 0.0))
            if all(hardest is not u for u in selected):
                selected[-1] = hardest
            slice_offsets = [_slice_offset_for(s) for s in selected]
        elif len(candidates) >= 3:
            sorted_scenes = sorted(candidates, key=lambda s: getattr(s, "complexity", 0.0))
            low_idx = int(len(sorted_scenes) * 0.25)
            mid_idx = int(len(sorted_scenes) * 0.50)
            high_idx = int(len(sorted_scenes) * 0.80)
            selected = [sorted_scenes[low_idx], sorted_scenes[mid_idx], sorted_scenes[high_idx]]
            slice_offsets = [_slice_offset_for(s) for s in selected]
        else:
            slice_offsets = [
                total_duration * 0.15,
                total_duration * 0.25,
                total_duration * 0.35,
                total_duration * 0.50,
                total_duration * 0.65,
                total_duration * 0.80,
                total_duration * 0.90,
            ]
        ref_snippets: list[Path] = []
        ref_dir = sample_root / "ref_slices"
        ref_dir.mkdir(parents=True, exist_ok=True)
        import subprocess as _sp
        for s_idx, s_off in enumerate(slice_offsets):
            ref_path = ref_dir / f"ref_slice_{s_idx}.mp4"
            if not ref_path.is_file() or ref_path.stat().st_size == 0:
                _sp.run([
                    ffmpeg_binary, "-hide_banner", "-y",
                    "-ss", f"{s_off:.3f}", "-i", str(source_path),
                    "-t", f"{slice_duration:.3f}",
                    "-c:v", "libx264", "-crf", "0", "-preset", "ultrafast",
                    "-an", str(ref_path)
                ], check=True, capture_output=True)
            ref_snippets.append(ref_path)

        def search_one(snapshot: dict[str, Any]) -> dict[str, Any]:
            row_id = snapshot["id"]
            r_codec = snapshot["codec"]
            r_width = snapshot["width"]
            r_height = snapshot["height"]
            maximum_bitrate = snapshot["bitrate_bps"]
            base_spec = snapshot["spec"]
            # DV rungs search their compatibility twin: SDR reference slices
            # can never feed x265 the per-frame RPU a DV sample encode
            # demands (frame-0 AV_FRAME_DATA_DOVI_METADATA crash). The
            # converged bitrate still lands on the DV rung below.
            search_spec = sample_search_spec(base_spec)
            if search_spec is not base_spec:
                _safe_log(
                    context,
                    f"[QUALITY_SEARCH] [{snapshot['r_idx']}/{total_renditions}] Dolby Vision rung searches its "
                    f"{search_spec.transfer or 'HDR'} twin instead (VMAF compares consistent grades; "
                    "DV encodes from the true source at VIDEO time)",
                    "WARNING",
                )
            r_idx = snapshot["r_idx"]
            records: list[tuple[str, str, str, dict | None]] = []
            last_vmaf: VmafResult | None = None
            eval_iter = 0
            _ck = _cache_key(r_codec, r_width, r_height, maximum_bitrate, getattr(QualitySearchPolicy(), "target_vmaf", 92.0))
            _hit = _search_cache.get(_ck)
            if isinstance(_hit, dict) and int(_hit.get("bitrate_bps", 0) or 0) > 0:
                # Legacy guard: entries written by the old saturated-ladder
                # shortcut carry vmaf 0.0 / 0 frames (never measured). Treat
                # as a miss so the rung gets a real search this time.
                if float(_hit.get("vmaf", 0.0) or 0.0) <= 0.0 and int(_hit.get("frames", 0) or 0) <= 0:
                    pass
                else:
                    _allocs = allocate_scene_bitrates(scene_inputs, int(_hit["bitrate_bps"]))
                    return {
                        "row_id": row_id, "r_idx": r_idx, "codec": r_codec,
                        "width": r_width, "height": r_height,
                        "bitrate_bps": int(_hit["bitrate_bps"]), "vmaf": float(_hit.get("vmaf", 0.0)),
                        "frames": int(_hit.get("frames", 0) or 0),
                        "allocations": serialize_scene_rates(_allocs),
                        "saturated": bool(_hit.get("saturated", False)),
                        "records": [("log", f"[QUALITY_SEARCH] [{r_idx}/{total_renditions}] cache hit: {int(_hit['bitrate_bps']) // 1000:,} kbps", "INFO", None)],
                        "cached": True,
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
                records.append(("log", msg, lvl, payload))
                _safe_log(context, msg, lvl, payload)

            def metric(bitrate: int, _multiplier: float) -> float:
                nonlocal last_vmaf, eval_iter
                if cancel_event.is_set():
                    raise RuntimeError("video encode cancelled")
                eval_iter += 1
                spec = replace(search_spec, max_bitrate_bps=bitrate)

                record(
                    f"[QUALITY_SEARCH] [{r_idx}/{total_renditions}] {r_codec.upper()} {r_width}x{r_height} | "
                    f"Test #{eval_iter}: Testing {bitrate // 1000:,} kbps across {len(ref_snippets)} representative scenes...",
                    "INFO",
                    {"bitrate_kbps": bitrate // 1000, "rendition": f"{r_codec.upper()} {r_width}x{r_height}", "step": f"Rendition {r_idx}/{total_renditions} (iter {eval_iter})"},
                )

                scores: list[float] = []
                total_frames = 0
                for s_idx, ref_file in enumerate(ref_snippets):
                    if cancel_event.is_set():
                        raise RuntimeError("video encode cancelled")
                    sample_path = sample_root / row_id / f"{bitrate}_s{s_idx}.mp4"
                    sample_path.parent.mkdir(parents=True, exist_ok=True)
                    try:
                        encoder.encode_video_sample(
                            ref_file,
                            spec,
                            sample_path,
                            duration_seconds=slice_duration,
                            use_videotoolbox=use_vt,
                            cancel=cancel_event.is_set,
                        )
                        res = run_vmaf(
                            ref_file,
                            sample_path,
                            ffmpeg_binary=ffmpeg_binary,
                            duration_seconds=slice_duration,
                            width=r_width,
                            height=r_height,
                        )
                        scores.append(res.score)
                        total_frames += res.frames
                        record(
                            f"[QUALITY_SEARCH] [{r_idx}/{total_renditions}] Scene {s_idx + 1}/{len(ref_snippets)}: "
                            f"VMAF {res.score:.2f} ({res.frames} frames @ {bitrate // 1000:,} kbps)",
                            "DEBUG",
                            {"vmaf": round(res.score, 2), "scene": s_idx + 1, "bitrate_kbps": bitrate // 1000},
                        )
                    finally:
                        sample_path.unlink(missing_ok=True)
                        with suppress(OSError):
                            sample_path.parent.rmdir()

                if not scores or total_frames <= 0:
                    raise RuntimeError("VMAF produced no comparable frames")

                # New pipeline: judge by WORST slice, not mean. Mean hid a 90
                # action slice behind four 97+ dialogue slices (Spider-Man
                # shipped 4.6M at mean-95 while action sat ~90). Worst forces
                # bits up until the hardest of the 7 passes. Mean still logged
                # for visibility; search drives on min.
                worst_score = min(scores)
                mean_score = sum(scores) / len(scores)
                last_vmaf = VmafResult(score=worst_score, frames=total_frames)

                record(
                    f"[QUALITY_SEARCH] [{r_idx}/{total_renditions}] {r_codec.upper()} {r_width}x{r_height} | "
                    f"Test #{eval_iter}: {bitrate // 1000:,} kbps -> worst VMAF {worst_score:.2f} (mean {mean_score:.2f}) ({total_frames} frames across {len(scores)} scenes)",
                    "INFO",
                    {"vmaf": round(worst_score, 2), "vmaf_mean": round(mean_score, 2), "vmaf_min": round(worst_score, 2), "bitrate_kbps": bitrate // 1000, "rendition": f"{r_codec.upper()} {r_width}x{r_height}", "step": f"Rendition {r_idx}/{total_renditions} (iter {eval_iter})"},
                )

                # Smoothly glide intermediate progress bar across test iterations
                iter_fraction = min(0.95, eval_iter / 6.0)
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
                return last_vmaf.score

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
                target_vmaf=92.0,
                minimum_bitrate_bps=min(min_floor, maximum_bitrate),
                maximum_bitrate_bps=maximum_bitrate,
                iterations=action_iters,
                early_stop_vmaf=action_stop,
            )
            record(
                f"[QUALITY_SEARCH] [{r_idx}/{total_renditions}] Starting worst-case VMAF search for {r_codec.upper()} {r_width}x{r_height} "
                f"(floor: {policy.minimum_bitrate_bps // 1000:,} kbps, cap: {maximum_bitrate // 1000:,} kbps, target worst: {getattr(policy, 'target_vmaf', 92.0):.1f}, "
                f"slices: {len(ref_snippets)}, iters: {action_iters})...",
                "INFO",
                {"rendition": f"{r_codec.upper()} {r_width}x{r_height}", "step": f"Rendition {r_idx}/{total_renditions}"},
            )
            result = search_bitrate(scene_inputs, metric, policy)
            if last_vmaf is None:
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
                # records[] were already emitted live via record() above —
                # return empty so the completion driver below doesn't replay
                # the whole rung block a second time (cache-hit/saturated
                # paths keep theirs: those never logged live, replay is
                # their only emission).
                "records": [],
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
        _cap_by_id = {s["id"]: s["bitrate_bps"] for s in snapshots}
        def maximum_bitrate_for(row_id: str) -> int:
            try:
                return int(_cap_by_id.get(row_id, 0) or 0)
            except Exception:
                return 0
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
                if outcome.get("saturated"):
                    _saturated_codecs.add(outcome["codec"])
                if not outcome.get("cached"):
                    _search_cache[_cache_key(outcome["codec"], outcome["width"], outcome["height"], maximum_bitrate_for(outcome["row_id"]), getattr(QualitySearchPolicy(), "target_vmaf", 92.0))] = {
                        "bitrate_bps": outcome["bitrate_bps"], "vmaf": outcome["vmaf"],
                        "frames": outcome["frames"], "saturated": bool(outcome.get("saturated", False)),
                    }
                    try:
                        _cache_path.write_text(_json.dumps(_search_cache), encoding="utf-8")
                    except Exception:
                        pass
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
                    f"{'SHIPPED cap below target' if outcome.get('saturated') else 'CONVERGED worst-case'}: {outcome['bitrate_bps'] // 1000:,} kbps with worst VMAF {outcome['vmaf']:.2f}"
                    + (" (target 92.0 not reached — closest achievable, shipped as-is)" if outcome.get("saturated") else ""),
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

        max_1080p_bps = max((r.bitrate_bps for r in rows if r.width < 3840), default=0)
        for row in rows:
            if row.width >= 3840 and row.bitrate_bps < max_1080p_bps:
                _safe_log(
                    context,
                    f"[QUALITY_SEARCH] Enforcing cross-codec ladder invariant: 4K {row.codec.upper()} {row.width}x{row.height} "
                    f"({row.bitrate_bps // 1000:,} kbps) was below 1080p ({max_1080p_bps // 1000:,} kbps). "
                    f"Clamping 4K to {max_1080p_bps // 1000:,} kbps.",
                    "WARNING",
                )
                row.bitrate_bps = max_1080p_bps

        outputs = [o for o in outputs if not o.startswith(_SCENE_RATE_PREFIX)]
        for row in rows:
            allocs = allocate_scene_bitrates(scene_inputs, row.bitrate_bps)
            outputs.append(f"{_SCENE_RATE_PREFIX}{row.id}:{serialize_scene_rates(allocs)}")

        context.session.commit()
        try:
            _safe_update_progress(context, 100.0, {"step": "All renditions complete"})
            if _saturated_codecs:
                _safe_log(context, f"[QUALITY_SEARCH] All {total_renditions} renditions measured; "
                            f"codec(s) {sorted(_saturated_codecs)} shipped cap(s) below target 92.0 (closest achievable, flagged for review)", "WARNING")
            else:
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
