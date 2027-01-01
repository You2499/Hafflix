from __future__ import annotations

from pathlib import Path
from urllib.parse import unquote, urlparse

from app.package.bandwidth import measure_variant_bitrates
from app.package.hls import measured_codecs, playlist_attributes
from app.qc.media import probe_transfer, validate_asset_media

# Declared color range -> bitstream transfer tags that satisfy it.
# Anything else (notably smpte2084 on an SDR variant) fails the publish:
# a mislabeled file decodes through the wrong EOTF on VUI-respecting
# players (dark Firefox on PQ-tagged "SDR" AVC was the incident).
_RANGE_TRANSFERS: dict[str | None, set[str]] = {
    None: {"bt709", "bt470m", "bt470bg", "smpte170m"},
    "SDR": {"bt709", "bt470m", "bt470bg", "smpte170m"},
    "PQ": {"smpte2084"},
    "HLG": {"arib-std-b67"},
}

def _uri_is_local(uri: str) -> bool:
    parsed = urlparse(uri)
    return not parsed.scheme and not parsed.netloc and not uri.startswith("/")


def _resolve_reference(base: Path, uri: str) -> Path | None:
    if not _uri_is_local(uri):
        return None
    path = (base / unquote(uri.split("?", 1)[0])).resolve()
    try:
        path.relative_to(base.resolve())
    except ValueError:
        return None
    return path


def _read_playlist(path: Path) -> tuple[list[str], tuple[str, ...]]:
    try:
        text = path.read_text(encoding="utf-8-sig")
    except OSError as exc:
        return [], (f"playlist read failed for {path.name}: {exc}",)
    return [line.strip() for line in text.splitlines() if line.strip()], ()


def _validate_media_playlist(path: Path) -> tuple[str, ...]:
    lines, errors = _read_playlist(path)
    if errors:
        return errors
    if not lines or lines[0] != "#EXTM3U":
        return (f"media playlist {path.name} is missing EXTM3U header",)

    errors = []
    version = [line for line in lines if line.startswith("#EXT-X-VERSION:")]
    if not version:
        errors.append(f"media playlist {path.name} is missing HLS version")
    target_duration_lines = [
        line for line in lines if line.startswith("#EXT-X-TARGETDURATION:")
    ]
    if not target_duration_lines:
        errors.append(f"media playlist {path.name} is missing target duration")
    else:
        try:
            target_duration = int(target_duration_lines[0].split(":", 1)[1])
            if target_duration <= 0:
                errors.append(f"media playlist {path.name} has invalid target duration")
        except ValueError:
            errors.append(f"media playlist {path.name} has invalid target duration")

    if "#EXT-X-ENDLIST" not in lines:
        errors.append(f"media playlist {path.name} is not a static playlist")

    segment_paths: list[Path] = []
    pending_duration: float | None = None
    max_segment_duration = 0.0
    for line in lines:
        if line.startswith("#EXT-X-MAP:"):
            uri = playlist_attributes(line).get("URI")
            if not uri:
                errors.append(f"media playlist {path.name} has EXT-X-MAP without URI")
                continue
            init_path = _resolve_reference(path.parent, uri)
            if init_path is None or not init_path.is_file():
                errors.append(
                    f"media playlist {path.name} references missing init segment: {uri}"
                )
        elif line.startswith("#EXTINF:"):
            try:
                pending_duration = float(line.split(":", 1)[1].split(",", 1)[0])
                if pending_duration <= 0:
                    errors.append(
                        f"media playlist {path.name} has non-positive segment duration"
                    )
                max_segment_duration = max(max_segment_duration, pending_duration)
            except ValueError:
                pending_duration = None
                errors.append(f"media playlist {path.name} has invalid EXTINF duration")
        elif pending_duration is not None and not line.startswith("#"):
            segment_path = _resolve_reference(path.parent, line)
            if segment_path is None or not segment_path.is_file():
                errors.append(
                    f"media playlist {path.name} references missing segment: {line}"
                )
            else:
                segment_paths.append(segment_path)
            pending_duration = None

    if pending_duration is not None:
        errors.append(f"media playlist {path.name} has EXTINF without a following URI")

    if not segment_paths:
        errors.append(f"media playlist {path.name} contains no media segments")

    if target_duration_lines and pending_duration is None:
        try:
            target_duration = int(target_duration_lines[0].split(":", 1)[1])
            if max_segment_duration > target_duration + 1e-6:
                errors.append(
                    f"media playlist {path.name} has segment longer than target duration"
                )
        except ValueError:
            pass
    return tuple(errors)


def _variant_family(codecs: str, video_range: str | None, supplemental: str | None) -> str:
    lower_codecs = codecs.lower()
    if (supplemental and supplemental.lower().startswith("dvh1.")) or lower_codecs.startswith("dvh1."):
        return "dolby-vision"
    if lower_codecs.startswith("av01."):
        return "av1-hdr10" if video_range in ("PQ", "HLG") else "av1-sdr"
    if video_range == "PQ":
        return "hevc-hdr10"
    if video_range == "HLG":
        return "hevc-hlg"
    if lower_codecs.startswith("avc1."):
        return "h264-sdr"
    if lower_codecs.startswith("hvc1."):
        return "hevc-sdr"
    return "unknown"


def validate_hls_master(path: Path, *, inspect_asset: bool = True) -> tuple[bool, tuple[str, ...]]:
    if not path.is_file():
        return False, ("HLS master manifest is missing",)
    try:
        text = path.read_text(encoding="utf-8-sig")
    except OSError as exc:
        return False, (f"manifest read failed: {exc}",)

    lines = [line.strip() for line in text.splitlines() if line.strip()]
    errors: list[str] = []
    if not lines or lines[0] != "#EXTM3U":
        errors.append("manifest is missing EXTM3U header")
    version_lines = [line for line in lines if line.startswith("#EXT-X-VERSION:")]
    if not version_lines:
        errors.append("manifest is missing HLS version")

    audio_uris: list[str] = []
    rates_by_group: dict[str, list[tuple[int, int]]] = {}
    audio_groups: set[str] = set()
    for line in lines:
        if not line.startswith("#EXT-X-MEDIA:"):
            continue
        attrs = playlist_attributes(line)
        if attrs.get("TYPE") != "AUDIO":
            continue
        group_id = attrs.get("GROUP-ID")
        uri = attrs.get("URI")
        required = (
            group_id,
            attrs.get("NAME"),
            attrs.get("LANGUAGE"),
            attrs.get("CODECS"),
            uri,
        )
        if not all(required):
            errors.append("audio group is missing required attributes")
            continue
        audio_groups.add(group_id)
        audio_uris.append(uri)
        audio_path = _resolve_reference(path.parent, uri)
        if audio_path and audio_path.parent.parent == path.parent / "package":
            rates = measure_variant_bitrates(audio_path.parent.parent, audio_path.parent.name)
            if not rates:
                errors.append(f"Unreadable audio bandwidth for {uri}")
            else:
                rates_by_group.setdefault(group_id, []).append(rates)

    variant_indices = [
        index for index, line in enumerate(lines) if line.startswith("#EXT-X-STREAM-INF:")
    ]
    if not variant_indices:
        errors.append("manifest has no video variants")

    variant_families: list[str] = []
    variant_uris: list[str] = []
    variant_ranges: dict[str, str | None] = {}
    previous_peaks: dict[str, tuple[str, int]] = {}
    for index in variant_indices:
        attrs = playlist_attributes(lines[index])
        uri = (
            lines[index + 1]
            if index + 1 < len(lines) and not lines[index + 1].startswith("#")
            else None
        )
        bandwidth = attrs.get("BANDWIDTH")
        average = attrs.get("AVERAGE-BANDWIDTH")
        resolution = attrs.get("RESOLUTION")
        frame_rate = attrs.get("FRAME-RATE")
        codecs = attrs.get("CODECS")
        video_range = attrs.get("VIDEO-RANGE")
        supplemental = attrs.get("SUPPLEMENTAL-CODECS")
        audio_group = attrs.get("AUDIO")

        if not uri:
            errors.append("manifest has a variant without a URI")
            continue
        variant_uris.append(uri)
        variant_ranges[uri] = video_range
        if not bandwidth or not average or not resolution or not frame_rate or not codecs:
            errors.append(
                f"variant {uri} is missing required bandwidth, resolution, frame rate, or CODECS"
            )
        try:
            if int(bandwidth or 0) <= 0 or int(average or 0) <= 0:
                raise ValueError
            peak_value = int(bandwidth or 0)
            average_value = int(average or 0)
            if average_value > peak_value:
                errors.append(
                    f"variant {uri} has AVERAGE-BANDWIDTH above peak BANDWIDTH"
                )
            elif uri.startswith("package/"):
                media = _resolve_reference(path.parent, uri)
                if media and media.parent.parent == path.parent / "package":
                    try:
                        actual = measured_codecs(media.parent / "init.mp4")
                        if (codecs or "").split(",")[0].lower() != actual.lower():
                            errors.append(f"{uri} CODECS mismatch, expected {actual}")
                    except ValueError as exc:
                        errors.append(str(exc))
                    rates = measure_variant_bitrates(media.parent.parent, media.parent.name)
                    if rates is None:
                        errors.append(f"Unreadable video bandwidth for {uri}")
                    else:
                        for i, declared in enumerate((peak_value, average_value)):
                            actual_rate = rates[i] + max(
                                (r[i] for r in rates_by_group.get(audio_group or "", ())), default=0,
                            )
                            if abs(declared - actual_rate) > 1:
                                errors.append(f"{uri} bandwidth mismatch {declared} vs {actual_rate}")
            elif uri:
                key = _variant_family(codecs or "", video_range, supplemental)
                previous = previous_peaks.get(key)
                if previous and peak_value <= previous[1]:
                    errors.append(
                        f"variant {uri} bandwidth {peak_value} must exceed "
                        f"{previous[0]} bandwidth {previous[1]} within {key}"
                    )
                previous_peaks[key] = (uri, peak_value)
        except ValueError:
            errors.append(f"variant {uri} has invalid bandwidth values")
        try:
            width, height = resolution.split("x", 1)
            if int(width) <= 0 or int(height) <= 0:
                raise ValueError
        except (ValueError, AttributeError):
            errors.append(f"variant {uri} has invalid RESOLUTION")
        try:
            if float(frame_rate or 0) <= 0:
                raise ValueError
        except ValueError:
            errors.append(f"variant {uri} has invalid FRAME-RATE")
        if video_range not in {None, "SDR", "HLG", "PQ"}:
            errors.append(f"variant {uri} has unsupported VIDEO-RANGE")
        if audio_group and audio_group not in audio_groups:
            errors.append(f"variant {uri} references missing audio group: {audio_group}")

        family = _variant_family(codecs or "", video_range, supplemental)
        variant_families.append(family)
        if family == "dolby-vision":
            if not (codecs or "").lower().startswith("hvc1."):
                errors.append(f"Dolby Vision variant {uri} lacks an HEVC base CODECS value")
            if video_range != "PQ":
                errors.append(f"Dolby Vision variant {uri} must signal PQ video range")
        elif family in {"hevc-hdr10", "hevc-hlg"} and not (codecs or "").lower().startswith("hvc1."):
            errors.append(f"{family.upper()} variant {uri} must use HEVC CODECS")
        elif family in {"av1-hdr10", "av1-sdr"} and not (codecs or "").lower().startswith("av01."):
            errors.append(f"{family.upper()} variant {uri} must use AV1 CODECS")
        elif family == "h264-sdr" and video_range not in {None, "SDR"}:
            errors.append(f"H.264 SDR variant {uri} has non-SDR video range")

    iframe_uris = [
        playlist_attributes(line).get("URI")
        for line in lines
        if line.startswith("#EXT-X-I-FRAME-STREAM-INF:")
    ]
    references = [*variant_uris, *audio_uris, *(uri for uri in iframe_uris if uri)]
    for uri in references:
        resolved = _resolve_reference(path.parent, uri)
        if resolved is None or not resolved.is_file():
            errors.append(f"manifest references missing playlist: {uri}")
            continue
        if resolved.suffix.lower() != ".m3u8":
            errors.append(f"manifest URI is not a media playlist: {uri}")
            continue
        errors.extend(_validate_media_playlist(resolved))

    # The combined master checks the entire package once.
    if not inspect_asset:
        return not errors, tuple(dict.fromkeys(errors))

    # Color-truth gate: the packaged file's transfer tag must satisfy the
    # declared VIDEO-RANGE. Catches encoder tag propagation (PQ VUI stamped
    # on tone-mapped SDR) that manifest-syntax checks cannot see. Unreadable
    # inits are skipped here (missing/corrupt inits already fail playlist
    # validation); a readable-but-wrong tag always fails.
    for uri, declared_range in variant_ranges.items():
        resolved = _resolve_reference(path.parent, uri)
        if resolved is None or not resolved.is_file():
            continue
        init_path = resolved.parent / "init.mp4"
        if not init_path.is_file():
            continue
        transfer = probe_transfer(init_path)
        if transfer is None:
            continue
        allowed = _RANGE_TRANSFERS.get(declared_range, _RANGE_TRANSFERS["SDR"])
        if transfer not in allowed:
            errors.append(
                f"variant {uri} declares VIDEO-RANGE={declared_range or 'SDR'} "
                f"but file signals transfer={transfer}"
            )

    asset_dirs = ("video", "audio", "package", "trickplay", "subtitles")
    if any((path.parent / directory).is_dir() for directory in asset_dirs):
        asset_result = validate_asset_media(path.parent)
        errors.extend(asset_result.failures)

    if variant_families and any(family == "unknown" for family in variant_families):
        errors.append("manifest contains an unsupported video capability family")

    # Timeline alignment gate: ZERO TOLERANCE (one-frame epsilon 0.05s).
    # Any measured A/V spread above auto-heals tails or blocks publish.
    # No amber, no warnings-shipped — fixed or failed.
    try:
        from app.package.alignment import validate_timeline_alignment

        aligned, alignment_failures = validate_timeline_alignment(path.parent / "package")
        if not aligned:
            errors.extend(alignment_failures)
    except Exception as exc:
        errors.append(f"timeline alignment check errored: {exc}")
    return not errors, tuple(dict.fromkeys(errors))
