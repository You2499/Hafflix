from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any


# Primary and fallback TMDB v3 API origins. api.tmdb.org is an official TMDB
# origin that avoids ISP DNS/routing blocks affecting api.themoviedb.org on
# some networks while serving the same API and valid *.tmdb.org certificate.
TMDB_API_BASES = (
    "https://api.tmdb.org/3",
    "https://api.themoviedb.org/3",
)
TMDB_API_BASE = TMDB_API_BASES[0]
TMDB_IMAGE_BASE = "https://image.tmdb.org/t/p"
RATE_MIN_INTERVAL_SECONDS = 0.3

# Remember the last reachable API base so subsequent calls skip dead hosts.
_ACTIVE_API_BASE: str | None = None

# Shared genre id -> name map (fetched once per process from /genre/movie/list).
_GENRE_MAP: dict[int, str] = {}

# Shared watch-provider region list (fetched once per process).
_PROVIDER_REGIONS: list[dict[str, Any]] = []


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
    """Minimal TMDB v3 read client (Bearer token or v3 API key auth, polite pacing)."""

    def __init__(
        self,
        read_token: str | None = None,
        timeout_seconds: float = 8.0,
        api_key: str | None = None,
    ):
        token = (read_token or "").strip() or None
        key = (api_key or "").strip() or None
        if token and not key and re.fullmatch(r"[0-9a-fA-F]{32}", token):
            key = token
            token = None
        if not token and not key:
            raise TmdbNotConfigured("TMDB read token or API key is not configured")
        self._token = token
        self._api_key = key
        self._timeout = timeout_seconds
        self._last_call = 0.0

    @classmethod
    def from_settings(cls, settings_obj: Any, timeout_seconds: float = 8.0) -> TmdbClient:
        return cls(
            read_token=getattr(settings_obj, "tmdb_read_token", None),
            timeout_seconds=timeout_seconds,
            api_key=getattr(settings_obj, "tmdb_api_key", None),
        )

    def _ordered_bases(self) -> list[str]:
        if _ACTIVE_API_BASE and _ACTIVE_API_BASE in TMDB_API_BASES:
            return [_ACTIVE_API_BASE, *[b for b in TMDB_API_BASES if b != _ACTIVE_API_BASE]]
        return list(TMDB_API_BASES)

    def _build_request(self, base: str, path: str, params: dict[str, str] | None, use_api_key: bool) -> urllib.request.Request:
        query_params = {"language": "en-US", **(params or {})}
        if use_api_key and self._api_key:
            query_params["api_key"] = self._api_key
        query = urllib.parse.urlencode(query_params)
        headers = {"Accept": "application/json"}
        if not use_api_key and self._token:
            headers["Authorization"] = f"Bearer {self._token}"
        return urllib.request.Request(f"{base}{path}?{query}", headers=headers)

    def _get(self, path: str, params: dict[str, str] | None = None) -> dict:
        global _ACTIVE_API_BASE
        now = time.monotonic()
        wait = RATE_MIN_INTERVAL_SECONDS - (now - self._last_call)
        if wait > 0:
            time.sleep(wait)

        use_api_key = not bool(self._token)
        payload = None
        last_exc: Exception | None = None
        bases = self._ordered_bases()

        for base in bases:
            for attempt in range(2):
                request = self._build_request(base, path, params, use_api_key=use_api_key)
                try:
                    with urllib.request.urlopen(request, timeout=self._timeout) as response:
                        payload = json.loads(response.read().decode("utf-8"))
                        _ACTIVE_API_BASE = base
                        break
                except urllib.error.HTTPError as exc:
                    last_exc = exc
                    if exc.code in (401, 403) and not use_api_key and self._api_key:
                        use_api_key = True
                        continue
                    if 400 <= exc.code < 500 and exc.code != 429:
                        raise TmdbError(f"TMDB request failed: HTTP {exc.code}") from exc
                    if attempt == 0:
                        time.sleep(0.5)
                        continue
                except Exception as exc:
                    last_exc = exc
                    # Connection/timeout errors usually mean the host is blocked or unreachable;
                    # fail over immediately to the next TMDB base origin instead of stalling.
                    break
                finally:
                    self._last_call = time.monotonic()
            if payload is not None:
                break

        if payload is None:
            raise TmdbError(f"TMDB request failed: {last_exc}") from last_exc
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

    def person_movie_credits(self, person_id: int) -> dict[str, Any]:
        """Fetch movie credits for a person from TMDB with in-memory caching."""
        if not hasattr(self, "_person_credits_cache"):
            self._person_credits_cache: dict[int, dict[str, Any]] = {}
        if person_id in self._person_credits_cache:
            return self._person_credits_cache[person_id]
        try:
            payload = self._get(f"/person/{person_id}/movie_credits")
            self._person_credits_cache[person_id] = payload
            return payload
        except Exception:
            return {}

    def genre_map(self) -> dict[int, str]:
        """TMDB movie genre id -> name (cached per process)."""
        global _GENRE_MAP
        if not _GENRE_MAP:
            try:
                payload = self._get("/genre/movie/list")
            except Exception:
                return {}
            for item in payload.get("genres", []):
                if isinstance(item, dict) and item.get("id") and item.get("name"):
                    try:
                        _GENRE_MAP[int(item["id"])] = str(item["name"])
                    except (TypeError, ValueError):
                        continue
        return dict(_GENRE_MAP)

    @staticmethod
    def _mini_hit(item: dict[str, Any]) -> dict[str, Any]:
        """Normalize a recommendations/discover payload item (both shapes)."""
        if not isinstance(item, dict):
            return {}
        try:
            tmdb_id = int(item.get("id", 0))
        except (TypeError, ValueError):
            return {}
        if tmdb_id <= 0:
            return {}
        genre_ids: list[int] = []
        for g in item.get("genre_ids", []) or []:
            try:
                genre_ids.append(int(g))
            except (TypeError, ValueError):
                continue
        return {
            "tmdb_id": tmdb_id,
            "title": str(item.get("title") or ""),
            "release_date": item.get("release_date") or None,
            "overview": str(item.get("overview") or ""),
            "poster_path": item.get("poster_path"),
            "backdrop_path": item.get("backdrop_path"),
            "vote_average": float(item.get("vote_average") or 0.0),
            "vote_count": int(item.get("vote_count") or 0),
            "genre_ids": genre_ids,
        }

    def recommendations(self, tmdb_id: int, limit: int = 6) -> list[dict[str, Any]]:
        """Titles TMDB itself recommends for a catalog title ('viewers of X').

        Falls back to the similar-titles endpoint when recommendations are empty.
        """
        items: list[dict[str, Any]] = []
        for path in (f"/movie/{tmdb_id}/recommendations", f"/movie/{tmdb_id}/similar"):
            try:
                payload = self._get(path)
            except Exception:
                continue
            for item in payload.get("results", [])[:limit]:
                hit = self._mini_hit(item)
                if hit:
                    items.append(hit)
            if items:
                break
        return items[:limit]

    def discover_by_genres(
        self,
        genre_ids: list[int],
        limit: int = 6,
        min_votes: int = 50,
    ) -> list[dict[str, Any]]:
        """Popular, proven titles in the given TMDB genres (broad OR semantics
        are achieved by calling once per genre id)."""
        if not genre_ids:
            return []
        try:
            payload = self._get(
                "/discover/movie",
                {
                    "with_genres": ",".join(str(g) for g in genre_ids),
                    "sort_by": "popularity.desc",
                    "vote_count.gte": str(min_votes),
                    "include_adult": "false",
                    "page": "1",
                },
            )
        except Exception:
            return []
        items: list[dict[str, Any]] = []
        for item in payload.get("results", [])[:limit]:
            hit = self._mini_hit(item)
            if hit:
                items.append(hit)
        return items

    # Exploration strata: calendar facts + genre families (resolved to ids
    # live via genre_map, never hardcoded). The deck must span decades, not
    # just this week's trending page.
    TUNER_DECADES: list[tuple[str, str, str]] = [
        ("70s", "1970-01-01", "1979-12-31"),
        ("80s", "1980-01-01", "1989-12-31"),
        ("90s", "1990-01-01", "1999-12-31"),
        ("00s", "2000-01-01", "2009-12-31"),
        ("10s", "2010-01-01", "2019-12-31"),
        ("20s", "2020-01-01", "2029-12-31"),
    ]
    TUNER_GENRE_FAMILIES: list[tuple[str, list[str]]] = [
        ("Action & Adventure", ["Action", "Adventure"]),
        ("Comedy & Romance", ["Comedy", "Romance"]),
        ("Drama & History", ["Drama", "History", "War", "Western"]),
        ("Crime & Thrills", ["Crime", "Thriller", "Mystery", "Horror"]),
        ("Worlds Beyond", ["Science Fiction", "Fantasy", "Animation", "Family"]),
        ("Real & Musical", ["Documentary", "Music", "TV Movie"]),
    ]
    # Vote bands rotate so mid/low-rated titles appear, not just acclaimed.
    TUNER_VOTE_BANDS: list[float] = [7.0, 5.5, 0.0]

    def discover_stratum(
        self,
        genre_names: list[str],
        date_gte: str,
        date_lte: str,
        vote_avg_gte: float = 0.0,
        min_votes: int = 25,
        limit: int = 4,
        page: int = 1,
    ) -> list[dict[str, Any]]:
        """One exploration stratum: genre family × decade × vote band.

        Sorted by vote_average (quality within the stratum), never popularity —
        the point is coverage, not charts.
        """
        id_by_name = {name.lower(): gid for gid, name in self.genre_map().items()}
        gids = [str(id_by_name[g.lower()]) for g in genre_names if g.lower() in id_by_name]
        if not gids:
            return []
        try:
            payload = self._get(
                "/discover/movie",
                {
                    "with_genres": "|".join(gids),
                    "primary_release_date.gte": date_gte,
                    "primary_release_date.lte": date_lte,
                    "vote_average.gte": str(vote_avg_gte),
                    "vote_count.gte": str(min_votes),
                    "sort_by": "vote_average.desc",
                    "include_adult": "false",
                    "page": str(max(1, min(500, page))),
                },
            )
        except Exception:
            return []
        items: list[dict[str, Any]] = []
        for item in payload.get("results", [])[:limit]:
            hit = self._mini_hit(item)
            if hit:
                items.append(hit)
        return items

    def tuner_title(self, tmdb_id: int) -> dict[str, Any]:
        """/movie/{id} with watch/providers appended — one call per Tuner card.

        Returns {} on any failure so cards degrade to discover metadata.
        """
        try:
            payload = self._get(f"/movie/{tmdb_id}", {"append_to_response": "watch/providers"})
        except Exception:
            return {}
        return payload if isinstance(payload, dict) else {}

    TUNER_APPEND = "credits,keywords,release_dates,videos,images,reviews,similar,recommendations,external_ids,watch/providers"

    def tuner_enriched(self, tmdb_id: int) -> dict[str, Any]:
        """Supercharged /movie/{id} for Tuner embeddings — one call, all atoms.

        Appends credits + keywords + certifications + videos + images +
        reviews + similar + recommendations + external_ids + providers so the
        embedding doc is built from TMDB to its full extent (no audio/video/
        subtitle truth exists for unowned titles). {} on failure.
        """
        try:
            payload = self._get(f"/movie/{tmdb_id}", {"append_to_response": self.TUNER_APPEND})
        except Exception:
            return {}
        return payload if isinstance(payload, dict) else {}

    def watch_providers(self, tmdb_id: int) -> dict[str, Any]:
        """Raw /movie/{id}/watch/providers payload (region-keyed, JustWatch).

        Returns {} on any failure so Tuner cards degrade to metadata-only.
        """
        try:
            payload = self._get(f"/movie/{tmdb_id}/watch/providers")
        except Exception:
            return {}
        return payload if isinstance(payload, dict) else {}

    def watch_provider_regions(self) -> list[dict[str, Any]]:
        """All watch-provider regions (cached per process)."""
        global _PROVIDER_REGIONS
        if not _PROVIDER_REGIONS:
            try:
                payload = self._get("/watch/providers/regions")
            except Exception:
                return []
            items = payload.get("results", []) if isinstance(payload, dict) else []
            cleaned: list[dict[str, Any]] = []
            for item in items:
                if isinstance(item, dict) and item.get("iso_3166_1"):
                    cleaned.append(
                        {
                            "iso_3166_1": str(item.get("iso_3166_1")),
                            "english_name": str(item.get("english_name") or item.get("iso_3166_1")),
                            "native_name": str(item.get("native_name") or ""),
                        }
                    )
            _PROVIDER_REGIONS = cleaned
        return list(_PROVIDER_REGIONS)

    def watch_providers_movie_list(self, watch_region: str | None = None) -> list[dict[str, Any]]:
        """Provider catalog for movies, optionally filtered by region."""
        params: dict[str, str] = {}
        if watch_region:
            params["watch_region"] = watch_region
        try:
            payload = self._get("/watch/providers/movie", params or None)
        except Exception:
            return []
        items = payload.get("results", []) if isinstance(payload, dict) else []
        out: list[dict[str, Any]] = []
        for item in items:
            if not isinstance(item, dict):
                continue
            out.append(
                {
                    "provider_id": item.get("provider_id"),
                    "provider_name": item.get("provider_name"),
                    "logo_path": item.get("logo_path"),
                    "display_priority": item.get("display_priority"),
                }
            )
        return out

    # Tuner feed sources: path + extra params. No watch-region/monetization
    # filter — breadth over availability. Adult content always excluded.
    _TUNER_FEED_SOURCES: dict[str, tuple[str, dict[str, str]]] = {
        "trending": ("/trending/movie/week", {}),
        "popular": ("/movie/popular", {}),
        "top_rated": ("/movie/top_rated", {}),
        "now_playing": ("/movie/now_playing", {}),
        "upcoming": ("/movie/upcoming", {}),
        "acclaimed": (
            "/discover/movie",
            {"sort_by": "vote_count.desc", "include_adult": "false"},
        ),
    }

    def tuner_feed_source(self, source: str, page: int = 1) -> list[dict[str, Any]]:
        """One page (20) of a TMDB list for the Tuner deck. [] on failure/unknown."""
        spec = self._TUNER_FEED_SOURCES.get(source)
        if not spec:
            return []
        path, extra = spec
        try:
            payload = self._get(path, {**extra, "page": str(max(1, min(500, page)))})
        except Exception:
            return []
        items: list[dict[str, Any]] = []
        for item in payload.get("results", []) or []:
            if isinstance(item, dict) and item.get("adult"):
                continue
            hit = self._mini_hit(item)
            if hit:
                items.append(hit)
        return items

    def get_talent_dossier(
        self,
        tmdb_id: int,
        dialogue_keywords: list[str] | None = None,
        cast_limit: int = 8,
        dialogue_text: str | None = None,
        is_documentary: bool = False,
    ) -> dict[str, Any]:
        """Build an enriched talent and pedigree dossier for a title from TMDB.

        Fetches the director's and top cast members' historic career highlights
        (sorted by worldwide audience vote count and recognition) to empower
        editorial spotlight chip generation with genuine cinematic pedigree.

        A cast member is flagged dialogue-prominent only when their surname
        (or full name) is genuinely spoken repeatedly (>= 3 mentions in the
        distilled screenplay text). A single keyword-list hit (e.g. the word
        "John" matching John Snorri once) must never outrank a landmark
        subject like Nirmal Purja with a real known_for credit.
        """
        try:
            credits = self._get(f"/movie/{tmdb_id}/credits")
        except Exception:
            return {"directors": [], "cast": []}

        import concurrent.futures

        raw_cast = credits.get("cast", [])[:12]
        # Pre-fetch person credits concurrently
        person_ids: list[int] = []
        for crew_member in credits.get("crew", []):
            if isinstance(crew_member, dict) and crew_member.get("job") == "Director":
                d_id = crew_member.get("id")
                if d_id and d_id not in person_ids:
                    person_ids.append(d_id)
        for cast_member in raw_cast:
            if isinstance(cast_member, dict):
                c_id = cast_member.get("id")
                if c_id and c_id not in person_ids:
                    person_ids.append(c_id)

        if person_ids:
            with concurrent.futures.ThreadPoolExecutor(max_workers=min(8, len(person_ids))) as executor:
                list(executor.map(self.person_movie_credits, person_ids))

        directors_data = []
        for crew_member in credits.get("crew", []):
            if isinstance(crew_member, dict) and crew_member.get("job") == "Director":
                d_id = crew_member.get("id")
                d_name = str(crew_member.get("name") or "").strip()
                d_pop = float(crew_member.get("popularity") or 0.0)
                known_for: list[str] = []
                if d_id:
                    d_credits = self.person_movie_credits(d_id)
                    directed = [
                        m
                        for m in d_credits.get("crew", [])
                        if isinstance(m, dict) and m.get("job") == "Director" and m.get("id") != tmdb_id
                    ]
                    directed_sorted = sorted(
                        directed,
                        key=lambda x: int(x.get("vote_count") or 0),
                        reverse=True,
                    )
                    for m in directed_sorted[:3]:
                        t = str(m.get("title") or "").strip()
                        vc = int(m.get("vote_count") or 0)
                        if t and vc >= 50:
                            known_for.append(t)
                directors_data.append({
                    "name": d_name,
                    "popularity": round(d_pop, 2),
                    "known_for": known_for,
                })

        cast_data = []
        dialogue_lower = [k.lower() for k in (dialogue_keywords or [])]
        dialogue_blob = (dialogue_text or "").lower()
        for cast_member in raw_cast:
            if not isinstance(cast_member, dict):
                continue
            c_id = cast_member.get("id")
            c_name = str(cast_member.get("name") or "").strip()
            c_char = str(cast_member.get("character") or "").strip()
            c_pop = float(cast_member.get("popularity") or 0.0)
            c_order = int(cast_member.get("order") or 0)
            known_for = []
            if c_id:
                p_credits = self.person_movie_credits(c_id)
                starred = [
                    m
                    for m in p_credits.get("cast", [])
                    if isinstance(m, dict) and m.get("id") != tmdb_id
                ]
                starred_sorted = sorted(
                    starred,
                    key=lambda x: int(x.get("vote_count") or 0),
                    reverse=True,
                )
                for m in starred_sorted[:3]:
                    t = str(m.get("title") or "").strip()
                    vc = int(m.get("vote_count") or 0)
                    if t and vc >= 100:
                        known_for.append(t)

            is_dialogue_prominent = False
            if c_name:
                name_parts = [p for p in re.split(r"\s+", c_name.lower()) if len(p) > 3]
                if dialogue_blob:
                    mentions = 0
                    for part in {c_name.lower(), *name_parts}:
                        mentions += len(re.findall(r"\b" + re.escape(part) + r"\b", dialogue_blob))
                    # Repeated spoken mentions: the subject is talked about on screen.
                    is_dialogue_prominent = mentions >= 3
                else:
                    # Keyword-only fallback (no screenplay text available):
                    # require a full name-part hit, same as before.
                    is_dialogue_prominent = any(
                        part.lower() in dialogue_lower
                        for part in c_name.split()
                        if len(part) > 3
                    )

            cast_data.append({
                "name": c_name,
                "character": c_char,
                "order": c_order,
                "popularity": round(c_pop, 2),
                "known_for": known_for,
                "dialogue_prominent": is_dialogue_prominent,
            })

        def _cast_rank(c: dict[str, Any]) -> float:
            score = max(0, 15 - c["order"]) * 2.0
            score += min(c["popularity"], 20.0) * 1.5
            if c["known_for"]:
                score += 15.0
            if c["dialogue_prominent"]:
                score += 10.0
            if is_documentary and c["known_for"]:
                # Documentaries sell on their real-world subject's fame: a
                # landmark credit (e.g. Nirmal Purja's '14 Peaks') outranks a
                # single-mention interviewee, whatever the billing order.
                score += 12.0
            return score

        cast_ranked = sorted(cast_data, key=_cast_rank, reverse=True)
        return {
            "directors": directors_data,
            "cast": cast_ranked[:cast_limit],
        }


def image_url(image_path: str | None, size: str = "w500") -> str | None:
    if not image_path:
        return None
    return f"{TMDB_IMAGE_BASE}/{size}{image_path}"
