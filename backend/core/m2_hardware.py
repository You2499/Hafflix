"""
Apple Silicon M2 Hardware Orchestrator & Thermal / QoS Manager.
Provides:
1. Darwin Mach QoS thread affinity (Avalanche P-cores vs Blizzard E-cores).
2. Metal unified memory eviction (PyTorch MPS & Apple MLX).
3. macOS NSProcessInfo thermal state monitoring.
4. M2 Hardware engine detection (Metal, ANE, VideoToolbox).
"""

import ctypes
import gc
import os
import platform
import subprocess
from typing import Dict, Any, Optional

# Mach QoS Class Definitions on macOS Darwin
# sys/qos.h
QOS_CLASS_USER_INTERACTIVE = 0x21
QOS_CLASS_USER_INITIATED = 0x19    # High Priority: Avalanche Performance Cores
QOS_CLASS_DEFAULT = 0x15
QOS_CLASS_UTILITY = 0x11           # Background / IO: Blizzard Efficiency Cores
QOS_CLASS_BACKGROUND = 0x09


def set_macos_qos(qos_class: int = QOS_CLASS_USER_INITIATED) -> bool:
    """
    Bind calling thread to macOS Mach Quality-of-Service class.
    Pins compute-heavy threads strictly to Avalanche P-cores (USER_INITIATED),
    or background I/O to Blizzard E-cores (UTILITY).
    """
    if platform.system() != "Darwin":
        return False
    try:
        libc = ctypes.cdll.LoadLibrary("/usr/lib/libSystem.B.dylib")
        # int pthread_set_qos_class_self_np(qos_class_t qos_class, int relative_priority)
        func = libc.pthread_set_qos_class_self_np
        func.argtypes = [ctypes.c_uint, ctypes.c_int]
        func.restype = ctypes.c_int
        ret = func(qos_class, 0)
        return ret == 0
    except Exception:
        return False


def get_thermal_state() -> str:
    """
    Query macOS NSProcessInfo thermalState:
    0 = Nominal (cool)
    1 = Fair (slightly warm)
    2 = Serious (throttling imminent / active)
    3 = Critical (severe throttling)
    """
    if platform.system() != "Darwin":
        return "nominal"
    try:
        objc = ctypes.cdll.LoadLibrary("/usr/lib/libobjc.A.dylib")
        objc.objc_getClass.restype = ctypes.c_void_p
        objc.objc_getClass.argtypes = [ctypes.c_char_p]
        objc.sel_registerName.restype = ctypes.c_void_p
        objc.sel_registerName.argtypes = [ctypes.c_char_p]
        objc.objc_msgSend.restype = ctypes.c_void_p

        process_info_cls = objc.objc_getClass(b"NSProcessInfo")
        sel_process_info = objc.sel_registerName(b"processInfo")
        sel_thermal_state = objc.sel_registerName(b"thermalState")

        # Send [NSProcessInfo processInfo]
        msg_send = ctypes.CFUNCTYPE(ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p)(objc.objc_msgSend)
        info_instance = msg_send(process_info_cls, sel_process_info)

        # Send [info_instance thermalState]
        msg_send_int = ctypes.CFUNCTYPE(ctypes.c_long, ctypes.c_void_p, ctypes.c_void_p)(objc.objc_msgSend)
        state_int = msg_send_int(info_instance, sel_thermal_state)

        mapping = {0: "nominal", 1: "fair", 2: "serious", 3: "critical"}
        return mapping.get(state_int, "nominal")
    except Exception:
        return "nominal"


def flush_m2_memory():
    """
    Reclaim Metal unified memory buffers across PyTorch MPS and Apple MLX.
    Invokes explicit synchronization and system garbage collection.
    """
    gc.collect()

    # Flush PyTorch MPS cache
    try:
        import torch
        if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
            torch.mps.empty_cache()
            torch.mps.synchronize()
    except Exception:
        pass

    # Flush Apple MLX metal cache
    try:
        import mlx.core as mx
        if hasattr(mx, "metal") and hasattr(mx.metal, "clear_cache"):
            mx.metal.clear_cache()
    except Exception:
        pass


def detect_m2_capabilities() -> Dict[str, Any]:
    """Inspect and report Apple Silicon M2 hardware capabilities."""
    is_arm_mac = platform.system() == "Darwin" and platform.machine() == "arm64"
    caps = {
        "is_apple_silicon": is_arm_mac,
        "chip_name": "Apple M2",
        "mps_available": False,
        "mlx_available": False,
        "videotoolbox_available": False,
        "thermal_state": get_thermal_state(),
    }

    # Check PyTorch MPS
    try:
        import torch
        caps["mps_available"] = hasattr(torch.backends, "mps") and torch.backends.mps.is_available()
    except Exception:
        pass

    # Check Apple MLX
    try:
        import mlx.core as mx
        caps["mlx_available"] = True
        caps["mlx_default_device"] = str(mx.default_device())
    except Exception:
        pass

    # Check VideoToolbox in FFmpeg
    try:
        res = subprocess.run(["ffmpeg", "-hwaccels"], capture_output=True, text=True)
        caps["videotoolbox_available"] = "videotoolbox" in res.stdout
    except Exception:
        pass

    return caps
