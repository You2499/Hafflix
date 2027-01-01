"""Exercise the shipped player against isolated, authenticated staged media."""
from __future__ import annotations

import logging
import platform
import secrets
import subprocess
from contextlib import contextmanager
from pathlib import Path
from typing import Sequence
from urllib.parse import urlsplit

from fastapi import FastAPI, Request, Response
from fastapi.testclient import TestClient

from app.api.media import published_response
from app.package.hls import playlist_attributes
from app.qc.playback import PlaybackQualificationEvidence
from app.security.playback import TICKET_COOKIE_NAME, request_ticket

logger = logging.getLogger(__name__)
_FRONTEND = Path(__file__).resolve().parents[3] / "frontend"
_ORIGIN = "http://127.0.0.1"


def _bundle() -> str:
    result = subprocess.run(
        ["node_modules/.bin/esbuild", "core/playback/qualification.ts", "--bundle",
         "--platform=browser", "--minify", "--global-name=Qualification"],
        cwd=_FRONTEND, check=True, text=True, capture_output=True, timeout=15,
    )
    return result.stdout


@contextmanager
def qualification_session(staged_dir: Path):
    """No public route or listening socket. The temporary credential dies with this session."""
    from playwright.sync_api import sync_playwright

    bundle = _bundle()
    token = secrets.token_urlsafe(32)
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    @app.get("/media/qc/{file_path:path}")
    def media(file_path: str, request: Request) -> Response:
        if not secrets.compare_digest(request_ticket(request) or "", token):
            return Response(status_code=401)
        return published_response(staged_dir, file_path, request, pinned=True)

    with TestClient(app) as client, sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            channel="chrome", headless=True,
            args=["--disable-background-networking", "--autoplay-policy=no-user-gesture-required"],
            timeout=20000,
        )
        try:
            def check(family: str, subtitles: Sequence[str] = ()) -> PlaybackQualificationEvidence:
                name = f"master-{family}.m3u8"
                if not (staged_dir / name).is_file():
                    raise RuntimeError(f"Missing requested family master {name}")
                # The expected raster comes from the full family master, before
                # browser filtering can silently remove the most demanding level.
                sizes = [
                    tuple(map(int, playlist_attributes(line)["RESOLUTION"].split("x")))
                    for line in (staged_dir / name).read_text().splitlines()
                    if line.startswith("#EXT-X-STREAM-INF:")
                ]
                width, height = max(sizes, key=lambda size: size[0] * size[1])
                page = browser.new_page(service_workers="block")
                try:
                    media_info: dict[str, str] = {}
                    cdp = page.context.new_cdp_session(page)
                    cdp.on("Media.playerPropertiesChanged", lambda event: media_info.update(
                        (item["name"], item["value"]) for item in event["properties"]
                    ))
                    cdp.send("Media.enable")
                    page.context.add_cookies([{"name": TICKET_COOKIE_NAME, "value": token, "url": _ORIGIN}])

                    def dispatch(route):
                        request = route.request
                        url = urlsplit(request.url)
                        if url.netloc != "127.0.0.1" or url.scheme != "http":
                            return route.abort()
                        if url.path == "/":
                            return route.fulfill(content_type="text/html", body="<video muted playsinline></video>")
                        headers = {k: v for k, v in request.all_headers().items()
                                   if k in ("authorization", "x-playback-ticket", "cookie", "range", "accept")}
                        result = client.get(url.path, headers=headers)
                        route.fulfill(status=result.status_code, headers=dict(result.headers), body=result.content)

                    page.route("**/*", dispatch)
                    page.goto(_ORIGIN, timeout=5000)
                    page.add_script_tag(content=bundle)
                    page.evaluate("options => { window.check = Qualification.qualify(options); }", {
                        "width": width, "height": height, "family": family, "manifest": f"/media/qc/{name}",
                        "ticket": token, "subtitles": [f"/media/qc/{x}" for x in subtitles],
                    })
                    page.wait_for_function("() => window.qcDone === true", timeout=22000)
                    result = page.evaluate("() => window.check")
                    decoder = media_info.get("kVideoDecoderName", "unknown")
                    hardware = media_info.get("kIsPlatformVideoDecoder", "").lower() == "true" or "VideoToolbox" in decoder
                    top = (result.get("width"), result.get("height")) == (width, height)
                    passed = top and hardware and all(
                        result.get(k) is True
                        for k in ("manifest", "frame", "audio", "subtitles", "sustained")
                    )
                    if not passed:
                        logger.error("Playback failed for %s: %s, decoder %s (hardware %s)", family, result, decoder, hardware)
                    return PlaybackQualificationEvidence(
                        f"chrome-{browser.version}", platform.system().lower(), family,
                        bool(result.get("manifest")), bool(result.get("frame")),
                        bool(result.get("audio")), bool(result.get("subtitles")), passed,
                        decoder=decoder, hardware=hardware, displayed_width=result.get("width", 0),
                        displayed_height=result.get("height", 0), top_resolution=top,
                        sustained=bool(result.get("sustained")),
                    )
                finally:
                    page.close()
            yield check
        finally:
            browser.close()


def run_headless_browser_qualification(
    staged_dir: Path, capability_family: str, subtitle_names: Sequence[str] = (),
) -> PlaybackQualificationEvidence:
    try:
        if (staged_dir / f"master-{capability_family}.m3u8").is_file():
            with qualification_session(staged_dir) as check:
                return check(capability_family, subtitle_names)
    except Exception:
        logger.exception("Playback qualification failed")
    return PlaybackQualificationEvidence(
        "chrome-error", platform.system().lower(), capability_family,
        False, False, False, False, False,
    )
