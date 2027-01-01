from __future__ import annotations

import json
import math
import os
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

from app.media.videotoolbox import VT_INPUT, download_filter


@dataclass(frozen=True)
class VmafResult:
    score: float
    frames: int
    weakest_second: float | None = None
    uhd_score: float | None = None
    uhd_weakest: float | None = None

    @property
    def guarded_score(self) -> float:
        return min(self.score, self.uhd_score if self.uhd_score is not None else self.score,
                   *(s + 2 for s in (self.weakest_second, self.uhd_weakest) if s is not None))


class VmafUnavailable(RuntimeError):
    pass


def _weakest_second(frames: list[dict], fps: float, metric: str = "vmaf") -> float | None:
    window = max(1, round(fps))
    if len(frames) < window:
        return None
    scores = [float(frame["metrics"][metric]) for frame in frames]
    if not all(math.isfinite(score) for score in scores):
        raise ValueError("Invalid frame-level VMAF")
    total = sum(scores[:window])
    lowest = total
    for i in range(window, len(scores)):
        total += scores[i] - scores[i - window]
        lowest = min(lowest, total)
    return lowest / window


def metric_threads(width: int) -> int:
    limit = max(1, min(6, (os.cpu_count() or 4) - 2))
    if width < 3840 or sys.platform != "darwin":
        return limit
    # Two UHD models and two hardware decoders share memory. Respect
    # macOS pressure during each measurement, without slowing normal runs.
    try:
        marker = subprocess.run(
            ["/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level"],
            capture_output=True, text=True, check=True, timeout=1,
        )
        if int(marker.stdout) > 1:
            return 1
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    return limit


def run_vmaf(
    reference: Path,
    distorted: Path,
    ffmpeg_binary: str = "ffmpeg",
    duration_seconds: float | None = None,
    width: int | None = None,
    height: int | None = None,
    n_threads: int | None = None,
    reference_start: float = 0.0,
    distorted_start: float = 0.0,
    reference_filter: str | None = None,
    ten_bit: bool = False,
    fps: float = 24.0,
) -> VmafResult:
    if not reference.is_file() or not distorted.is_file():
        raise VmafUnavailable("VMAF input file is missing")
    if duration_seconds is not None and duration_seconds <= 0:
        raise ValueError("VMAF duration must be positive")
    if (width is None) != (height is None):
        raise ValueError("VMAF width and height must be provided together")
    if width is not None and (width <= 0 or height is None or height <= 0):
        raise ValueError("VMAF dimensions must be positive")
    with tempfile.TemporaryDirectory(prefix="cinema-vmaf-") as directory:
        log_path = Path(directory) / "vmaf.json"
        # Two concurrent decoders share the M2 with the metric worker.
        threads = n_threads or int(os.getenv("CINEMA_VMAF_THREADS", "0")) or metric_threads(width or 0)
        threads = min(max(1, threads), os.cpu_count() or 4)
        # Keep the existing score as a conservative guard. Evaluate both
        # models on the same decoded frames and share feature extraction.
        models = "version=vmaf_v0.6.1"
        uhd = (width or 0) >= 3840
        if uhd:
            models += r"\:name=vmaf|version=vmaf_4k_v0.6.1\:name=vmaf_4k"
        pixel_format = "yuv420p10le" if ten_bit else "yuv420p"
        ref_filter = reference_filter or download_filter(ten_bit)
        if not reference_filter and width is not None:
            ref_filter += f",scale={width}:{height}:flags=lanczos"
        # The same CFR frame may be timestamped 42ms in Matroska and
        # 41.708ms in MP4. Framesync would then compare it to the previous
        # frame. Use frame ordinal on both sides after identical CFR filters.
        if not math.isfinite(fps) or fps <= 0:
            raise ValueError("VMAF needs a positive frame rate")
        align = f"format={pixel_format},settb=AVTB,setpts=N/({fps:.10f}*TB)"
        filtergraph = (
            f"[1:V:0]{ref_filter},{align}[reference];"
            f"[0:V:0]{download_filter(ten_bit)},{align}[dist];"
            f"[dist][reference]libvmaf=model='{models}':log_fmt=json:log_path={log_path}:n_threads={threads}:shortest=1"
        )
        hardware_input = [*VT_INPUT, "-threads:v", "1"]
        command = [ffmpeg_binary, "-hide_banner", "-nostdin", "-filter_complex_threads", "2", *hardware_input]
        if distorted_start:
            command.extend(["-ss", f"{distorted_start:.6f}"])
        if duration_seconds is not None:
            command.extend(["-t", f"{duration_seconds:.3f}"])
        command.extend(["-i", str(distorted), *hardware_input])
        if reference_start:
            command.extend(["-ss", f"{reference_start:.6f}"])
        if duration_seconds is not None:
            command.extend(["-t", f"{duration_seconds:.3f}"])
        command.extend(
            [
                "-i",
                str(reference),
                "-an",
                "-lavfi",
                filtergraph,
                "-f",
                "null",
                "-",
            ]
        )
        try:
            completed = subprocess.run(
                command,
                capture_output=True,
                text=True,
                check=False,
                timeout=120,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise VmafUnavailable(f"unable to execute FFmpeg: {exc}") from exc
        if completed.returncode != 0:
            tail = "\n".join(completed.stderr.strip().splitlines()[-10:])
            raise VmafUnavailable(
                tail or "FFmpeg libvmaf execution failed"
            )
        try:
            payload = json.loads(log_path.read_text(encoding="utf-8"))
            pooled = float(payload["pooled_metrics"]["vmaf"]["mean"])
            frame_payload = payload.get("frames", [])
            if not isinstance(frame_payload, list):
                raise TypeError("VMAF frames must be a JSON array")
            if not math.isfinite(pooled) or not 0.0 <= pooled <= 100.0:
                raise ValueError("VMAF score is outside the valid range")
            frames = len(frame_payload)
            weakest = _weakest_second(frame_payload, fps)
            uhd_score = uhd_weakest = None
            if uhd:
                uhd_score = float(payload["pooled_metrics"]["vmaf_4k"]["mean"])
                if not 0 <= uhd_score <= 100:
                    raise ValueError("Invalid UHD score")
                uhd_weakest = _weakest_second(frame_payload, fps, "vmaf_4k")
        except (OSError, KeyError, TypeError, ValueError, json.JSONDecodeError) as exc:
            raise VmafUnavailable("unable to parse VMAF JSON output") from exc
    return VmafResult(pooled, frames, weakest, uhd_score, uhd_weakest)
