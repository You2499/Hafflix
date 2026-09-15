"""
Early-Bootstrap Environment Isolation Engine.

MUST be imported before any third-party framework (PyTorch, Transformers,
HuggingFace Hub, Numba, Matplotlib, OpenCV) is imported.
Pins all models, checkpoints, tokenizers, compiler artifacts, and scratch caches
strictly inside <project_root>/backend/.models and <project_root>/backend/.cache.
Guarantees ZERO leakage into ~/.cache, ~/.torch, /tmp, or user home directories.
"""

import os
import sys
import tempfile
from pathlib import Path

# Compute absolute canonical paths relative to this file
CONFIG_DIR = Path(__file__).resolve().parent
BACKEND_DIR = CONFIG_DIR.parent
PROJECT_ROOT = BACKEND_DIR.parent

MODELS_DIR = BACKEND_DIR / ".models"
CACHE_DIR = BACKEND_DIR / ".cache"
TMP_DIR = CACHE_DIR / "tmp"
DATA_DIR = PROJECT_ROOT / "data"
MEDIA_DIR = DATA_DIR / "media"
INPUT_DIR = DATA_DIR / "input"

# Sub-directories for model weights and checkpoints
TORCH_HOME = MODELS_DIR / "torch"
HF_HOME = MODELS_DIR / "huggingface"
HF_HUB_CACHE = HF_HOME / "hub"
TRANSFORMERS_CACHE = HF_HOME / "hub"

# Sub-directories for runtime compilers and intermediate scratch data
TORCHINDUCTOR_CACHE = CACHE_DIR / "torchinductor"
TRITON_CACHE = CACHE_DIR / "triton"
NUMBA_CACHE = CACHE_DIR / "numba"
XDG_CACHE = CACHE_DIR / "xdg"
MATPLOTLIB_CACHE = CACHE_DIR / "matplotlib"

ISOLATION_ENV_VARS = {
    # PyTorch & Torch Hub
    "TORCH_HOME": str(TORCH_HOME),
    # Hugging Face ecosystem
    "HF_HOME": str(HF_HOME),
    "HUGGINGFACE_HUB_CACHE": str(HF_HUB_CACHE),
    "TRANSFORMERS_CACHE": str(TRANSFORMERS_CACHE),
    # JIT & Compilers
    "TORCHINDUCTOR_CACHE_DIR": str(TORCHINDUCTOR_CACHE),
    "TRITON_CACHE_DIR": str(TRITON_CACHE),
    "NUMBA_CACHE_DIR": str(NUMBA_CACHE),
    # General Linux / POSIX XDG Cache
    "XDG_CACHE_HOME": str(XDG_CACHE),
    # Matplotlib
    "MPLCONFIGDIR": str(MATPLOTLIB_CACHE),
    # System Temporary Directories
    "TMPDIR": str(TMP_DIR),
    "TEMP": str(TMP_DIR),
    "TMP": str(TMP_DIR),
}

# Apply environment variable overrides
for var_name, dir_path in ISOLATION_ENV_VARS.items():
    os.environ[var_name] = dir_path
    os.makedirs(dir_path, exist_ok=True)

# Rebind Python's tempfile module default temp directory
tempfile.tempdir = str(TMP_DIR)

# Ensure backend root is on Python sys.path so modules can import backend directly
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


def get_isolation_config() -> dict:
    """Return dictionary of isolation paths and current status."""
    return {
        "project_root": str(PROJECT_ROOT),
        "backend_dir": str(BACKEND_DIR),
        "models_dir": str(MODELS_DIR),
        "cache_dir": str(CACHE_DIR),
        "tmp_dir": str(TMP_DIR),
        "env_vars": {k: os.environ.get(k) for k in ISOLATION_ENV_VARS.keys()},
    }


def verify_isolation() -> bool:
    """Verify that all target isolation directories exist and environment variables match."""
    for var_name, expected_path in ISOLATION_ENV_VARS.items():
        actual = os.environ.get(var_name)
        if actual != expected_path:
            return False
        if not os.path.isdir(actual):
            return False
    return True
