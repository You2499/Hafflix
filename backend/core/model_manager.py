"""
SOTA Model Verification, Isolation, & Resumable Download Subsystem for Apple Silicon M2.
Ensures all weights are:
1. Located strictly within <project_root>/backend/.models/ (zero home dir leakage).
2. Checked for presence, completeness, and size.
3. Downloaded on-demand via an asynchronous, resumable (RFC 7233) download engine.
4. Broadcasted in real time via Server-Sent Events (SSE) with throttled telemetry.
"""

import asyncio
import hashlib
import json
import logging
import os
import subprocess
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional
import httpx

from backend.config.env_init import MODELS_DIR, TORCH_HOME, HF_HOME

logger = logging.getLogger("ModelManager")

# SOTA Model Registry
MODEL_REGISTRY: Dict[str, Dict[str, Any]] = {
    "yunet": {
        "name": "OpenCV YuNet Face Detector (ONNX)",
        "category": "vision",
        "description": "Ultra-lightweight face and landmark detector for thumbnail blink/expression rejection.",
        "files": [
            {
                "filename": "face_detection_yunet_2023mar.onnx",
                "target_path": MODELS_DIR / "vision" / "face_detection_yunet_2023mar.onnx",
                "url": "https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx",
                "min_size_bytes": 220_000,
                "expected_size_bytes": 232_589,
                "sha256": "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4",
            }
        ],
    },
    "whisper_large_turbo": {
        "name": "MLX Whisper large-v3-turbo",
        "category": "speech",
        "description": "OpenAI Whisper large-v3-turbo running on Apple Silicon Metal GPU (12x-18x real-time).",
        "files": [
            {
                "filename": "weights.safetensors",
                "target_path": HF_HOME / "hub" / "models--mlx-community--whisper-large-v3-turbo" / "weights.safetensors",
                "url": "https://huggingface.co/mlx-community/whisper-large-v3-turbo/resolve/main/weights.safetensors",
                "min_size_bytes": 1_500_000_000,
                "expected_size_bytes": 1_613_977_612,
            },
            {
                "filename": "config.json",
                "target_path": HF_HOME / "hub" / "models--mlx-community--whisper-large-v3-turbo" / "config.json",
                "url": "https://huggingface.co/mlx-community/whisper-large-v3-turbo/resolve/main/config.json",
                "min_size_bytes": 200,
                "expected_size_bytes": 268,
            },
        ],
    },
    "wav2vec2_align": {
        "name": "Torchaudio CTC Forced Alignment (Wav2Vec2)",
        "category": "alignment",
        "description": "Torchaudio CTC Trellis acoustic alignment checkpoint for formant-locked sub-50ms captions.",
        "files": [
            {
                "filename": "wav2vec2_fairseq_base_ls960.pth",
                "target_path": TORCH_HOME / "hub" / "checkpoints" / "wav2vec2_fairseq_base_ls960.pth",
                "url": "https://download.pytorch.org/torchaudio/models/wav2vec2_fairseq_base_ls960.pth",
                "min_size_bytes": 350_000_000,
                "expected_size_bytes": 377_565_405,
            }
        ],
    },
    "htdemucs": {
        "name": "Meta HTDemucs v4 Audio Stem Checkpoint",
        "category": "audio",
        "description": "Hybrid Transformer 4-stem deconstruction neural weights.",
        "files": [
            {
                "filename": "955717e8-8726e21a.th",
                "target_path": TORCH_HOME / "hub" / "checkpoints" / "955717e8-8726e21a.th",
                "url": "https://dl.fbaipublicfiles.com/demucs/hybrid_transformer/955717e8-8726e21a.th",
                "min_size_bytes": 80_000_000,
                "expected_size_bytes": 84_141_911,
            }
        ],
    },
    "bs_roformer": {
        "name": "BS-RoFormer ViperX 1297 (World #1 Vocals SDR > 12.98dB)",
        "category": "audio",
        "description": "Band-Split RoPE Transformer delivering the highest vocal separation fidelity in the world.",
        "files": [
            {
                "filename": "model_bs_roformer_ep_317_sdr_12.9755.ckpt",
                "target_path": MODELS_DIR / "audio" / "model_bs_roformer_ep_317_sdr_12.9755.ckpt",
                "url": "https://huggingface.co/Eddycrack864/Music-Source-Separation-Training/resolve/main/model_bs_roformer_ep_317_sdr_12.9755.ckpt",
                "min_size_bytes": 600_000_000,
                "expected_size_bytes": 639_331_213,
            },
            {
                "filename": "model_bs_roformer_ep_317_sdr_12.9755.yaml",
                "target_path": MODELS_DIR / "audio" / "model_bs_roformer_ep_317_sdr_12.9755.yaml",
                "url": "https://raw.githubusercontent.com/TRvlvr/application_data/main/mdx_model_data/mdx_c_configs/model_bs_roformer_ep_317_sdr_12.9755.yaml",
                "min_size_bytes": 2_000,
                "expected_size_bytes": 2_273,
            },
        ],
    },
}


class ModelDownloadManager:
    """Singleton Async Download Manager with resume support and progress broadcast."""

    _instance: Optional["ModelDownloadManager"] = None

    def __new__(cls):
        if cls._instance is None:
            cls._instance = super().__new__(cls)
            cls._instance._init_state()
        return cls._instance

    def _init_state(self):
        self.lock = asyncio.Lock()
        self.is_downloading = False
        self.current_model_key: Optional[str] = None
        self.current_file_name: Optional[str] = None
        self.cancel_requested = False
        self.progress_data: Dict[str, Any] = {
            "is_downloading": False,
            "current_model": None,
            "current_file": None,
            "percent": 0.0,
            "overall_percent": 0.0,
            "downloaded_bytes": 0,
            "total_bytes": 0,
            "speed_mbps": 0.0,
            "eta_seconds": 0,
            "completed_models": [],
            "failed_models": [],
        }

    def get_status(self) -> Dict[str, Any]:
        return dict(self.progress_data)

    def request_cancel(self):
        if self.is_downloading:
            self.cancel_requested = True

    def check_model_status(self) -> Dict[str, Dict[str, Any]]:
        results: Dict[str, Dict[str, Any]] = {}
        for key, info in MODEL_REGISTRY.items():
            all_valid = True
            total_size = 0
            primary_path = info["files"][0]["target_path"]

            for f in info["files"]:
                target: Path = f["target_path"]
                exists = target.exists() and target.is_file()
                size = target.stat().st_size if exists else 0
                total_size += size
                min_size = f.get("min_size_bytes", 1)
                if not exists or size < min_size:
                    all_valid = False

            results[key] = {
                "name": info["name"],
                "category": info.get("category", "general"),
                "target_path": str(primary_path),
                "file_count": len(info["files"]),
                "exists": all_valid,
                "size_bytes": total_size,
                "size_mb": round(total_size / (1024 * 1024), 2),
                "is_valid": all_valid,
                "status": "ready" if all_valid else ("missing" if total_size == 0 else "corrupt"),
                "description": info["description"],
            }
        return results

    async def _download_file_resumable(
        self,
        file_spec: Dict[str, Any],
        progress_cb: Optional[Callable[[int, int, float, float], None]] = None,
    ) -> bool:
        target: Path = file_spec["target_path"]
        target.parent.mkdir(parents=True, exist_ok=True)
        part_file = target.with_suffix(target.suffix + ".part")
        url = file_spec["url"]

        existing_bytes = part_file.stat().st_size if part_file.exists() else 0
        headers = {"User-Agent": "HafflixModelDownloader/2.0 (macOS M2)"}

        # Check total remote file size
        total_size = file_spec.get("expected_size_bytes", 0)
        try:
            async with httpx.AsyncClient(follow_redirects=True, timeout=15.0) as client:
                head_resp = await client.head(url, headers=headers)
                if head_resp.status_code == 200:
                    total_size = int(head_resp.headers.get("Content-Length", total_size))
        except Exception:
            pass

        if existing_bytes > 0 and total_size > 0 and existing_bytes < total_size:
            headers["Range"] = f"bytes={existing_bytes}-"
            mode = "ab"
        else:
            existing_bytes = 0
            mode = "wb"

        try:
            async with httpx.AsyncClient(follow_redirects=True, timeout=60.0) as client:
                async with client.stream("GET", url, headers=headers) as resp:
                    if resp.status_code not in (200, 206):
                        # Try curl fallback
                        return await self._curl_fallback(url, part_file, target, file_spec)

                    if resp.status_code == 200 and mode == "ab":
                        mode = "wb"
                        existing_bytes = 0

                    chunk_size = 256 * 1024
                    downloaded = existing_bytes
                    start_time = time.time()
                    last_emit = 0.0

                    with open(part_file, mode) as f:
                        async for chunk in resp.aiter_bytes(chunk_size=chunk_size):
                            if self.cancel_requested:
                                return False
                            if chunk:
                                f.write(chunk)
                                downloaded += len(chunk)

                                now = time.time()
                                if progress_cb and (now - last_emit > 0.25 or (total_size > 0 and downloaded >= total_size)):
                                    elapsed = max(0.001, now - start_time)
                                    speed = (downloaded - existing_bytes) / elapsed
                                    eta = (total_size - downloaded) / max(speed, 1.0) if total_size > downloaded else 0.0
                                    progress_cb(downloaded, total_size, speed, eta)
                                    last_emit = now

            actual_size = part_file.stat().st_size
            if actual_size < file_spec.get("min_size_bytes", 1):
                part_file.unlink(missing_ok=True)
                return False

            # Verify checksum if provided
            if "sha256" in file_spec:
                hasher = hashlib.sha256()
                with open(part_file, "rb") as f:
                    while chk := f.read(1024 * 1024):
                        hasher.update(chk)
                if hasher.hexdigest().lower() != file_spec["sha256"].lower():
                    part_file.unlink(missing_ok=True)
                    return False

            os.replace(part_file, target)
            return True
        except Exception:
            return await self._curl_fallback(url, part_file, target, file_spec)

    async def _curl_fallback(self, url: str, part_file: Path, target: Path, file_spec: Dict[str, Any]) -> bool:
        """macOS curl fallback leveraging Keychain root certificates."""
        try:
            curl_cmd = [
                "curl", "-L", "--fail", "--retry", "3",
                "-H", "User-Agent: Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
                "-o", str(part_file),
                url,
            ]
            proc = await asyncio.create_subprocess_exec(*curl_cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            ret = await proc.wait()
            if ret == 0 and part_file.exists() and part_file.stat().st_size >= file_spec.get("min_size_bytes", 1):
                os.replace(part_file, target)
                return True
        except Exception:
            pass
        return False

    async def download_model(
        self,
        model_key: str,
        event_emitter: Optional[Callable[[Dict[str, Any]], None]] = None,
    ) -> bool:
        """Download a single specified model by its registry key."""
        if model_key not in MODEL_REGISTRY:
            return False

        async with self.lock:
            self.is_downloading = True
            self.cancel_requested = False
            self.current_model_key = model_key
            info = MODEL_REGISTRY[model_key]
            model_success = True

            try:
                for f_idx, file_spec in enumerate(info["files"]):
                    if self.cancel_requested:
                        model_success = False
                        break

                    self.current_file_name = file_spec["filename"]

                    def _cb(dl, tot, spd, eta):
                        pct = round((dl / tot * 100.0), 1) if tot > 0 else 0.0
                        payload = {
                            "type": "model_progress",
                            "model_key": model_key,
                            "model_name": info["name"],
                            "current_file": file_spec["filename"],
                            "file_index": f_idx + 1,
                            "total_files": len(info["files"]),
                            "percent": pct,
                            "overall_percent": pct,
                            "downloaded_bytes": dl,
                            "total_bytes": tot,
                            "speed_mbps": round((spd * 8) / (1024 * 1024), 2),
                            "eta_seconds": int(eta),
                        }
                        self.progress_data.update(payload)
                        if event_emitter:
                            event_emitter(payload)

                    success = await self._download_file_resumable(file_spec, _cb)
                    if not success:
                        model_success = False
                        break

                return model_success
            finally:
                self.is_downloading = False
                self.progress_data["is_downloading"] = False
                self.current_model_key = None
                self.current_file_name = None
                if event_emitter:
                    event_emitter({
                        "type": "model_completed" if not self.cancel_requested else "model_cancelled",
                        "results": {model_key: model_success},
                    })

    async def download_all_missing(
        self,
        event_emitter: Optional[Callable[[Dict[str, Any]], None]] = None,
    ) -> Dict[str, bool]:
        if self.is_downloading:
            return {"status": "busy", "message": "Download already in progress"}

        async with self.lock:
            self.is_downloading = True
            self.cancel_requested = False
            status_map = self.check_model_status()
            missing_keys = [k for k, v in status_map.items() if not v["is_valid"]]

            results: Dict[str, bool] = {}
            total_models = len(missing_keys)

            self.progress_data.update({
                "is_downloading": True,
                "current_model": None,
                "overall_percent": 0.0,
                "completed_models": [],
                "failed_models": [],
            })

            if total_models == 0:
                self.is_downloading = False
                self.progress_data["is_downloading"] = False
                return results

            try:
                for idx, key in enumerate(missing_keys):
                    if self.cancel_requested:
                        break

                    self.current_model_key = key
                    info = MODEL_REGISTRY[key]
                    model_success = True

                    for f_idx, file_spec in enumerate(info["files"]):
                        if self.cancel_requested:
                            model_success = False
                            break

                        self.current_file_name = file_spec["filename"]

                        def _cb(dl, tot, spd, eta):
                            pct = round((dl / tot * 100.0), 1) if tot > 0 else 0.0
                            overall = round(((idx + (dl / tot if tot > 0 else 0)) / total_models) * 100.0, 1)
                            payload = {
                                "type": "model_progress",
                                "model_key": key,
                                "model_name": info["name"],
                                "current_file": file_spec["filename"],
                                "file_index": f_idx + 1,
                                "total_files": len(info["files"]),
                                "percent": pct,
                                "overall_percent": overall,
                                "downloaded_bytes": dl,
                                "total_bytes": tot,
                                "speed_mbps": round((spd * 8) / (1024 * 1024), 2),
                                "eta_seconds": int(eta),
                            }
                            self.progress_data.update(payload)
                            if event_emitter:
                                event_emitter(payload)

                        success = await self._download_file_resumable(file_spec, _cb)
                        if not success:
                            model_success = False
                            break

                    results[key] = model_success
                    if model_success:
                        self.progress_data["completed_models"].append(key)
                    else:
                        self.progress_data["failed_models"].append(key)

            finally:
                self.is_downloading = False
                self.progress_data["is_downloading"] = False
                self.current_model_key = None
                self.current_file_name = None
                if event_emitter:
                    event_emitter({
                        "type": "model_completed" if not self.cancel_requested else "model_cancelled",
                        "results": results,
                    })

            return results


class ModelManager:
    """Facade delegating to ModelDownloadManager."""

    def __init__(self, models_dir: Optional[Path] = None):
        self.models_dir = Path(models_dir) if models_dir else MODELS_DIR
        self.manager = ModelDownloadManager()

    def check_model_status(self) -> Dict[str, Dict[str, Any]]:
        return self.manager.check_model_status()
