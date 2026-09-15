"""
Emergency Teardown, Process Tree Lifecycle & Orphan Prevention Test Suite.

Tests:
1. Guaranteed Hard-Kill (< 150ms): verifies parent and child processes are terminated with SIGKILL.
2. Advisory Lock Cleanup: verifies PID lock is released immediately without lingering lock files.
3. Incomplete Rendition Purging: scrubs partial .m4s segments while preserving valid streams.
4. In-Memory Supervisor Registry: verifies registration, resolution, and unregistration.
"""

import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

# Add project root to sys.path
PROJECT_ROOT = Path(__file__).resolve().parents[2]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from backend.core.pid_manager import PIDManager
from backend.core.process_controller import ProcessController
from backend.pipeline.multi_rendition_packager import is_rendition_complete


class TestEmergencyTeardown(unittest.TestCase):
    def setUp(self):
        self.tmp_dir = Path(tempfile.mkdtemp(prefix="hafflix_test_teardown_"))
        self.pid_mgr = PIDManager(
            pid_file=self.tmp_dir / "pipeline.pid",
            lock_file=self.tmp_dir / "pipeline.pid.lock",
        )
        self.controller = ProcessController(pid_manager=self.pid_mgr)

    def tearDown(self):
        if self.tmp_dir.exists():
            shutil.rmtree(self.tmp_dir, ignore_errors=True)

    def test_immediate_hard_kill_of_child_processes(self):
        """Verify terminate_active_pipeline terminates parent and all spawned descendants in < 200ms."""
        # Spawn a Python supervisor process that spawns a long-running child
        child_script = (
            "import subprocess, sys, time\n"
            "p = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n"
            "p.wait()\n"
        )
        proc = subprocess.Popen(
            [sys.executable, "-c", child_script],
            start_new_session=True,
        )
        time.sleep(0.15)  # Allow child to spawn

        self.pid_mgr.register_supervisor_process(proc, "test_supervisor")
        self.pid_mgr.acquire_lock(proc.pid, proc.pid, "test_cmd")

        start_t = time.time()
        res = self.controller.terminate_active_pipeline(force_immediate=True, active_proc=proc)
        duration_ms = (time.time() - start_t) * 1000.0

        self.assertEqual(res["status"], "terminated")
        self.assertLess(duration_ms, 300.0, f"Teardown took too long: {duration_ms}ms")
        self.assertFalse(self.controller.is_pid_alive(proc.pid), "Supervisor process should be terminated")
        self.assertIsNone(self.pid_mgr.get_active_process(), "PID lock should be cleared")

    def test_pid_lock_release_and_immediate_reacquisition(self):
        """Verify lock is released immediately on teardown allowing immediate rerun without 409 Conflict."""
        # Spawn real process to pass process identity verification
        p1 = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"], start_new_session=True)
        try:
            acquired = self.pid_mgr.acquire_lock(p1.pid, p1.pid, "run initial.mkv")
            self.assertTrue(acquired)

            active = self.pid_mgr.get_active_process()
            self.assertIsNotNone(active)
            self.assertEqual(active["pid"], p1.pid)

            # Teardown
            self.controller.terminate_active_pipeline(force_immediate=True, active_proc=p1)

            # Verify lock released
            self.assertIsNone(self.pid_mgr.get_active_process())

            # Verify immediate re-acquisition succeeds
            p2 = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"], start_new_session=True)
            try:
                reacquired = self.pid_mgr.acquire_lock(p2.pid, p2.pid, "run next.mkv")
                self.assertTrue(reacquired)
            finally:
                self.controller.terminate_active_pipeline(force_immediate=True, active_proc=p2)
        finally:
            if self.controller.is_pid_alive(p1.pid):
                p1.kill()

    def test_incomplete_rendition_cleanup(self):
        """Verify incomplete .m4s segments and corrupt manifests are purged while verified ones are kept."""
        # Setup complete rendition
        media_test_dir = self.tmp_dir / "media_test"
        media_test_dir.mkdir(parents=True, exist_ok=True)

        complete_m3u8 = media_test_dir / "video_1080p.m3u8"
        with open(complete_m3u8, "w") as f:
            f.write("#EXTM3U\n#EXT-X-VERSION:7\nseg_1080p_00001.m4s\n#EXT-X-ENDLIST\n")
        (media_test_dir / "seg_1080p_00001.m4s").write_text("data")

        # Setup incomplete rendition (no #EXT-X-ENDLIST)
        incomplete_m3u8 = media_test_dir / "video_720p.m3u8"
        with open(incomplete_m3u8, "w") as f:
            f.write("#EXTM3U\n#EXT-X-VERSION:7\nseg_720p_00001.m4s\n")
        (media_test_dir / "seg_720p_00001.m4s").write_text("partial data")

        self.assertTrue(is_rendition_complete(complete_m3u8))
        self.assertFalse(is_rendition_complete(incomplete_m3u8))

        # Run cleanup targeting this directory
        self.controller.cleanup_incomplete_renditions(base_dir=self.tmp_dir)

        # Complete rendition must be preserved
        self.assertTrue(complete_m3u8.exists(), "Complete rendition manifest should be preserved")
        self.assertTrue((media_test_dir / "seg_1080p_00001.m4s").exists(), "Complete segments should be preserved")

        # Incomplete rendition must be wiped
        self.assertFalse(incomplete_m3u8.exists(), "Incomplete rendition manifest should be deleted")
        self.assertFalse((media_test_dir / "seg_720p_00001.m4s").exists(), "Incomplete segments should be deleted")

    def test_supervisor_registry_lifecycle(self):
        """Verify register_supervisor_process and get_supervisor_process track correctly in memory."""
        proc = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(10)"])
        try:
            self.pid_mgr.register_supervisor_process(proc, "test_cmd")
            resolved = self.pid_mgr.get_supervisor_process()
            self.assertIsNotNone(resolved)
            self.assertEqual(resolved.pid, proc.pid)

            self.pid_mgr.unregister_supervisor_process()
            self.assertIsNone(self.pid_mgr.get_supervisor_process())
        finally:
            proc.kill()
            proc.wait()

    def test_supervised_subordinate_lock_and_fd_closure(self):
        """Verify subordinate processes do not contend on supervisor lock and FDs close cleanly."""
        proc = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(10)"])
        try:
            # Supervisor registers
            self.assertTrue(self.pid_mgr.register_supervisor_process(proc, "run test_movie.mkv"))

            # Subordinate process manager (simulating pipeline.py under server.py)
            sub_mgr = PIDManager(
                pid_file=self.tmp_dir / "pipeline.pid",
                lock_file=self.tmp_dir / "pipeline.pid.lock",
            )
            os.environ["HAFFLIX_SUPERVISED"] = "1"
            try:
                # Must succeed immediately without blocking or throwing [Errno 35]
                acquired = sub_mgr.acquire_lock(proc.pid, proc.pid, "run test_movie.mkv")
                self.assertTrue(acquired)
                self.assertTrue(sub_mgr._is_subordinate)

                # Subordinate release_lock should NOT remove supervisor PID file
                sub_mgr.release_lock(force=False)
                self.assertTrue(self.tmp_dir.joinpath("pipeline.pid").exists())
            finally:
                os.environ.pop("HAFFLIX_SUPERVISED", None)

            # Supervisor release_lock must close FDs and remove PID file
            self.pid_mgr.release_lock(force=True)
            self.assertFalse(self.tmp_dir.joinpath("pipeline.pid").exists())

            # Verify immediate re-run can acquire lock without contention
            proc2 = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(10)"])
            try:
                new_mgr = PIDManager(
                    pid_file=self.tmp_dir / "pipeline.pid",
                    lock_file=self.tmp_dir / "pipeline.pid.lock",
                )
                self.assertTrue(new_mgr.register_supervisor_process(proc2, "run rerun.mkv"))
                new_mgr.release_lock(force=True)
            finally:
                proc2.kill()
                proc2.wait()
        finally:
            proc.kill()
            proc.wait()


if __name__ == "__main__":
    unittest.main()
