from types import SimpleNamespace

import pytest

from app.worker.space import GIB, SpaceBudget


def test_space_forecast_keeps_headroom_for_concat_and_packaging(tmp_path, monkeypatch):
    budget = SpaceBudget(tmp_path, {"a": 2 * GIB, "b": GIB, "u": 4 * GIB}, shared={"a", "b"})
    assert 11.5 < budget.required() / GIB < 12
    before = budget.required()
    (tmp_path / "chunk-00000.mp4").write_bytes(b"0" * 1024)
    (tmp_path / ".chunk-00001.partial.mp4").write_bytes(b"0" * 2048)
    budget.chunks["a"] = tmp_path
    assert budget.required() == before - 1024
    budget.completed("u", 4 * GIB)
    assert 7.5 < budget.required() / GIB < 8
    context = SimpleNamespace(log=lambda *_: None)
    monkeypatch.setattr("app.worker.space.shutil.disk_usage", lambda _: SimpleNamespace(free=GIB))
    with pytest.raises(RuntimeError, match="No space left on device"):
        budget.check(context)


def test_single_uhd_still_needs_space_for_the_whole_track_and_its_join(tmp_path):
    budget = SpaceBudget(tmp_path, {"uhd": 4 * GIB})
    assert 8.7 < budget.required() / GIB < 8.8
