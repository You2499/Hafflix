from __future__ import annotations

import json
import math
import os
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class VmafResult:
    score: float
    frames: int


class VmafUnavailable(RuntimeError):
    pass


def run_vmaf(
    reference: Path,
    distorted: Path,
    ffmpeg_binary: str = "ffmpeg",
    duration_seconds: float | None = None,
    width: int | None = None,
    height: int | None = None,
    n_threads: int | None = None,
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
        threads = n_threads if n_threads and n_threads > 0 else max(4, os.cpu_count() or 4)
        if width is None:
            filtergraph = (
                f"[0:v]format=yuv420p[dist];"
                f"[1:v]format=yuv420p[ref];"
                f"[dist][ref]libvmaf=log_fmt=json:log_path={log_path}:n_threads={threads}"
            )
        else:
            filtergraph = (
                f"[1:v]scale={width}:{height}:flags=lanczos,format=yuv420p[reference];"
                f"[0:v]format=yuv420p[dist];"
                f"[dist][reference]libvmaf=log_fmt=json:log_path={log_path}:n_threads={threads}"
            )
        command = [
            ffmpeg_binary,
            "-hide_banner",
            "-nostdin",
        ]
        if duration_seconds is not None:
            command.extend(["-t", f"{duration_seconds:.3f}"])
        command.extend(["-i", str(distorted)])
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
            )
        except OSError as exc:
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
        except (OSError, KeyError, TypeError, ValueError, json.JSONDecodeError) as exc:
            raise VmafUnavailable("unable to parse VMAF JSON output") from exc
    return VmafResult(pooled, frames)
