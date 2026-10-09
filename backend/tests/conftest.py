import pytest

@pytest.fixture(autouse=True)
def block_convex_network_in_tests(monkeypatch):
    """Prevent tests from contacting the live Convex cloud database and polluting records."""
    import app.storage.convex_sync as convex_sync
    monkeypatch.setattr(convex_sync, "_do_sync", lambda payload: None)
    monkeypatch.setattr(convex_sync, "_do_delete", lambda asset_id: None)
    monkeypatch.setattr(convex_sync, "_do_set_credits", lambda *args, **kwargs: None)
    monkeypatch.setattr(convex_sync, "_do_update_tints", lambda *args, **kwargs: None)
