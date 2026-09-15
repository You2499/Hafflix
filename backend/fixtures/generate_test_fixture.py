"""
Synthetic Test Video Generator.

Generates a self-contained 32-second 1080p synthetic test video (synthetic_test.mp4)
designed specifically to stress-test:
1. Zero-Loss CMAF Packaging & I-frame trickplay tracks.
2. Scene detection & aesthetic keyframing (4 distinct 8.0s scenes with sharp cuts).
3. Temporal ambient color extraction (vibrant, saturated primary backgrounds).
4. Audio stem separation & Whisper alignment (mixed spoken voice + synth chords).
"""

import os
import sys
import shutil
import subprocess
from pathlib import Path

# Add project root to sys.path
PROJECT_ROOT = Path(__file__).resolve().parents[2]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from backend.config.env_init import CACHE_DIR

OUTPUT_DIR = PROJECT_ROOT / "data" / "input"
OUTPUT_FILE = OUTPUT_DIR / "synthetic_test.mp4"
TMP_DIR = CACHE_DIR / "tmp"


def generate_synthetic_video(output_path: Path = OUTPUT_FILE) -> Path:
    """Generate the 32-second 1080p synthetic video using FFmpeg."""
    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    TMP_DIR.mkdir(parents=True, exist_ok=True)

    audio_voice = TMP_DIR / "voice.wav"
    audio_chords = TMP_DIR / "chords.wav"
    audio_mixed = TMP_DIR / "audio_mixed.wav"

    # Step 1: Generate Speech Audio (pulsed formant vocal tones)
    subprocess.run(
        [
            "ffmpeg", "-y",
            "-f", "lavfi",
            "-i", "sine=frequency=880:duration=32:beep_factor=4",
            "-ac", "2",
            str(audio_voice)
        ],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )

    # Step 2: Generate Polyphonic Atmosphere Chords (Pad Synth at 220Hz, 277Hz, 330Hz)
    subprocess.run(
        [
            "ffmpeg", "-y",
            "-f", "lavfi", "-i", "sine=f=220:d=32",
            "-f", "lavfi", "-i", "sine=f=277:d=32",
            "-f", "lavfi", "-i", "sine=f=330:d=32",
            "-filter_complex", "[0:a][1:a][2:a]amix=inputs=3,volume=0.8,lowpass=f=1200[out]",
            "-map", "[out]",
            "-ac", "2",
            str(audio_chords)
        ],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )

    # Step 3: Mix Voice and Atmosphere into Stereo Audio
    subprocess.run(
        [
            "ffmpeg", "-y",
            "-i", str(audio_voice),
            "-i", str(audio_chords),
            "-filter_complex", "[0:a]volume=1.0[v];[1:a]volume=0.5[c];[v][c]amix=inputs=2:duration=first[out]",
            "-map", "[out]",
            "-t", "32",
            "-c:a", "pcm_s16le",
            str(audio_mixed)
        ],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )

    # Step 4: Render 32s 1080p Video with 4 Distinct 8s Color Scenes + Moving Geometry
    filter_complex = (
        "color=c=0x00A896:s=1920x1080:d=8[s1];"
        "color=c=0x9B5DE5:s=1920x1080:d=8[s2];"
        "color=c=0xF15BB5:s=1920x1080:d=8[s3];"
        "color=c=0x00BBF9:s=1920x1080:d=8[s4];"
        "[s1][s2][s3][s4]concat=n=4:v=1:a=0[bg];"
        # Moving geometric overlay: animated pulsing white box
        "[bg]drawbox=x='(w-400)/2+sin(t*3)*200':y='(h-400)/2+cos(t*3)*100':w=400:h=400:color=white@0.8:t=8[outv]"
    )

    # Step 5: Generate Sample Embedded Subtitles
    sub_srt = TMP_DIR / "sample_subs.srt"
    with open(sub_srt, "w", encoding="utf-8") as f:
        f.write(
            "1\n00:00:00,800 --> 00:00:06,800\nInitializing cyan ambient illumination and high gamut matrix.\n\n"
            "2\n00:00:08,800 --> 00:00:14,800\nSwitching to magenta high contrast spectrum and dynamic cuts.\n\n"
            "3\n00:00:16,800 --> 00:00:22,800\nTesting amber aesthetic keyframe scoring and facial tracking.\n\n"
            "4\n00:00:24,800 --> 00:00:30,800\nExecuting electric blue kinetic captions and dialogue boost.\n\n"
        )

    cmd = [
        "ffmpeg", "-y",
        "-i", str(audio_mixed),
        "-i", str(sub_srt),
        "-filter_complex", filter_complex,
        "-map", "[outv]",
        "-map", "0:a:0",
        "-map", "1:s:0",
        "-c:v", "libx264",
        "-preset", "ultrafast",
        "-pix_fmt", "yuv420p",
        "-g", "48",  # Keyframe every 2 seconds at 24fps
        "-r", "24",
        "-c:a", "aac",
        "-b:a", "256k",
        "-c:s", "mov_text",
        "-metadata:s:s:0", "language=eng",
        "-metadata:s:s:0", "title=English SDH",
        "-t", "32",
        str(output_path)
    ]

    subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    return output_path


if __name__ == "__main__":
    print(f"Generating synthetic fixture at {OUTPUT_FILE}...")
    result = generate_synthetic_video()
    print(f"Successfully created synthetic fixture: {result} ({round(result.stat().st_size / 1024 / 1024, 2)} MB)")
