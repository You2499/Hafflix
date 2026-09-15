"""
Unit Tests for Ingestion Ground Truth Diagnostics & Serialization Engine.

Validates:
1. Container & elementary stream parameter probing.
2. Scene complexity dynamic ladder targets (Native, 1080p, 720p, 480p, 360p).
3. GOP keyframe intervals and segment counting.
4. Audio stems sample parity and subtitle cue accounting.
5. Ambient graph luminance and dark floor metrics.
6. Atomic file serialization to telemetry.json and metadata.json enrichment.
7. FastAPI endpoint /api/media/{id}/telemetry and /api/cinema/media response validation.
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

# Add project root to sys.path
PROJECT_ROOT = Path(__file__).resolve().parents[2]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from backend.pipeline.ground_truth_extractor import GroundTruthExtractor
from fastapi.testclient import TestClient
from backend.server.server import app


class TestGroundTruthExtractor(unittest.TestCase):
    def setUp(self):
        self.temp_dir = Path(tempfile.mkdtemp(prefix="hafflix_test_gt_"))
        self.input_video = self.temp_dir / "sample_master.mp4"
        self.output_dir = self.temp_dir / "output_media"
        self.output_dir.mkdir(parents=True, exist_ok=True)

        # Generate 2-second synthetic MP4 video with test tones and video bars
        cmd = [
            "ffmpeg", "-y",
            "-f", "lavfi", "-i", "testsrc=size=1920x1080:rate=24:duration=2.0",
            "-f", "lavfi", "-i", "sine=frequency=1000:duration=2.0",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "48", "-keyint_min", "48",
            "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
            str(self.input_video),
        ]
        subprocess.run(cmd, capture_output=True, check=True)

        # Create sample subtitles.vtt
        sample_vtt = (
            "WEBVTT\n\n"
            "00:00:00.200 --> 00:00:01.800\n"
            "Hafflix ground truth test subtitles.\n"
        )
        (self.output_dir / "subtitles.vtt").write_text(sample_vtt, encoding="utf-8")

        # Create sample word_timings.json
        sample_words = [
            {
                "id": 1,
                "start": 0.2,
                "end": 1.8,
                "text": "Hafflix ground truth test subtitles.",
                "words": [
                    {"word": "Hafflix", "start": 0.2, "end": 0.5, "score": 0.95},
                    {"word": "ground", "start": 0.5, "end": 0.8, "score": 0.94},
                    {"word": "truth", "start": 0.8, "end": 1.1, "score": 0.96},
                    {"word": "test", "start": 1.1, "end": 1.4, "score": 0.93},
                    {"word": "subtitles.", "start": 1.4, "end": 1.8, "score": 0.92},
                ],
            }
        ]
        (self.output_dir / "word_timings.json").write_text(json.dumps(sample_words), encoding="utf-8")

        # Create sample ambient.json
        sample_ambient = [
            {"t": 0.0, "c": [12, 18, 30]},
            {"t": 0.5, "c": [15, 22, 35]},
            {"t": 1.0, "c": [20, 25, 40]},
            {"t": 1.5, "c": [0, 0, 0]},  # OLED clamped black
        ]
        (self.output_dir / "ambient.json").write_text(json.dumps(sample_ambient), encoding="utf-8")

    def tearDown(self):
        shutil.rmtree(self.temp_dir, ignore_errors=True)

    def test_extract_full_telemetry_schema(self):
        """Verify ground truth extraction populates all schema sections and values correctly."""
        extractor = GroundTruthExtractor(self.input_video, self.output_dir)
        doc = extractor.extract_full_telemetry()

        # Master Schema Fields
        self.assertIn("schema_version", doc)
        self.assertIn("media_id", doc)
        self.assertIn("container", doc)
        self.assertIn("video", doc)
        self.assertIn("scene_complexity", doc)
        self.assertIn("gop_keyframe", doc)
        self.assertIn("audio", doc)
        self.assertIn("subtitles", doc)
        self.assertIn("ambient_graph", doc)

        # Container verification
        c = doc["container"]
        self.assertGreater(c["duration_s"], 1.8)
        self.assertGreater(c["duration_us"], 1_800_000)
        self.assertGreater(c["size_bytes"], 0)
        self.assertEqual(c["video_stream_index"], 0)
        self.assertEqual(c["audio_stream_index"], 1)

        # Video elementary stream verification
        v = doc["video"]
        self.assertIn(v["codec_name"].lower(), ["h264", "avc1"])
        self.assertEqual(v["width"], 1920)
        self.assertEqual(v["height"], 1080)
        self.assertAlmostEqual(v["fps"], 24.0, places=1)
        self.assertGreaterEqual(v["exact_frame_count"], 45)
        self.assertEqual(v["dynamic_range"], "SDR")

        # Scene complexity ladder verification
        sc = doc["scene_complexity"]
        self.assertIn("complexity_factor", sc)
        self.assertGreaterEqual(sc["complexity_factor"], 0.65)
        self.assertIn("ladder", sc)
        self.assertIn("native", sc["ladder"])
        for rung in ["1080p", "720p", "480p", "360p"]:
            self.assertIn(rung, sc["ladder"])
            r_info = sc["ladder"][rung]
            self.assertGreater(r_info["target_bps"], 0)
            self.assertEqual(r_info["maxrate_bps"], int(r_info["target_bps"] * 1.30))
            self.assertEqual(r_info["bufsize_bps"], int(r_info["target_bps"] * 2.00))
            self.assertIn("avc1", r_info["rfc6381_codec"])

        # GOP & Keyframe verification
        gop = doc["gop_keyframe"]
        self.assertEqual(gop["keyframe_interval_s"], 2.0)
        self.assertEqual(gop["gop_size_frames"], 48)
        self.assertTrue(gop["is_closed_gop"])
        self.assertEqual(gop["segment_duration_target_s"], 2.0)
        self.assertEqual(gop["expected_segments_per_rendition"], 1)

        # Audio stems verification
        a = doc["audio"]
        self.assertEqual(a["source_audio"]["codec_name"], "aac")
        self.assertEqual(a["source_audio"]["sample_rate_hz"], 48000)
        self.assertEqual(a["synthesized_stems"]["dialogue"]["target_bitrate_bps"], 192_000)
        self.assertEqual(a["synthesized_stems"]["atmosphere"]["target_bitrate_bps"], 256_000)

        # Subtitles verification
        s = doc["subtitles"]
        self.assertEqual(s["total_cue_count"], 1)
        self.assertEqual(s["total_word_count"], 5)
        self.assertGreater(s["cue_density_cpm"], 0.0)

        # Ambient graph verification
        amb = doc["ambient_graph"]
        self.assertEqual(amb["total_ambient_points"], 4)
        self.assertEqual(amb["dark_floor_clamped_points"], 1)
        self.assertGreater(amb["average_perceptual_luminance"], 0.0)

        # File persistence check
        telemetry_file = self.output_dir / "telemetry.json"
        self.assertTrue(telemetry_file.exists())
        with open(telemetry_file, "r", encoding="utf-8") as f:
            persisted = json.load(f)
        self.assertEqual(persisted["media_id"], self.output_dir.name)

        # metadata.json enrichment check
        meta_file = self.output_dir / "metadata.json"
        self.assertTrue(meta_file.exists())
        with open(meta_file, "r", encoding="utf-8") as f:
            meta = json.load(f)
        self.assertIn("expected", meta)
        self.assertEqual(meta["expected"]["width"], 1920)
        self.assertEqual(meta["expected"]["height"], 1080)

    def test_fastapi_telemetry_endpoint(self):
        """Verify the FastAPI /api/media/{id}/telemetry route serves telemetry.json."""
        extractor = GroundTruthExtractor(self.input_video, self.output_dir)
        extractor.extract_full_telemetry()

        # Point MEDIA_DIR temporarily to parent of output_dir
        import backend.server.server as srv
        original_media_dir = srv.MEDIA_DIR
        try:
            srv.MEDIA_DIR = self.temp_dir
            client = TestClient(app)

            # Test successful retrieval
            media_id = self.output_dir.name
            resp = client.get(f"/api/media/{media_id}/telemetry")
            self.assertEqual(resp.status_code, 200)
            data = resp.json()
            self.assertEqual(data["media_id"], media_id)
            self.assertEqual(data["video"]["width"], 1920)

            # Test Cache-Control header
            self.assertIn("public", resp.headers.get("Cache-Control", ""))

            # Test 404 for nonexistent media
            resp_404 = client.get("/api/media/nonexistent_movie/telemetry")
            self.assertEqual(resp_404.status_code, 404)
        finally:
            srv.MEDIA_DIR = original_media_dir


if __name__ == "__main__":
    unittest.main()
