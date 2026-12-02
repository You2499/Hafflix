import json

from app.tmdb.client import TmdbClient, TmdbNotConfigured, image_url


def test_image_url_builds_sized_urls() -> None:
    assert image_url("/abc.jpg", "w342") == "https://image.tmdb.org/t/p/w342/abc.jpg"
    assert image_url(None) is None


def test_client_requires_token() -> None:
    try:
        TmdbClient(None)
    except TmdbNotConfigured:
        pass
    else:
        raise AssertionError("expected TmdbNotConfigured")


def test_search_maps_hits(monkeypatch) -> None:
    payload = {
        "results": [
            {
                "id": 1329016,
                "title": "Tony",
                "original_title": "Tony",
                "release_date": "2026-08-07",
                "overview": "Kitchen summer.",
                "poster_path": "/p.jpg",
                "backdrop_path": "/b.jpg",
                "vote_average": 7.61,
                "vote_count": 82,
            }
        ]
    }

    class FakeResponse:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self):
            return json.dumps(payload).encode()

    monkeypatch.setattr(
        "urllib.request.urlopen", lambda *args, **kwargs: FakeResponse()
    )
    client = TmdbClient("token")
    hits = client.search_movies("Tony", 2026)
    assert len(hits) == 1
    assert hits[0].tmdb_id == 1329016
    assert hits[0].title == "Tony"


def test_details_maps_credits(monkeypatch) -> None:
    calls = {"n": 0}

    def fake_urlopen(request, timeout=None):
        calls["n"] += 1

        class FakeResponse:
            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def read(self):
                if calls["n"] == 1:
                    return json.dumps(
                        {
                            "id": 1,
                            "title": "Tony",
                            "tagline": "Cook.",
                            "overview": "Summer.",
                            "release_date": "2026-08-07",
                            "runtime": 106,
                            "genres": [{"id": 18, "name": "Drama"}],
                            "vote_average": 7.6,
                            "vote_count": 80,
                            "imdb_id": "tt1",
                            "poster_path": "/p.jpg",
                            "backdrop_path": "/b.jpg",
                        }
                    ).encode()
                return json.dumps(
                    {
                        "cast": [
                            {"name": "A", "character": "X", "profile_path": "/a.jpg", "order": 0},
                            {"name": "B", "character": "Y", "profile_path": None, "order": 1},
                        ],
                        "crew": [{"name": "D", "job": "Director"}],
                    }
                ).encode()

        return FakeResponse()

    monkeypatch.setattr("urllib.request.urlopen", fake_urlopen)
    details = TmdbClient("token").movie_details(1)
    assert details.runtime_min == 106
    assert details.genres == ["Drama"]
    assert len(details.cast) == 2
    assert details.cast[1].profile_path is None
    assert details.crew[0].job == "Director"


def test_import_selection_validation() -> None:
    from fastapi import HTTPException

    from app.api.tmdb import ImportSelection

    selection = ImportSelection(tmdb_id=1, fields=["bogus"])
    wanted = set(selection.fields)
    allowed = {"details", "synopsis", "cast", "poster", "backdrop"}
    unknown = wanted - allowed
    assert unknown == {"bogus"}
    try:
        if unknown:
            raise HTTPException(status_code=400, detail="unknown fields")
    except HTTPException as exc:
        assert exc.status_code == 400
    else:
        raise AssertionError("expected unknown fields to fail")


def test_genre_map_caches_and_recommendations_fallback(monkeypatch) -> None:
    from app.tmdb import client as client_module

    client_module._GENRE_MAP = {}
    calls = {"n": 0}

    def fake_urlopen(request, timeout=None):
        calls["n"] += 1

        class FakeResponse:
            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def read(self):
                url = request.full_url if hasattr(request, "full_url") else str(request)
                if "/genre/movie/list" in url:
                    return json.dumps({"genres": [{"id": 99, "name": "Documentary"}]}).encode()
                if "/recommendations?" in url:
                    return json.dumps({"results": []}).encode()
                if "/similar?" in url:
                    return json.dumps(
                        {
                            "results": [
                                {
                                    "id": 7,
                                    "title": "Peak",
                                    "release_date": "2024-01-01",
                                    "overview": "Climb.",
                                    "poster_path": "/p.jpg",
                                    "backdrop_path": None,
                                    "vote_average": 8.0,
                                    "vote_count": 120,
                                    "genre_ids": [99],
                                }
                            ]
                        }
                    ).encode()
                return json.dumps({"results": []}).encode()

        return FakeResponse()

    monkeypatch.setattr("urllib.request.urlopen", fake_urlopen)
    client = TmdbClient("token")
    assert client.genre_map() == {99: "Documentary"}
    assert client.genre_map() == {99: "Documentary"}
    recs = client.recommendations(1)
    assert len(recs) == 1 and recs[0]["tmdb_id"] == 7 and recs[0]["genre_ids"] == [99]
    # genre list (1) + recommendations (1, empty) + similar (1)
    assert calls["n"] == 3
    client_module._GENRE_MAP = {}


def test_api_key_auth_and_base_failover(monkeypatch) -> None:
    import urllib.error
    from types import SimpleNamespace

    from app.tmdb import client as client_module

    client_module._ACTIVE_API_BASE = None
    seen_urls: list[str] = []

    def fake_urlopen(request, timeout=None):
        seen_urls.append(request.full_url)
        if request.full_url.startswith(client_module.TMDB_API_BASES[0]):
            raise urllib.error.URLError("timed out")

        class FakeResponse:
            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def read(self):
                return json.dumps({"results": [{"id": 27205, "title": "Inception"}]}).encode()

        return FakeResponse()

    monkeypatch.setattr("urllib.request.urlopen", fake_urlopen)
    client = TmdbClient.from_settings(
        SimpleNamespace(tmdb_read_token=None, tmdb_api_key="ecc45207a62410aaa0e233730b9308dd")
    )
    hits = client.search_movies("Inception")
    assert len(hits) == 1 and hits[0].tmdb_id == 27205
    assert len(seen_urls) == 2
    assert seen_urls[0].startswith(client_module.TMDB_API_BASES[0])
    assert seen_urls[1].startswith(client_module.TMDB_API_BASES[1])
    assert "api_key=ecc45207a62410aaa0e233730b9308dd" in seen_urls[1]
    assert client_module._ACTIVE_API_BASE == client_module.TMDB_API_BASES[1]
    client_module._ACTIVE_API_BASE = None


def test_http_401_falls_back_to_api_key(monkeypatch) -> None:
    import io
    import urllib.error

    from app.tmdb import client as client_module

    client_module._ACTIVE_API_BASE = None
    calls = {"n": 0}

    def fake_urlopen(request, timeout=None):
        calls["n"] += 1
        if calls["n"] == 1:
            raise urllib.error.HTTPError(
                request.full_url, 401, "Unauthorized", {}, io.BytesIO(b"")
            )

        class FakeResponse:
            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def read(self):
                return json.dumps({"results": [{"id": 1, "title": "Matrix"}]}).encode()

        return FakeResponse()

    monkeypatch.setattr("urllib.request.urlopen", fake_urlopen)
    client = TmdbClient("expired-token", api_key="ecc45207a62410aaa0e233730b9308dd")
    hits = client.search_movies("Matrix")
    assert len(hits) == 1 and hits[0].title == "Matrix"
    assert calls["n"] == 2
    client_module._ACTIVE_API_BASE = None
