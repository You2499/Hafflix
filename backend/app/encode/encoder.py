from __future__ import annotations

import os
import queue
import re
import shutil
import signal
import subprocess
import tempfile
import threading
import time
from collections import deque
from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

from app.encode.dolby_vision import DolbyVisionRpuError
from app.encode.ffmpeg import (
    build_video_command,
    build_video_concat_command,
    build_video_segment_command,
    video_filter,
)
from app.encode.planner import VideoRenditionSpec
from app.encode.scene_rate import SceneRateAllocation, quiet_chunks
from app.media.videotoolbox import VT_INPUT, download_filter
from app.encode.vmaf import run_vmaf


@dataclass(frozen=True)
class EncodedRendition:
    path: Path
    width: int
    height: int
    codec: str
    bitrate_bps: int
    chunk_checks: tuple[dict, ...] = ()


class Encoder:
    def __init__(self, ffmpeg_binary: str = "ffmpeg"):
        self.ffmpeg_binary = ffmpeg_binary

    @staticmethod
    def _resolve_use_videotoolbox(spec: VideoRenditionSpec, use_videotoolbox: bool) -> bool:
        if not use_videotoolbox or spec.codec not in ("h264", "hevc"):
            raise ValueError("VideoToolbox is required for video encoding")
        if spec.dolby_vision_profile is not None:
            raise ValueError("VideoToolbox cannot preserve Dolby Vision metadata")
        return True

    def encode_video(
        self,
        source: Path,
        spec: VideoRenditionSpec,
        output_dir: Path,
        use_videotoolbox: bool = True,
        cancel: Callable[[], bool] | None = None,
        heartbeat: Callable[[], None] | None = None,
        on_line: Callable[[str], None] | None = None,
        on_progress: Callable[[dict[str, Any]], None] | None = None,
        fps: float | None = None,
        is_vfr: bool = False,
    ) -> EncodedRendition:
        use_videotoolbox = self._resolve_use_videotoolbox(spec, use_videotoolbox)
        output_dir.mkdir(parents=True, exist_ok=True)
        target = output_dir / f"{spec.codec}-{spec.width}x{spec.height}.mp4"
        partial = target.with_name(f".{target.name}.partial")
        command = build_video_command(
            source,
            partial,
            spec,
            use_videotoolbox=use_videotoolbox,
            fps=fps,
            is_vfr=is_vfr,
        )
        command[0] = self.ffmpeg_binary
        self._run(command, partial, cancel, heartbeat=heartbeat, on_line=on_line, on_progress=on_progress)
        os.replace(partial, target)
        os.chmod(target, 0o444)
        return EncodedRendition(
            target,
            spec.width,
            spec.height,
            spec.codec,
            spec.max_bitrate_bps,
        )

    def encode_video_scene_aware(
        self,
        source: Path,
        spec: VideoRenditionSpec,
        output_dir: Path,
        allocations: Sequence[SceneRateAllocation],
        use_videotoolbox: bool = True,
        cancel: Callable[[], bool] | None = None,
        heartbeat: Callable[[], None] | None = None,
        on_line: Callable[[str], None] | None = None,
        on_progress: Callable[[dict[str, Any]], None] | None = None,
        fps: float | None = None,
        is_vfr: bool = False,
        verify_centers: Sequence[float] = (),
    ) -> EncodedRendition:
        use_videotoolbox = self._resolve_use_videotoolbox(spec, use_videotoolbox)
        if not allocations:
            return self.encode_video(
                source,
                spec,
                output_dir,
                use_videotoolbox=use_videotoolbox,
                cancel=cancel,
                heartbeat=heartbeat,
                on_line=on_line,
                on_progress=on_progress,
                fps=fps,
                is_vfr=is_vfr,
            )

        output_dir.mkdir(parents=True, exist_ok=True)
        target = output_dir / f"{spec.codec}-{spec.width}x{spec.height}.mp4"
        partial = target.with_name(f".{target.name}.partial")
        # Use separate rate budgets for long features with many shots.
        chunks = self._chunk_allocations(allocations)
        chunks = self._cap_chunks(chunks)
        if (
            spec.dolby_vision_profile is None
            and len(chunks) > 1
            and not (
                len(allocations) < 150
                or len(chunks) <= 8
                or sum(max(0.0, a.end_seconds - a.start_seconds) for a in allocations) < 1200.0
            )
        ):
            return self._encode_segmented(
                source,
                spec,
                output_dir,
                target,
                partial,
                chunks,
                allocations=allocations,
                verify_centers=verify_centers,
                use_videotoolbox=use_videotoolbox,
                cancel=cancel,
                heartbeat=heartbeat,
                on_line=on_line,
                on_progress=on_progress,
                fps=fps,
                is_vfr=is_vfr,
            )

        # An explicit scene timestamp list replaces the periodic FFmpeg
        # expression. Keep the six-second HLS grid even during long takes.
        end = max(alloc.end_seconds for alloc in allocations)
        cuts = {float(t) for t in range(6, int(end) + 1, 6) if t < end}
        for alloc in allocations:
            timestamp = alloc.start_seconds
            if timestamp > 0.05 and abs(timestamp - round(timestamp / 6) * 6) > 0.05:
                cuts.add(timestamp)
        forced_cuts = sorted(cuts)
        command = build_video_command(
            source,
            partial,
            spec,
            use_videotoolbox=use_videotoolbox,
            forced_key_frames=forced_cuts,
            fps=fps,
            is_vfr=is_vfr,
        )
        command[0] = self.ffmpeg_binary
        try:
            self._run(
                command,
                partial,
                cancel,
                heartbeat=heartbeat,
                on_line=on_line,
                on_progress=on_progress,
            )
            os.replace(partial, target)
            os.chmod(target, 0o444)
            return EncodedRendition(
                target,
                spec.width,
                spec.height,
                spec.codec,
                spec.max_bitrate_bps,
            )
        finally:
            partial.unlink(missing_ok=True)

    # Minimum chunk length: bounds ffmpeg spawn/source-reopen overhead
    # (every segment re-opens the source) while keeping budgets
    # scene-shaped. 12s floors created 240-chunk features (960 spawns for
    # 4 rungs); 60s keeps overhead bounded. Trailing remainders under 30s
    # merge backwards. Hard cap 80 chunks regardless (merge smallest
    # neighbours past the cap).
    _MIN_CHUNK_SECONDS = 60.0
    _MAX_CHUNKS = 80

    @staticmethod
    def _chunk_allocations(
        allocations: Sequence[SceneRateAllocation],
    ) -> list[tuple[float, float, int]]:
        """Cut at sustained changes in complexity on a common grid for every codec.

        Group similar shots to amortize process startup. Bound short groups
        and keep a sustained hard scene out of the preceding quiet budget.
        """
        items = list(allocations)
        total = sum(max(0.0, a.end_seconds - a.start_seconds) for a in items)
        chunks: list[tuple[float, float, int]] = []
        start = items[0].start_seconds if items else 0.0
        acc_dur = 0.0
        acc_bits = 0.0
        consumed = 0.0

        def _rate(bits: float, dur: float) -> int:
            if dur <= 0:
                return 100_000
            stepped = round(bits / dur / 1000.0) * 1000
            return max(100_000, stepped)

        acc_complexity = 0.0
        for alloc in items:
            dur = max(0.0, alloc.end_seconds - alloc.start_seconds)
            change = abs(alloc.complexity - acc_complexity / acc_dur) if acc_dur else 0.
            # Only source complexity controls cuts. Codec-specific clamps
            # on a scene budget must never move an HLS switching boundary.
            separate = (
                acc_dur >= 180 or
                (acc_dur >= Encoder._MIN_CHUNK_SECONDS and (change >= .10 or dur >= 60)) or
                (acc_dur >= 24 and dur >= 12 and change >= .30)
            )
            if separate and total - consumed >= 30:
                chunks.append((start, acc_dur, _rate(acc_bits, acc_dur)))
                start = alloc.start_seconds
                acc_dur = acc_bits = acc_complexity = 0.
            acc_dur += dur
            acc_bits += dur * alloc.bitrate_bps
            acc_complexity += dur * alloc.complexity
            consumed += dur
        if acc_dur > 0:
            if chunks and acc_dur < 30.0:
                prev_start, prev_dur, prev_rate = chunks.pop()
                merged_dur = prev_dur + acc_dur
                merged_bits = prev_rate * prev_dur + acc_bits
                chunks.append((prev_start, merged_dur, _rate(merged_bits, merged_dur)))
            else:
                chunks.append((start, acc_dur, _rate(acc_bits, acc_dur)))
        return chunks

    @staticmethod
    def _cap_chunks(
        chunks: list[tuple[float, float, int]],
    ) -> list[tuple[float, float, int]]:
        """Merge smallest-neighbour pairs past _MAX_CHUNKS (duration-weighted)."""
        chunks = list(chunks)
        while len(chunks) > Encoder._MAX_CHUNKS:
            sizes = [c[1] for c in chunks]
            i = sizes.index(min(sizes))
            # Merge the smallest chunk into its smaller neighbour.
            if i == 0:
                j = 0
            elif i == len(chunks) - 1:
                j = len(chunks) - 2
            elif chunks[i - 1][1] <= chunks[i + 1][1]:
                j = i - 1
            else:
                j = i
            a_start, a_dur, a_rate = chunks[j]
            _b_start, b_dur, b_rate = chunks[j + 1]
            m_dur = a_dur + b_dur
            m_rate = max(100_000, round((a_rate * a_dur + b_rate * b_dur) / m_dur / 1000.0) * 1000) if m_dur > 0 else a_rate
            chunks[j : j + 2] = [(a_start, m_dur, m_rate)]
        return chunks

    @staticmethod
    def _offset_progress(
        on_progress: Callable[[dict[str, Any]], None] | None,
        offset_seconds: float,
        chunk_label: str | None = None,
    ) -> Callable[[dict[str, Any]], None] | None:
        """Shift per-segment ffmpeg `time=` reports onto file timeline so
        stage progress never resets between chunks. Optionally stamps the
        chunk label so the UI can show it inside the rung row."""
        if on_progress is None:
            return None

        def _report(metrics: dict[str, Any]) -> None:
            raw = metrics.get("time")
            if isinstance(raw, str):
                match = re.match(r"(\d+):(\d\d):([\d.]+)", raw)
                if match:
                    total = (
                        int(match.group(1)) * 3600
                        + int(match.group(2)) * 60
                        + float(match.group(3))
                        + offset_seconds
                    )
                    hours = int(total // 3600)
                    minutes = int((total % 3600) // 60)
                    seconds = total % 60
                    metrics = {
                        **metrics,
                        "time": f"{hours:02d}:{minutes:02d}:{seconds:06.3f}",
                    }
            if chunk_label is not None:
                metrics = {**metrics, "chunk": chunk_label}
            on_progress(metrics)

        return _report

    @staticmethod
    def _chunk_spec(
        spec: VideoRenditionSpec,
        allocations: Sequence[SceneRateAllocation],
        start: float,
        duration: float,
        rate: int,
    ) -> VideoRenditionSpec:
        """Apply UHD guardrails after merging and frame-aligning chunks."""
        if spec.uhd_limit_bps is None:
            return replace(spec, max_bitrate_bps=rate)
        title = spec.max_bitrate_bps
        limit = spec.uhd_limit_bps
        # Use the actual time span after quantization. A cut can shift
        # by part of a frame into an adjacent chunk.
        highest = max(
            (a.bitrate_bps for a in allocations
             if a.start_seconds < start + duration and a.end_seconds > start),
            default=title,
        )
        # A weighted average may dilute the very shot that set the VMAF
        # target. Reduce only all-quiet chunks and never a saturated title.
        floor = title if highest >= title or title >= limit else spec.min_bitrate_bps
        # Preserve the local budget of difficult sustained shots, even if
        # their neighbours are quiet. Sub-two-second flashes use peak room.
        sustained = max((a.bitrate_bps for a in allocations
                         if min(a.end_seconds, start + duration) - max(a.start_seconds, start) >= 2),
                        default=0)
        average = min(limit, max(floor, rate, int(sustained * 0.90)))
        peak = 2 * min(limit, max(title, highest, average))
        return replace(spec, max_bitrate_bps=average, peak_bitrate_bps=peak)

    def _encode_segmented(
        self,
        source: Path,
        spec: VideoRenditionSpec,
        output_dir: Path,
        target: Path,
        partial: Path,
        chunks: Sequence[tuple[float, float, int]],
        allocations: Sequence[SceneRateAllocation],
        use_videotoolbox: bool = True,
        cancel: Callable[[], bool] | None = None,
        heartbeat: Callable[[], None] | None = None,
        on_line: Callable[[str], None] | None = None,
        on_progress: Callable[[dict[str, Any]], None] | None = None,
        fps: float | None = None,
        is_vfr: bool = False,
        verify_centers: Sequence[float] = (),
    ) -> EncodedRendition:
        # One ffmpeg per chunk (identical codec/color/GOP params, only the
        # ceiling differs) + stream-copy concat. Every chunk starts with an
        # IDR by construction (encoder opens each GOP); concat demands
        # identical stream params, which per-chunk rate ceilings preserve.
        # Frame-quantize chunk durations: `-t` snaps to the frame/timebase
        # grid, rounding each chunk UP (measured: 13.333s -> 13.3467s at
        # 23.976fps). Over ~400 chunks that accumulates to +3-5s on a
        # feature, tripping the 2.5s A/V duration QC gate. Quantizing each
        # chunk to whole frames with the remainder carried into the last
        # chunk keeps the concat total within one frame of the source.
        if fps and fps > 0 and len(chunks) > 1:
            frame_dur = 1.0 / float(fps)
            total_span = sum(dur for _, dur, _ in chunks)
            quantized: list[tuple[float, float, int]] = []
            acc = chunks[0][0]
            ideal_end = acc
            for index, (_, duration, rate) in enumerate(chunks):
                ideal_end += duration
                if index < len(chunks) - 1:
                    q_dur = max(frame_dur, round((ideal_end - acc) / frame_dur) * frame_dur)
                    quantized.append((acc, q_dur, rate))
                    acc += q_dur
                else:
                    remainder = total_span - (acc - chunks[0][0])
                    if remainder < frame_dur and quantized:
                        prev_start, prev_dur, prev_rate = quantized.pop()
                        merged_dur = prev_dur + remainder
                        merged_bits = prev_rate * prev_dur + rate * remainder
                        merged_rate = max(100_000, round(merged_bits / merged_dur / 1000.0) * 1000) if merged_dur > 0 else rate
                        quantized.append((prev_start, merged_dur, merged_rate))
                    else:
                        quantized.append((acc, max(frame_dur, remainder), rate))
            chunks = quantized
        seg_dir = output_dir / f".segments-{spec.codec}-{spec.width}x{spec.height}"
        from app.qc.identity import digest, encode_identity, matches_receipt, read_receipt, record_receipt, stamp

        seg_dir.mkdir(parents=True, exist_ok=True)
        # Only unfinished trials are disposable on restart. Completed
        # chunks and their receipts remain eligible for checkpoint reuse.
        for stale in seg_dir.glob(".rate-test-*"):
            if stale.is_dir() and not stale.is_symlink():
                shutil.rmtree(stale)
        seg_paths: list[Path] = []
        checks: list[dict] = []
        # Revisit the highest-risk search windows in the actual long GOP
        # encode. Leave independent holdouts for the final package check.
        centers = verify_centers[:2] if spec.uhd_limit_bps and fps and not is_vfr else ()
        trials = {}
        if fps and not is_vfr and os.getenv("CINEMA_EXACT_RATE_TRIALS") == "1":
            trials = quiet_chunks(chunks, allocations, verify_centers)
        recipe = digest(str(source), stamp(source), encode_identity(), spec, fps, is_vfr, centers, trials)
        complete = False
        try:
            for index, (start, duration, rate) in enumerate(chunks):
                if cancel is not None and cancel():
                    raise RuntimeError("video encode cancelled")
                chunk_spec = self._chunk_spec(spec, allocations, start, duration, rate)
                seg_target = seg_dir / f"chunk-{index:05d}.mp4"
                seg_partial = seg_dir / f".chunk-{index:05d}.partial.mp4"

                plan = digest(recipe, start, duration, index, chunk_spec)
                if matches_receipt(seg_target, plan) and seg_target.stat().st_size:
                    checks.extend(read_receipt(seg_target)["checks"])
                    seg_paths.append(seg_target)
                    if heartbeat:
                        heartbeat()
                    report = self._offset_progress(on_progress, start + duration, f"{index + 1}/{len(chunks)}")
                    if report:
                        report({"time": "00:00:00.00", "resumed": True})
                    continue

                def encode_chunk(
                    destination: Path, budget: VideoRenditionSpec, *,
                    start: float = start, duration: float = duration, index: int = index,
                    trial: bool = False, limit: int | None = None,
                ) -> None:
                    command = build_video_segment_command(
                        source,
                        destination,
                        budget,
                        start,
                        duration,
                        use_videotoolbox=use_videotoolbox,
                        fps=fps,
                        is_vfr=is_vfr,
                        segment_index=index,
                    )
                    command[0] = self.ffmpeg_binary
                    if limit is not None:
                        command[command.index("-frames:v") + 1] = str(limit)
                    if fps and start > 0 and not is_vfr:
                        # Quantized frame timestamps in a millisecond container
                        # may round down. Seek just inside the previous interval.
                        command[command.index("-ss") + 1] = f"{max(0., start - 0.25 / fps):.6f}"
                    self._run(
                        command,
                        destination,
                        cancel,
                        heartbeat=heartbeat,
                        on_line=on_line,
                        on_progress=None if trial else self._offset_progress(
                            on_progress, start, f"{index + 1}/{len(chunks)}"
                        ),
                    )

                before = len(checks)
                encode_chunk(seg_partial, chunk_spec)
                center = next((t for t in centers if start <= t < start + duration), None)
                if on_progress and fps and ((center is not None and duration >= 2) or index in trials):
                    on_progress({"phase": "verify"})
                if center is not None and fps and duration >= 2:
                    checks.append(self._check_chunk(
                        source, seg_partial, chunk_spec, start, duration, center, fps, encode_chunk, cancel,
                    ))
                elif index in trials and fps:
                    self._try_smaller_chunk(
                        seg_partial, chunk_spec, trials[index], duration, fps, encode_chunk,
                        cancel, heartbeat, on_progress, index,
                    )
                os.replace(seg_partial, seg_target)
                record_receipt(seg_target, plan, tuple(checks[before:]))
                seg_paths.append(seg_target)
            if on_progress:
                on_progress({"phase": "concat"})
            concat_list = seg_dir / "concat.txt"
            concat_list.write_text(
                "".join(f"file '{path.name}'\n" for path in seg_paths),
                encoding="utf-8",
            )
            concat_command = build_video_concat_command(concat_list, partial)
            concat_command[0] = self.ffmpeg_binary
            self._run(
                concat_command,
                partial,
                cancel,
                heartbeat=heartbeat,
                on_line=on_line,
                on_progress=None,  # Stream copy does not encode another frame.
            )
            os.replace(partial, target)
            os.chmod(target, 0o444)
            complete = True
            return EncodedRendition(
                target,
                spec.width,
                spec.height,
                spec.codec,
                spec.max_bitrate_bps,
                tuple(checks),
            )
        finally:
            if complete:
                shutil.rmtree(seg_dir, ignore_errors=True)
            else:
                for unfinished in seg_dir.glob(".*.partial.mp4"):
                    unfinished.unlink(missing_ok=True)
            partial.unlink(missing_ok=True)

    def _try_smaller_chunk(
        self, original: Path, spec: VideoRenditionSpec, fraction: float, duration: float, fps: float,
        encode: Callable, cancel, heartbeat, on_progress, index: int,
    ) -> None:
        """Keep a lower-rate trial only on exact decoded equality, including timing."""
        if duration < 2 or fps <= 0 or not 0 < fraction < 1:
            return
        before = original.stat().st_size
        actual_rate = before * 8 / duration
        rate = max(spec.min_bitrate_bps, round(min(actual_rate, spec.max_bitrate_bps)
                                               * (1 - fraction) / 1000) * 1000)
        if (rate >= min(actual_rate, spec.max_bitrate_bps)
                or shutil.disk_usage(original).free < 2 * before + 64 * 1024**2):
            return
        candidate_spec = replace(spec, max_bitrate_bps=rate,
                                 peak_bitrate_bps=spec.peak_bitrate_bps or spec.max_bitrate_bps * 2)
        with tempfile.TemporaryDirectory(dir=original.parent, prefix=".rate-test-") as td:
            trial = Path(td) / "trial.mp4"

            def identical(limit: int | None) -> bool:
                results = []
                ten_bit = spec.is_10bit or spec.transfer in ("smpte2084", "arib-std-b67")
                for name, path in (("base", original), ("new", trial)):
                    output = Path(td) / (name + ".txt")
                    cmd = [self.ffmpeg_binary, "-nostdin", "-hide_banner", "-y", "-copyts", *VT_INPUT,
                           "-i", str(path), "-map", "0:V:0", "-an", "-vf", download_filter(ten_bit),
                           "-fps_mode", "passthrough", "-enc_time_base:v", "demux"]
                    if limit:
                        cmd += ["-frames:v", str(limit)]
                    cmd += ["-f", "framehash", "-hash", "sha256", str(output)]
                    self._run(cmd, output, cancel, heartbeat=heartbeat)
                    results.append(output.read_bytes())
                return (results[0] == results[1] and
                        sum(line.startswith(b"0,") for line in results[0].splitlines())
                        == (limit or round(duration * fps)))

            # Quickly reject incompatible decisions before paying for a
            # second full encode. Only the complete comparison can approve.
            encode(trial, candidate_spec, trial=True, limit=12)
            saved = 0
            if identical(12):
                encode(trial, candidate_spec, trial=True)
                size = trial.stat().st_size
                if 0 < size < before and identical(None):
                    os.replace(trial, original)
                    saved = before - size
            if on_progress:
                on_progress({"scene_trial": index + 1, "saved_bytes": saved,
                             "candidate_bps": rate, "original_bytes": before})

    def _check_chunk(
        self, source: Path, chunk: Path, spec: VideoRenditionSpec, start: float,
        duration: float, center: float, fps: float,
        encode: Callable[[Path, VideoRenditionSpec], None],
        cancel: Callable[[], bool] | None,
    ) -> dict:
        """Retry just this chunk at the UHD limit, once, only on a measured miss."""
        first = round(min(max(0., center - start - 1.), duration - 2) * fps)
        timestamp = start + first / fps

        def score(path: Path) -> float:
            if cancel and cancel():
                raise RuntimeError("video encode cancelled")
            result = run_vmaf(
                source, path, ffmpeg_binary=self.ffmpeg_binary, duration_seconds=2,
                reference_start=max(0., timestamp - .25 / fps),
                distorted_start=max(0., (first - .25) / fps),
                reference_filter=video_filter(spec, None), fps=fps, ten_bit=spec.is_10bit,
                width=spec.width, height=spec.height,
            )
            if result.frames < int(2 * fps) - 2:
                raise ValueError(f"Truncated chunk sample at {timestamp:.3f}s")
            return result.guarded_score

        original = score(chunk)
        rate = spec.max_bitrate_bps
        evidence = dict(timestamp=round(timestamp, 3), score=original, rate=rate)
        limit = spec.uhd_limit_bps
        if original < spec.quality_target and limit and rate < limit:
            if cancel and cancel():
                raise RuntimeError("video encode cancelled")
            retry = chunk.with_suffix(".retry.mp4")
            # When a quiet scene budget missed narrowly, try the log-rate
            # midpoint before committing the whole chunk to the ceiling.
            rates = [limit]
            if limit >= rate * 8 and spec.quality_target - original <= 5:
                rates.insert(0, round((rate * limit) ** 0.5 / 1000) * 1000)
            evidence["initial_score"] = original
            for retry_rate in rates:
                if cancel and cancel():
                    raise RuntimeError("video encode cancelled")
                try:
                    encode(retry, replace(spec, max_bitrate_bps=retry_rate, peak_bitrate_bps=2 * retry_rate))
                    improved = score(retry)
                    evidence.update(retry_score=improved, retry_rate=retry_rate)
                    if improved > evidence["score"]:
                        os.replace(retry, chunk)
                        evidence.update(score=improved, rate=retry_rate)
                    if improved >= spec.quality_target:
                        break
                finally:
                    retry.unlink(missing_ok=True)
        return evidence

    def encode_video_sample(
        self,
        source: Path,
        spec: VideoRenditionSpec,
        output_path: Path,
        duration_seconds: float,
        start_seconds: float = 0.0,
        use_videotoolbox: bool = True,
        cancel: Callable[[], bool] | None = None,
        heartbeat: Callable[[], None] | None = None,
        on_line: Callable[[str], None] | None = None,
        fps: float | None = None,
        is_vfr: bool = False,
    ) -> Path:
        if duration_seconds <= 0:
            raise ValueError("sample duration must be positive")
        use_videotoolbox = self._resolve_use_videotoolbox(spec, use_videotoolbox)
        output_path.parent.mkdir(parents=True, exist_ok=True)
        partial = output_path.with_name(f".{output_path.name}.partial")
        command = build_video_command(
            source,
            partial,
            spec,
            use_videotoolbox=use_videotoolbox,
            fps=fps,
            is_vfr=is_vfr,
        )
        command[0] = self.ffmpeg_binary
        # Samples reuse the already identified source. Avoid the long full
        # feature probing budget for each short candidate.
        for flag in ("-probesize", "-analyzeduration"):
            if flag in command:
                i = command.index(flag)
                del command[i:i + 2]
        if start_seconds > 0:
            input_index = command.index("-i")
            command[input_index:input_index] = ["-ss", f"{start_seconds:.3f}"]
        output_index = command.index(str(partial))
        command[output_index:output_index] = ["-t", f"{duration_seconds:.3f}"]
        try:
            self._run(command, partial, cancel, heartbeat=heartbeat, on_line=on_line)
            os.replace(partial, output_path)
            return output_path
        finally:
            partial.unlink(missing_ok=True)

    def _run(
        self,
        command: list[str],
        partial: Path,
        cancel: Callable[[], bool] | None,
        heartbeat: Callable[[], None] | None = None,
        heartbeat_interval_seconds: float = 15.0,
        on_line: Callable[[str], None] | None = None,
        on_progress: Callable[[dict[str, Any]], None] | None = None,
    ) -> None:
        process: subprocess.Popen[str] | None = None
        line_queue: queue.Queue[str | None] = queue.Queue()
        recent_lines: deque[str] = deque(maxlen=200)

        try:
            process = subprocess.Popen(
                command,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                text=True,
                bufsize=1,
                start_new_session=(os.name == "posix" and not os.getenv("HAFFLIX_MANAGED")),
            )

            def _read_stderr(pipe: Any) -> None:
                try:
                    if pipe is not None and hasattr(pipe, "readline"):
                        for line in iter(pipe.readline, ""):
                            line_queue.put(line)
                except Exception:
                    pass
                finally:
                    if pipe and hasattr(pipe, "close"):
                        pipe.close()

            reader_thread: threading.Thread | None = None
            if process.stderr is not None and hasattr(process.stderr, "readline"):
                reader_thread = threading.Thread(target=_read_stderr, args=(process.stderr,), daemon=True)
                reader_thread.start()

            last_heartbeat = time.monotonic()
            last_cancel_check = 0.0
            last_output = last_heartbeat

            while process.poll() is None or not line_queue.empty():
                now = time.monotonic()

                if "-hwaccel" in command and now - last_output > 120:
                    raise RuntimeError("VideoToolbox stopped reporting progress for 120 seconds")

                # Cancel check
                if cancel is not None and (now - last_cancel_check >= 0.1):
                    last_cancel_check = now
                    if cancel():
                        self._terminate(process)
                        raise RuntimeError("video encode cancelled")

                # Heartbeat check
                if heartbeat is not None and (now - last_heartbeat >= heartbeat_interval_seconds):
                    heartbeat()
                    last_heartbeat = now

                # Drain lines from queue
                drained = False
                while True:
                    try:
                        line = line_queue.get_nowait()
                        drained = True
                        last_output = time.monotonic()
                        if line:
                            clean = line.rstrip("\r\n")
                            recent_lines.append(clean)
                            if on_line:
                                on_line(clean)
                            if on_progress:
                                self._parse_and_report_progress(clean, on_progress)
                    except queue.Empty:
                        break

                if not drained and process.poll() is None:
                    time.sleep(0.05)

            if reader_thread:
                reader_thread.join(timeout=1.0)

            # Drain any trailing lines
            while not line_queue.empty():
                try:
                    line = line_queue.get_nowait()
                    if line:
                        clean = line.rstrip("\r\n")
                        recent_lines.append(clean)
                        if on_line:
                            on_line(clean)
                except queue.Empty:
                    break

            return_code = process.returncode
            if return_code is None:
                return_code = process.poll()

            if return_code != 0:
                err_summary = "\n".join(list(recent_lines)[-30:])
                if "AV_FRAME_DATA_DOVI_METADATA" in err_summary:
                    # Last-resort tripwire: plan-time RPU verification
                    # (build_verified_plan) must have downgraded this encode
                    # before ffmpeg spawned. If this fires, the verification
                    # was bypassed — fail loud with remediation instead of
                    # the raw x265 frame-0 crash.
                    raise DolbyVisionRpuError(
                        "x265 refused Dolby Vision frames: the decoded source "
                        "carries no per-frame RPU side data "
                        "(AV_FRAME_DATA_DOVI_METADATA). Route this encode "
                        "through build_verified_plan so the rung falls back "
                        "to HDR10/SDR instead of demanding RPU. "
                        f"ffmpeg said: {err_summary[:500]}"
                    )
                raise RuntimeError(err_summary or f"video encode failed with code {return_code}")

            if not partial.is_file() or partial.stat().st_size == 0:
                raise RuntimeError("video encoder produced no output")

        finally:
            if process is not None and process.poll() is None:
                self._terminate(process)

    @staticmethod
    def _parse_and_report_progress(line: str, callback: Callable[[dict[str, Any]], None]) -> None:
        metrics: dict[str, Any] = {}
        # FFmpeg status: frame= 124 fps= 48.2 q=28.0 size= 1024kB time=00:01:23.45 bitrate= 1200.5kbits/s speed= 2.01x
        frame_m = re.search(r"frame=\s*(\d+)", line)
        if frame_m:
            metrics["frame"] = int(frame_m.group(1))

        fps_m = re.search(r"fps=\s*([\d\.]+)", line)
        if fps_m:
            metrics["fps"] = float(fps_m.group(1))

        spd_m = re.search(r"speed=\s*([\d\.]+)x", line)
        if spd_m:
            metrics["speed"] = f"{spd_m.group(1)}x"
            metrics["speed_float"] = float(spd_m.group(1))

        time_m = re.search(r"time=\s*([\d:\.]+)", line)
        if time_m:
            metrics["time"] = time_m.group(1)

        bitrate_m = re.search(r"bitrate=\s*([\d\.]+)kbits/s", line)
        if bitrate_m:
            metrics["bitrate_kbps"] = float(bitrate_m.group(1))

        if metrics:
            callback(metrics)

    @staticmethod
    def _terminate(process: subprocess.Popen[str]) -> None:
        if process.poll() is not None:
            return
        if os.name == "posix" and not os.getenv("HAFFLIX_MANAGED") and process.pid is not None:
            try:
                os.killpg(process.pid, signal.SIGTERM)
            except OSError:
                pass
            try:
                process.wait(timeout=3)
                return
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except OSError:
                    pass
        else:
            try:
                process.terminate()
            except OSError:
                pass
        try:
            process.wait(timeout=2)
        except Exception:
            pass
