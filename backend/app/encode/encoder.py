from __future__ import annotations

import os
import queue
import re
import shutil
import signal
import subprocess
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
)
from app.encode.planner import VideoRenditionSpec
from app.encode.scene_rate import SceneRateAllocation


@dataclass(frozen=True)
class EncodedRendition:
    path: Path
    width: int
    height: int
    codec: str
    bitrate_bps: int


class Encoder:
    def __init__(self, ffmpeg_binary: str = "ffmpeg"):
        self.ffmpeg_binary = ffmpeg_binary

    @staticmethod
    def _resolve_use_videotoolbox(spec: VideoRenditionSpec, use_videotoolbox: bool) -> bool:
        # AV1 has no Apple Silicon hardware encoder — always software.
        # Everything else (including tone-mapped SDR) may use VideoToolbox:
        # tonemap+setparams stamps correct frame tags first (probed: VT
        # output measures bt709 VUI), so the old software-only rule was
        # pure caution cost. DV specs ignore this flag entirely —
        # ffmpeg.py forces libx265 whenever dolby_vision_profile is set.
        if spec.codec == "av1":
            return False
        return use_videotoolbox

    def encode_video(
        self,
        source: Path,
        spec: VideoRenditionSpec,
        output_dir: Path,
        use_videotoolbox: bool = False,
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
        use_videotoolbox: bool = False,
        cancel: Callable[[], bool] | None = None,
        heartbeat: Callable[[], None] | None = None,
        on_line: Callable[[str], None] | None = None,
        on_progress: Callable[[dict[str, Any]], None] | None = None,
        fps: float | None = None,
        is_vfr: bool = False,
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
        forced_cuts = [
            alloc.start_seconds
            for alloc in allocations
            if alloc.start_seconds > 0.05
        ]
        # 1616-cut features are ~18 KB of timestamps, far below ARG_MAX —
        # keep every cut so GOPs align to real scenes instead of silently
        # dropping most of them.

        # Per-scene budgets: calm scenes encode under a lower ceiling while
        # complex scenes may peak higher, at the same duration-weighted mean
        # as the file target. Dolby Vision skips segmentation (per-segment
        # RPU handling is fragile) and single-chunk inputs keep the
        # single-pass path below.
        chunks = self._chunk_allocations(allocations)
        chunks = self._cap_chunks(chunks)
        # Adaptive gate: calm titles (<150 scenes, <=8 chunks, <20min) take
        # the single-pass path (forced cuts + capped VBR keep ~95% of the
        # shaping at 4 spawns instead of hundreds). Busy titles take the
        # chunked path on ANY encoder — including VideoToolbox HW — strictly
        # sequential (slots=1, one chunk at a time, no parallel): each chunk
        # is a short HW session (~60-120s) with its own ceiling, stream-copy
        # concat after. Short HW sessions are more reliable than one 2.5hr
        # session on fanless Air (VT catatonic bug hits long runs), and the
        # 60s floor + 80 cap bound spawn tax (~16 min on 8700s x 4 rungs).
        # No software, no parallel, same hevc_videotoolbox encoder per chunk.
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
                use_videotoolbox=use_videotoolbox,
                cancel=cancel,
                heartbeat=heartbeat,
                on_line=on_line,
                on_progress=on_progress,
                fps=fps,
                is_vfr=is_vfr,
            )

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
        """Group scene allocations into (start, duration, bitrate) chunks.

        Chunk bitrate is the duration-weighted mean of its scenes, so the
        file-wide weighted mean still equals the converged target — bits
        move from calm scenes to complex ones instead of appearing.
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

        for alloc in items:
            dur = max(0.0, alloc.end_seconds - alloc.start_seconds)
            acc_dur += dur
            acc_bits += dur * alloc.bitrate_bps
            consumed += dur
            remaining = total - consumed
            if acc_dur >= Encoder._MIN_CHUNK_SECONDS and (
                remaining <= 0.0 or remaining >= 30.0
            ):
                chunks.append((start, acc_dur, _rate(acc_bits, acc_dur)))
                start = alloc.end_seconds
                acc_dur = 0.0
                acc_bits = 0.0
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

    def _encode_segmented(
        self,
        source: Path,
        spec: VideoRenditionSpec,
        output_dir: Path,
        target: Path,
        partial: Path,
        chunks: Sequence[tuple[float, float, int]],
        use_videotoolbox: bool = False,
        cancel: Callable[[], bool] | None = None,
        heartbeat: Callable[[], None] | None = None,
        on_line: Callable[[str], None] | None = None,
        on_progress: Callable[[dict[str, Any]], None] | None = None,
        fps: float | None = None,
        is_vfr: bool = False,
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
            for index, (_, duration, rate) in enumerate(chunks):
                if index < len(chunks) - 1:
                    q_dur = max(frame_dur, round(duration / frame_dur) * frame_dur)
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
        shutil.rmtree(seg_dir, ignore_errors=True)
        seg_dir.mkdir(parents=True, exist_ok=True)
        seg_paths: list[Path] = []
        try:
            for index, (start, duration, rate) in enumerate(chunks):
                if cancel is not None and cancel():
                    raise RuntimeError("video encode cancelled")
                chunk_spec = replace(spec, max_bitrate_bps=rate)
                seg_target = seg_dir / f"chunk-{index:05d}.mp4"
                seg_partial = seg_dir / f".chunk-{index:05d}.partial.mp4"
                command = build_video_segment_command(
                    source,
                    seg_partial,
                    chunk_spec,
                    start,
                    duration,
                    use_videotoolbox=use_videotoolbox,
                    fps=fps,
                    is_vfr=is_vfr,
                    segment_index=index,
                )
                command[0] = self.ffmpeg_binary
                self._run(
                    command,
                    seg_partial,
                    cancel,
                    heartbeat=heartbeat,
                    on_line=on_line,
                    on_progress=self._offset_progress(
                        on_progress, start, f"{index + 1}/{len(chunks)}"
                    ),
                )
                os.replace(seg_partial, seg_target)
                seg_paths.append(seg_target)
            concat_list = seg_dir / "concat.txt"
            concat_list.write_text(
                "".join(f"file '{path}'\n" for path in seg_paths),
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
            shutil.rmtree(seg_dir, ignore_errors=True)
            partial.unlink(missing_ok=True)

    def encode_video_sample(
        self,
        source: Path,
        spec: VideoRenditionSpec,
        output_path: Path,
        duration_seconds: float,
        start_seconds: float = 0.0,
        use_videotoolbox: bool = False,
        cancel: Callable[[], bool] | None = None,
        heartbeat: Callable[[], None] | None = None,
        on_line: Callable[[str], None] | None = None,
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
            preset=None
            if use_videotoolbox
            else ("10" if spec.codec == "av1" else "veryfast"),
        )
        command[0] = self.ffmpeg_binary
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
                start_new_session=(os.name == "posix"),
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

            while process.poll() is None or not line_queue.empty():
                now = time.monotonic()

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
        if os.name == "posix" and process.pid is not None:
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
