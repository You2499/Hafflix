from __future__ import annotations

import time
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path


TMDB_API_BASE = "https://api.themoviedb.org/3"
TMDB_IMAGE_BASE = "https://image.tmdb.org/t/p"
RATE_MIN_INTERVAL_SECONDS = 0.3


class TmdbError(RuntimeError):
    pass


class TmdbNotConfigured(TmdbError):
    pass


@dataclass
class TmdbSearchHit:
    tmdb_id: int
    title: str
    original_title: str
    release_date: str | None
    overview: str
    poster_path: str | None
    backdrop_path: str | None
    vote_average: float
    vote_count: int


@dataclass
class TmdbCastMember:
    name: str
    character: str
    profile_path: str | None
    order: int


@dataclass
class TmdbCrewMember:
    name: str
    job: str


@dataclass
class TmdbDetails:
    tmdb_id: int
    title: str
    original_title: str
    tagline: str
    overview: str
    release_date: str | None
    runtime_min: int | None
    genres: list[str] = field(default_factory=list)
    vote_average: float = 0.0
    vote_count: int = 0
    imdb_id: str | None = None
    poster_path: str | None = None
    backdrop_path: str | None = None
    cast: list[TmdbCastMember] = field(default_factory=list)
    crew: list[TmdbCrewMember] = field(default_factory=list)


class TmdbClient:
    """Minimal TMDB v3 read client (Bearer token auth, polite pacing)."""

    def __init__(self, read_token: str | None, timeout_seconds: float = 20.0):
        if not read_token:
            raise TmdbNotConfigured("TMDB read token is not configured")
        self._token = read_token
        self._timeout = timeout_seconds
        self._last_call = 0.0

    def _get(self, path: str, params: dict[str, str] | None = None) -> dict:
        now = time.monotonic()
        wait = RATE_MIN_INTERVAL_SECONDS - (now - self._last_call)
        if wait > 0:
            time.sleep(wait)
        query = urllib.parse.urlencode({"language": "en-US", **(params or {})})
        request = urllib.request.Request(
            f"{TMDB_API_BASE}{path}?{query}",
            headers={"Authorization": f"Bearer {self._token}", "Accept": "application/json"},
        )
        try:
            with urllib.request.urlopen(request, timeout=self._timeout) as response:
                import json

                payload = json.loads(response.read().decode("utf-8"))
        except Exception as exc:
            raise TmdbError(f"TMDB request failed: {exc}") from exc
        finally:
            self._last_call = time.monotonic()
        if not isinstance(payload, dict):
            raise TmdbError("TMDB returned an unexpected response")
        return payload

    def search_movies(self, query: str, year: int | None = None, limit: int = 8) -> list[TmdbSearchHit]:
        params: dict[str, str] = {"query": query, "include_adult": "false", "page": "1"}
        if year:
            params["year"] = str(year)
        payload = self._get("/search/movie", params)
        hits: list[TmdbSearchHit] = []
        for item in payload.get("results", [])[:limit]:
            if not isinstance(item, dict):
                continue
            hits.append(
                TmdbSearchHit(
                    tmdb_id=int(item.get("id", 0)),
                    title=str(item.get("title") or ""),
                    original_title=str(item.get("original_title") or ""),
                    release_date=item.get("release_date") or None,
                    overview=str(item.get("overview") or ""),
                    poster_path=item.get("poster_path"),
                    backdrop_path=item.get("backdrop_path"),
                    vote_average=float(item.get("vote_average") or 0.0),
                    vote_count=int(item.get("vote_count") or 0),
                )
            )
        return hits

    def movie_details(self, tmdb_id: int, cast_limit: int = 12) -> TmdbDetails:
        payload = self._get(f"/movie/{tmdb_id}")
        credits = self._get(f"/movie/{tmdb_id}/credits")
        cast: list[TmdbCastMember] = []
        for member in credits.get("cast", [])[:cast_limit]:
            if not isinstance(member, dict):
                continue
            cast.append(
                TmdbCastMember(
                    name=str(member.get("name") or ""),
                    character=str(member.get("character") or ""),
                    profile_path=member.get("profile_path"),
                    order=int(member.get("order") or 0),
                )
            )
        crew: list[TmdbCrewMember] = []
        for member in credits.get("crew", []):
            if not isinstance(member, dict):
                continue
            job = str(member.get("job") or "")
            if job in {"Director", "Writer", "Screenplay", "Producer", "Executive Producer"}:
                crew.append(TmdbCrewMember(name=str(member.get("name") or ""), job=job))
        genres = [
            str(item.get("name"))
            for item in payload.get("genres", [])
            if isinstance(item, dict) and item.get("name")
        ]
        return TmdbDetails(
            tmdb_id=int(payload.get("id", tmdb_id)),
            title=str(payload.get("title") or ""),
            original_title=str(payload.get("original_title") or ""),
            tagline=str(payload.get("tagline") or ""),
            overview=str(payload.get("overview") or ""),
            release_date=payload.get("release_date") or None,
            runtime_min=payload.get("runtime"),
            genres=genres,
            vote_average=float(payload.get("vote_average") or 0.0),
            vote_count=int(payload.get("vote_count") or 0),
            imdb_id=payload.get("imdb_id"),
            poster_path=payload.get("poster_path"),
            backdrop_path=payload.get("backdrop_path"),
            cast=cast,
            crew=crew,
        )

    def download_image(self, image_path: str, size: str, target: Path) -> Path:
        target = Path(target)
        target.parent.mkdir(parents=True, exist_ok=True)
        url = f"{TMDB_IMAGE_BASE}/{size}{image_path}"
        request = urllib.request.Request(url, headers={"Accept": "image/*"})
        try:
            with urllib.request.urlopen(request, timeout=self._timeout) as response:
                if response.status != 200:
                    raise TmdbError(f"image download failed: HTTP {response.status}")
                data = response.read()
        except TmdbError:
            raise
        except Exception as exc:
            raise TmdbError(f"image download failed: {exc}") from exc
        if len(data) < 1024:
            raise TmdbError("image download returned an empty file")
        target.write_bytes(data)
        return target


def image_url(image_path: str | None, size: str = "w500") -> str | None:
    if not image_path:
        return None
    return f"{TMDB_IMAGE_BASE}/{size}{image_path}"
