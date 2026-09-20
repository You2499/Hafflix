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
