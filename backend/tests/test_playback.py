from types import SimpleNamespace

from app.api import playback as playback_api


def test_subtitle_url_maps_staging_path_to_public_media_path() -> None:
    version = SimpleNamespace(
        staging_path="/library/assets/asset-1/versions/v001/.staging",
        published_path=None,
    )
    track = SimpleNamespace(
        webvtt_path=(
            "/library/assets/asset-1/versions/v001/.staging/"
            "subtitles/subtitle-1.vtt"
        )
    )

    assert playback_api._subtitle_url("asset-1", version, track) == (
        "/media/asset-1/subtitles/subtitle-1.vtt"
    )


def test_media_family_classification_uses_codec_and_persisted_color_metadata() -> None:
    assert playback_api._media_family("h264", None, None) == "h264-sdr"
    assert playback_api._media_family("hevc", None, None) == "hevc-sdr"
    assert playback_api._media_family("hevc", "HDR", None) == "hevc-hdr10"
    assert playback_api._media_family("hevc", "HDR", "5") == "dolby-vision-p5"
    assert playback_api._media_family("hevc", "HDR", "8") == "dolby-vision-p8"


def test_playback_returns_valid_subtitles_and_ready_media_families(monkeypatch) -> None:
    asset = SimpleNamespace(
        id="asset-1",
        title="Test Movie",
        state="READY",
        master_manifest_url="/media/asset-1/master.m3u8",
        quality_badges_json="{}",
        poster_url=None,
        backdrop_url=None,
        release_year=None,
        runtime_min=None,
        synopsis=None,
    )
    version = SimpleNamespace(
        id="version-1",
        staging_path="/library/assets/asset-1/versions/v001/.staging",
        published_path=None,
    )
    tracks = [
        SimpleNamespace(
            default_track=True,
            language="en",
            label="English",
            valid=True,
            webvtt_path=(
                "/library/assets/asset-1/versions/v001/.staging/"
                "subtitles/english.vtt"
            ),
        ),
        SimpleNamespace(
            default_track=False,
            language="hi",
            label="Hindi",
            valid=True,
            webvtt_path=(
                "/library/assets/asset-1/versions/v001/.staging/"
                "subtitles/hindi.vtt"
            ),
        ),
    ]
    video_renditions = [
        SimpleNamespace(
            ready=True,
            codec="h264", width=1920,
            hdr_format=None,
            dolby_vision_profile=None,
        ),
        SimpleNamespace(
            ready=True,
            codec="hevc", width=3840,
            hdr_format="HDR",
            dolby_vision_profile=None,
        ),
        SimpleNamespace(
            ready=False,
            codec="hevc", width=3840,
            hdr_format=None,
            dolby_vision_profile=None,
        ),
    ]

    class FakeScalarResult:
        def __init__(self) -> None:
            self.calls = 0

        def scalar(self):
            self.calls += 1
            return asset if self.calls == 1 else version

    class FakeSession:
        def __init__(self) -> None:
            self.scalar_result = FakeScalarResult()

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def scalar(self, _query):
            return self.scalar_result.scalar()

        def scalars(self, query):
            class Result:
                def __iter__(self):
                    statement = str(query)
                    if "subtitle_tracks" in statement:
                        return iter(tracks)
                    return iter(video_renditions)

            return Result()

    monkeypatch.setattr(playback_api, "SessionLocal", FakeSession)

    # Playback metadata requires an asset-bound ticket (Bearer or cookie).
    import base64 as _b64
    import hashlib as _hl
    import hmac as _hmac
    import json as _json
    import time as _time

    monkeypatch.setenv("HAFFLIX_PLAYBACK_SECRET", "test-secret")
    now_ms = int(_time.time() * 1000)
    _payload = _json.dumps(
        {
            "v": 1,
            "scope": "playback",
            "assetId": "asset-1",
            "userId": "user-1",
            "iat": now_ms,
            "exp": now_ms + 3600_000,
        },
        separators=(",", ":"),
    ).encode()
    _enc = _b64.urlsafe_b64encode(_payload).decode().rstrip("=")
    _sig = _hmac.new(b"test-secret", _enc.encode(), _hl.sha256).digest()
    _ticket = f"{_enc}.{_b64.urlsafe_b64encode(_sig).decode().rstrip('=')}"

    captured_cookies: dict = {}

    class FakeURL:
        scheme = "http"

    request = SimpleNamespace(
        headers={"authorization": f"Bearer {_ticket}"},
        cookies={},
        url=FakeURL(),
    )

    class FakeResponse:
        def set_cookie(self, **kwargs):
            captured_cookies.update(kwargs)

    response = playback_api.playback("asset-1", request, FakeResponse())  # type: ignore[arg-type]

    assert captured_cookies.get("key") == "hafflix_playback"
    assert captured_cookies.get("value") == _ticket
    assert captured_cookies.get("httponly") is True
    assert captured_cookies.get("path") == "/media"

    assert response.master_manifest_url == "/media/asset-1/master.m3u8"
    assert response.title == "Test Movie"
    assert response.media_family_manifests == {
        "h264-sdr": "/media/asset-1/master.m3u8",
        "hevc-hdr10": "/media/asset-1/master.m3u8",
    }
    assert response.subtitle_urls == [
        "/media/asset-1/subtitles/english.vtt",
        "/media/asset-1/subtitles/hindi.vtt",
    ]
    assert response.iframe_index_url == "/media/assets/asset-1/iframe/index.vtt"
