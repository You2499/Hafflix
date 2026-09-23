from __future__ import annotations

import os
import queue
import re
import signal
import subprocess
import threading
import time
from collections import deque
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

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
    ) -> EncodedRendition:
        # Tone-mapped SDR fallbacks always encode in software: VideoToolbox
        # propagates source HDR color tags past the CLI flags, stamping PQ
        # VUI on SDR pixels (dark playback on VUI-respecting players).
        # libx264 honors the explicit flags. Verified root cause, not taste.
        # AV1 likewise always encodes in software (SVT-AV1): no hardware
        # AV1 encode path is relied upon.
        if spec.tonemap_sdr or spec.codec == "av1":
            use_videotoolbox = False
        output_dir.mkdir(parents=True, exist_ok=True)
        target = output_dir / f"{spec.codec}-{spec.width}x{spec.height}.mp4"
        partial = target.with_name(f".{target.name}.partial")
        command = build_video_command(
            source,
            partial,
            spec,
            use_videotoolbox=use_videotoolbox,
            fps=fps,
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
    ) -> EncodedRendition:
        # Tone-mapped SDR fallbacks always encode in software (see encode_video).
        if spec.tonemap_sdr or spec.codec == "av1":
            use_videotoolbox = False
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

        command = build_video_command(
            source,
            partial,
            spec,
            use_videotoolbox=use_videotoolbox,
            forced_key_frames=forced_cuts,
            fps=fps,
        )
        command[0] = self.ffmpeg_binary
        try:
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
        finally:
            partial.unlink(missing_ok=True)

    def encode_video_sample(
        self,
        source: Path,
        spec: VideoRenditionSpec,
        output_path: Path,
        duration_seconds: float,
        use_videotoolbox: bool = False,
        cancel: Callable[[], bool] | None = None,
        heartbeat: Callable[[], None] | None = None,
        on_line: Callable[[str], None] | None = None,
    ) -> Path:
        if duration_seconds <= 0:
            raise ValueError("sample duration must be positive")
        output_path.parent.mkdir(parents=True, exist_ok=True)
        partial = output_path.with_name(f".{output_path.name}.partial")
        command = build_video_command(
            source,
            partial,
            spec,
            use_videotoolbox=use_videotoolbox,
            # VMAF search samples run at veryfast on software encoders
            # (3-5x faster; finals still encode at default medium, which
            # meets or exceeds sampled quality at the converged bitrate).
            # VideoToolbox ignores preset entirely.
            preset=None if use_videotoolbox else "veryfast",
        )
        command[0] = self.ffmpeg_binary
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
