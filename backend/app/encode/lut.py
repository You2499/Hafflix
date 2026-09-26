"""ITU-R BT.2408 compliant 3D LUT generator for HDR10 and HLG to BT.709 SDR tone-mapping."""

from __future__ import annotations

from pathlib import Path
import numpy as np

LUT_DIR = Path(__file__).resolve().parent.parent / "assets" / "lut"


def _generate_hdr10_to_bt709(out_path: Path, lut_size: int = 33) -> None:
    m1 = 2610.0 / 16384.0
    m2 = (2523.0 / 4096.0) * 128.0
    c1 = 3424.0 / 4096.0
    c2 = (2413.0 / 4096.0) * 32.0
    c3 = (2392.0 / 4096.0) * 32.0

    # BT.2020 to BT.709 matrix
    M = np.array([
        [ 1.6604910, -0.5876411, -0.0728499],
        [-0.1245505,  1.1328999, -0.0083494],
        [-0.0181508, -0.1005789,  1.1187297]
    ])

    vals = np.linspace(0.0, 1.0, lut_size, dtype=np.float64)
    R, G, B = np.meshgrid(vals, vals, vals, indexing="ij")
    rgb = np.stack([R, G, B], axis=-1)

    # 1. PQ EOTF to linear nits (0 to 10,000 nits)
    num = np.maximum(rgb ** (1.0 / m2) - c1, 0.0)
    den = np.maximum(c2 - c3 * (rgb ** (1.0 / m2)), 1e-12)
    linear_nits = (num / den) ** (1.0 / m1) * 10000.0

    # 2. Convert from BT.2020 to BT.709 in linear space
    shape = linear_nits.shape
    linear_flat = linear_nits.reshape(-1, 3)
    rgb709_linear = linear_flat @ M.T

    # 3. Tone mapping: Scale relative to 100 nits reference diffuse white
    sdr_linear = np.maximum(rgb709_linear / 100.0, 0.0)

    # Tone compression (BT.2408 / BT.2390 roll-off preserving hue)
    luma = 0.2126 * sdr_linear[:, 0] + 0.7152 * sdr_linear[:, 1] + 0.0722 * sdr_linear[:, 2]
    luma = np.maximum(luma, 0.0)
    # Standard smooth shoulder knee above 0.75, asymptoting to 1.0
    tonemapped_luma = np.where(
        luma < 0.75,
        luma,
        0.75 + (1.0 - 0.75) * np.tanh((luma - 0.75) / (1.0 - 0.75) / 2.0)
    )
    scale = np.where(luma > 1e-6, tonemapped_luma / np.maximum(luma, 1e-6), 1.0)[:, None]
    mapped = sdr_linear * scale

    # Desaturate blown highlights above diffuse white to prevent harsh color clipping
    desat_factor = np.clip((luma[:, None] - 1.0) / 4.0, 0.0, 0.7)
    gray = tonemapped_luma[:, None]
    mapped = mapped * (1.0 - desat_factor) + gray * desat_factor

    mapped = np.clip(mapped, 0.0, 1.0)

    # 4. BT.709 OETF (Gamma curve)
    sdr_oetf = np.where(
        mapped < 0.018,
        4.5 * mapped,
        1.099 * (mapped ** 0.45) - 0.099
    )
    sdr_oetf = np.clip(sdr_oetf, 0.0, 1.0).reshape(shape)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        f.write("# ITU-R BT.2408 HDR10 (PQ/BT.2020) to BT.709 SDR 3D LUT\n")
        f.write(f"LUT_3D_SIZE {lut_size}\n")
        f.write("DOMAIN_MIN 0.0 0.0 0.0\n")
        f.write("DOMAIN_MAX 1.0 1.0 1.0\n")
        for b in range(lut_size):
            for g in range(lut_size):
                for r in range(lut_size):
                    val = sdr_oetf[r, g, b]
                    f.write(f"{val[0]:.6f} {val[1]:.6f} {val[2]:.6f}\n")


def _generate_hlg_to_bt709(out_path: Path, lut_size: int = 33) -> None:
    a = 0.17883277
    b = 0.28466892
    c = 0.55991073

    M = np.array([
        [ 1.6604910, -0.5876411, -0.0728499],
        [-0.1245505,  1.1328999, -0.0083494],
        [-0.0181508, -0.1005789,  1.1187297]
    ])

    vals = np.linspace(0.0, 1.0, lut_size, dtype=np.float64)
    R, G, B = np.meshgrid(vals, vals, vals, indexing="ij")
    rgb = np.stack([R, G, B], axis=-1)

    # HLG inverse OETF to linear scene light [0, 12]
    linear_scene = np.where(
        rgb <= 0.5,
        (rgb ** 2.0) / 3.0,
        (np.exp((rgb - c) / a) + b) / 12.0
    )
    # HLG display OOTF (gamma ~ 1.2 for 1000 nits display):
    linear_nits = (linear_scene ** 1.2) * 1000.0

    shape = linear_nits.shape
    linear_flat = linear_nits.reshape(-1, 3)
    rgb709_linear = linear_flat @ M.T

    sdr_linear = np.maximum(rgb709_linear / 100.0, 0.0)
    luma = 0.2126 * sdr_linear[:, 0] + 0.7152 * sdr_linear[:, 1] + 0.0722 * sdr_linear[:, 2]
    luma = np.maximum(luma, 0.0)
    tonemapped_luma = np.where(
        luma < 0.75,
        luma,
        0.75 + (1.0 - 0.75) * np.tanh((luma - 0.75) / (1.0 - 0.75) / 2.0)
    )
    scale = np.where(luma > 1e-6, tonemapped_luma / np.maximum(luma, 1e-6), 1.0)[:, None]
    mapped = np.clip(sdr_linear * scale, 0.0, 1.0)

    sdr_oetf = np.where(
        mapped < 0.018,
        4.5 * mapped,
        1.099 * (mapped ** 0.45) - 0.099
    )
    sdr_oetf = np.clip(sdr_oetf, 0.0, 1.0).reshape(shape)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        f.write("# ITU-R BT.2408 HLG (BT.2020) to BT.709 SDR 3D LUT\n")
        f.write(f"LUT_3D_SIZE {lut_size}\n")
        f.write("DOMAIN_MIN 0.0 0.0 0.0\n")
        f.write("DOMAIN_MAX 1.0 1.0 1.0\n")
        for b in range(lut_size):
            for g in range(lut_size):
                for r in range(lut_size):
                    val = sdr_oetf[r, g, b]
                    f.write(f"{val[0]:.6f} {val[1]:.6f} {val[2]:.6f}\n")


def ensure_lut_file(transfer: str | None = None) -> Path:
    """Returns the absolute path to the required 3D LUT, generating it if needed."""
    LUT_DIR.mkdir(parents=True, exist_ok=True)
    if transfer == "arib-std-b67":
        lut_file = LUT_DIR / "hlg_to_bt709.cube"
        if not lut_file.is_file() or lut_file.stat().st_size < 1000:
            _generate_hlg_to_bt709(lut_file)
        return lut_file
    else:
        lut_file = LUT_DIR / "hdr10_to_bt709.cube"
        if not lut_file.is_file() or lut_file.stat().st_size < 1000:
            _generate_hdr10_to_bt709(lut_file)
        return lut_file
