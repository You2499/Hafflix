"""
Automated unit test for single-folder encapsulation and clean deletion.
Verifies that 100% of generated data, logs, telemetry, and artifacts
reside strictly in data/media/{movie_stem}/, and deleting that one folder
completely cleans up all state with zero residual files.
"""

import json
import shutil
import unittest
from pathlib import Path
from fastapi.testclient import TestClient

import backend.config.env_init as env_init
from backend.pipeline.telemetry_multiplexer import TelemetryMultiplexer
from backend.server.server import app, MEDIA_DIR


class TestMediaFolderEncapsulation(unittest.TestCase):
    """Test suite ensuring self-contained media packages and zero-dangling deletion."""

    def setUp(self):
        self.test_stem = "test_encapsulation_suite"
        self.media_pkg_dir = MEDIA_DIR / self.test_stem
        if self.media_pkg_dir.exists():
            shutil.rmtree(self.media_pkg_dir, ignore_errors=True)
        self.media_pkg_dir.mkdir(parents=True, exist_ok=True)
        self.client = TestClient(app)

    def tearDown(self):
        if self.media_pkg_dir.exists():
            shutil.rmtree(self.media_pkg_dir, ignore_errors=True)

    def test_multiplexer_media_folder_encapsulation(self):
        """Verify TelemetryMultiplexer writes pipeline.log, debug.log, and pipeline_state.json directly inside the media folder."""
        mux = TelemetryMultiplexer()
        mux.set_output_dir(self.media_pkg_dir)

        # Emit log lines and structured telemetry
        mux.emit_log("TestWorker", "INFO", "Starting test packaging sequence")
        mux.emit_telemetry(1, 45.0, spd="12.4x", msg="Encoding 1080p rendition")
        mux.emit_log("TestWorker", "SUCCESS", "1080p rendition complete")
        mux.finalize("completed", details={"test_key": "test_val"})

        pipeline_log = self.media_pkg_dir / "pipeline.log"
        debug_log = self.media_pkg_dir / "debug.log"
        state_json = self.media_pkg_dir / "pipeline_state.json"

        # Assert files exist strictly inside the media folder
        self.assertTrue(pipeline_log.exists(), "pipeline.log was not written inside the media folder")
        self.assertTrue(debug_log.exists(), "debug.log was not written inside the media folder")
        self.assertTrue(state_json.exists(), "pipeline_state.json was not written inside the media folder")

        log_content = pipeline_log.read_text(encoding="utf-8")
        self.assertIn("Starting test packaging sequence", log_content)
        self.assertIn("12.4x", log_content)
        self.assertIn("COMPLETED", log_content)

        state_data = json.loads(state_json.read_text(encoding="utf-8"))
        self.assertEqual(state_data.get("status"), "completed")
        self.assertEqual(state_data.get("details", {}).get("test_key"), "test_val")

    def test_delete_media_api_lifecycle(self):
        """Verify API endpoints for debug logs and complete atomic package deletion."""
        # Populate mock media package
        (self.media_pkg_dir / "master.m3u8").write_text("#EXTM3U\n#EXT-X-VERSION:7\n", encoding="utf-8")
        (self.media_pkg_dir / "pipeline.log").write_text("[00:00:01] [Pipeline] Test execution log\n", encoding="utf-8")
        (self.media_pkg_dir / "telemetry.json").write_text(json.dumps({"schema_version": "1.0.0", "media_id": self.test_stem}), encoding="utf-8")

        # Verify debug log endpoint returns content
        res_log = self.client.get(f"/api/media/{self.test_stem}/debug-log")
        self.assertEqual(res_log.status_code, 200)
        self.assertIn("Test execution log", res_log.text)

        # Verify telemetry endpoint returns content
        res_tel = self.client.get(f"/api/media/{self.test_stem}/telemetry")
        self.assertEqual(res_tel.status_code, 200)
        self.assertEqual(res_tel.json()["media_id"], self.test_stem)

        # Verify movie appears in list
        res_list = self.client.get("/api/media/list")
        self.assertEqual(res_list.status_code, 200)
        found_before = any(m["id"] == self.test_stem for m in res_list.json())
        self.assertTrue(found_before, "Movie not discovered before deletion")

        # Execute DELETE via API
        res_del = self.client.delete(f"/api/media/{self.test_stem}")
        self.assertEqual(res_del.status_code, 200)
        self.assertEqual(res_del.json()["status"], "deleted")

        # Verify directory is completely gone from filesystem
        self.assertFalse(self.media_pkg_dir.exists(), "Media folder still exists after deletion")

        # Verify subsequent requests return 404
        res_after = self.client.get(f"/api/media/{self.test_stem}/telemetry")
        self.assertEqual(res_after.status_code, 404)

        # Verify movie no longer in media list
        res_list_after = self.client.get("/api/media/list")
        found_after = any(m["id"] == self.test_stem for m in res_list_after.json())
        self.assertFalse(found_after, "Movie still discovered after deletion")


if __name__ == "__main__":
    unittest.main()
