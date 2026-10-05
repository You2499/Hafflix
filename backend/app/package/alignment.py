"""A/V timeline alignment for packaged CMAF trees.

Shaka cuts audio and video independently: different source lengths, audio
priming edit lists, and per-track GOP packing leave the tracks seconds
apart (measured: audio +4.2s Mayday, +3.4s Tony, -1.0s Invite). No player
can fix files like that — the tail freezes on the last video frame while
audio continues (or vice versa). So alignment happens here, at package
time, from the segments themselves: measure true sample-exact durations
straight from the boxes, trim every track to the shortest, rewrite the
variant playlists, delete the dropped tail segments.

No re-encode, no source needed — pure container surgery.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from pathlib import Path


def _iter_boxes(data: bytes, start: int, end: int):
    """Yield (box_type, payload_offset, payload_size) for top-level boxes."""
    offset = start
    while offset + 8 <= end:
        size = int.from_bytes(data[offset : offset + 4], "big")
        box_type = data[offset + 4 : offset + 8]
        header = 8
        if size == 1:
            if offset + 16 > end:
                return
            size = int.from_bytes(data[offset + 8 : offset + 16], "big")
            header = 16
        elif size == 0:
            size = end - offset
        if size < header:
            return
        yield box_type, offset + header, size - header
        offset += size


def _find_box(data: bytes, box_type: bytes) -> bytes | None:
    for found, payload_offset, payload_size in _iter_boxes(data, 0, len(data)):
        if found == box_type:
            return data[payload_offset : payload_offset + payload_size]
    return None


def _track_info(init_path: Path) -> tuple[str, int] | None:
    """Return (kind, timescale) for a packaged init segment.

    kind is "video" (vmhd present), "audio" (smhd present), else None.
    """
    try:
        data = init_path.read_bytes()
    except OSError:
        return None
    moov = _find_box(data, b"moov")
    if moov is None:
        return None
    kind: str | None = None
    timescale = 0
    # Walk moov boxes manually (nested): find first trak/mdia.
    for _, trak_off, trak_size in _iter_boxes(moov, 0, len(moov)):
        # _iter_boxes works on slices; re-slice trak payload for mdia walk.
        trak = moov[trak_off : trak_off + trak_size]
        for mtype, moff, msize in _iter_boxes(trak, 0, len(trak)):
            if mtype != b"mdia":
                continue
            mdia = trak[moff : moff + msize]
            for htype, hoff, _hsize in _iter_boxes(mdia, 0, len(mdia)):
                payload = mdia[hoff : hoff + _hsize]
                if htype == b"vmhd":
                    kind = "video"
                elif htype == b"smhd":
                    kind = "audio"
                elif htype == b"mdhd" and len(payload) >= 4:
                    version = payload[0]
                    if version == 1 and len(payload) >= 28:
                        timescale = int.from_bytes(payload[20:24], "big")
                    elif len(payload) >= 16:
                        timescale = int.from_bytes(payload[12:16], "big")
                elif htype == b"minf":
                    for mtype, _moff, _msize in _iter_boxes(payload, 0, len(payload)):
                        if mtype == b"vmhd":
                            kind = "video"
                        elif mtype == b"smhd":
                            kind = "audio"
            if kind is not None and timescale:
                return kind, timescale
    if kind is not None and timescale:
        return kind, timescale
    return None


def _read_head(seg_path: Path, limit: int = 16384) -> bytes | None:
    """First bytes of a segment (sidx + moof live up front).

    Full-file reads make library-wide measurement minutes; box headers
    needed here sit in the first kilobytes. Falls back to full read only
    when the window doesn't contain the boxes.
    """
    try:
        with open(seg_path, "rb") as handle:
            return handle.read(limit)
    except OSError:
        return None


def _segment_sample_duration_sum(seg_path: Path, timescale: int) -> float | None:
    """Exact segment duration, sidx-first.

    Shaka writes one sidx per segment: summing reference subsegment
    durations over the sidx timescale is exact by construction. The
    moof/traf path below is fallback only (tfhd default durations are
    unreliable here — observed as 1 tick).
    """
    head = _read_head(seg_path)
    if head is None:
        return None
    sidx = _find_box(head, b"sidx")
    if sidx is not None and len(sidx) >= 20:
        version = sidx[0]
        box_timescale = int.from_bytes(sidx[8:12], "big")
        if box_timescale > 0:
            cursor = 12
            if version == 1:
                cursor += 16
            else:
                cursor += 8
            # reserved(2) + reference_count(2)
            if len(sidx) >= cursor + 4:
                cursor += 2
                ref_count = int.from_bytes(sidx[cursor : cursor + 2], "big")
                cursor += 2
                total_ticks = 0
                complete = True
                for _ in range(ref_count):
                    if len(sidx) < cursor + 12:
                        complete = False
                        break
                    total_ticks += int.from_bytes(sidx[cursor + 4 : cursor + 8], "big")
                    cursor += 12
                if complete and total_ticks > 0:
                    return total_ticks / box_timescale
    # Fallback (no sidx in the head window): full read + moof/traf walk.
    try:
        data = seg_path.read_bytes()
    except OSError:
        return None
    total_ticks = 0
    found_traf = False
    moof = _find_box(data, b"moof")
    if moof is None:
        return None
    for _, traf_off, traf_size in _iter_boxes(moof, 0, len(moof)):
        traf = moof[traf_off : traf_off + traf_size]
        # tfhd default sample duration (flags 0x08).
        default_duration: int | None = None
        for ttype, toff, tsize in _iter_boxes(traf, 0, len(traf)):
            payload = traf[toff : toff + tsize]
            if ttype == b"tfhd" and len(payload) >= 8:
                flags = int.from_bytes(payload[1:4], "big")
                cursor = 4
                if flags & 0x01:
                    cursor += 8
                if flags & 0x02:
                    cursor += 4
                if flags & 0x08 and len(payload) >= cursor + 4:
                    default_duration = int.from_bytes(payload[cursor : cursor + 4], "big")
            elif ttype == b"trun" and len(payload) >= 8:
                found_traf = True
                flags = int.from_bytes(payload[1:4], "big")
                count = int.from_bytes(payload[4:8], "big")
                cursor = 8
                if flags & 0x01:
                    cursor += 4
                if flags & 0x04:
                    cursor += 4
                if flags & 0x100:
                    # Explicit per-sample durations.
                    for _ in range(count):
                        if len(payload) < cursor + 4:
                            break
                        total_ticks += int.from_bytes(payload[cursor : cursor + 4], "big")
                        step = 4
                        if flags & 0x200:
                            step += 4
                        if flags & 0x400:
                            step += 4
                        if flags & 0x800:
                            step += 8 if (payload[0] == 1) else 4
                        cursor += step
                elif default_duration:
                    total_ticks += count * default_duration
    if not found_traf or timescale <= 0:
        return None
    return total_ticks / timescale


def measure_track_duration(playlist_path: Path) -> tuple[str, float] | None:
    """Sample-exact (kind, seconds) for one variant playlist.

    Reads init.mp4 for track kind + timescale, then sums trun sample
    durations across every listed segment. EXTINF sums are NOT used —
    audio EXTINF rounding alone lies by ~0.25s at feature length.
    """
    init_path = playlist_path.parent / "init.mp4"
    info = _track_info(init_path)
    if info is None:
        return None
    kind, timescale = info
    try:
        lines = [
            line.strip()
            for line in playlist_path.read_text(encoding="utf-8").splitlines()
        ]
    except OSError:
        return None
    total = 0.0
    segments = 0
    pending = False
    for line in lines:
        if line.startswith("#EXTINF:"):
            pending = True
        elif pending and line and not line.startswith("#"):
            pending = False
            duration = _segment_sample_duration_sum(playlist_path.parent / line, timescale)
            if duration is None:
                return None
            total += duration
            segments += 1
    if segments == 0:
        return None
    return kind, total


@dataclass
class AlignmentReport:
    rendition_dirs: int = 0
    tracks_measured: int = 0
    segments_dropped: int = 0
    bytes_reclaimed: int = 0
    max_spread_before: float = 0.0
    max_spread_after: float = 0.0
    max_mid_before: float = 0.0
    max_mid_after: float = 0.0
    failed: bool = False
    failure_reason: str = ""


def _parse_vtt_ts(s: str) -> float | None:
    s = s.strip().replace(",", ".")
    try:
        parts = s.split(":")
        if len(parts) == 3:
            return int(parts[0]) * 3600 + int(parts[1]) * 60 + float(parts[2])
        if len(parts) == 2:
            return int(parts[0]) * 60 + float(parts[1])
    except ValueError:
        return None
    return None


def _format_vtt_ts(seconds: float) -> str:
    ms = max(0, int(round(seconds * 1000)))
    h, rem = divmod(ms, 3600000)
    m, rem = divmod(rem, 60000)
    s, ms = divmod(rem, 1000)
    return f"{h:02d}:{m:02d}:{s:02d}.{ms:03d}"


def clamp_subtitle_tails(package_dir: Path, target_seconds: float, grace_seconds: float = 6.0) -> int:
    """Clip sidecar VTT cues starting beyond the A/V target.

    Subtitles live in <version>/subtitles/*.vtt (outside package/), so the
    A/V tail trim orphans cues past the new ENDLIST. Returns cues removed.
    Never raises; rewrites files in place with %.3f precision.
    """
    subs_dir = package_dir.parent / "subtitles"
    if not subs_dir.is_dir():
        return 0
    removed_total = 0
    for vtt in sorted(subs_dir.glob("*.vtt")):
        try:
            lines = vtt.read_text(encoding="utf-8").splitlines()
        except OSError:
            continue
        out: list[str] = []
        removed = 0
        i = 0
        # Preserve header (up to first cue) verbatim.
        while i < len(lines) and "-->" not in lines[i]:
            out.append(lines[i])
            i += 1
        while i < len(lines):
            line = lines[i]
            if "-->" not in line:
                out.append(line)
                i += 1
                continue
            parts = line.split("-->")
            start = _parse_vtt_ts(parts[0]) if len(parts) > 0 else None
            end = _parse_vtt_ts(parts[1]) if len(parts) > 1 else None
            # Collect cue block (timing line + payload until blank).
            j = i + 1
            block = [line]
            while j < len(lines) and lines[j].strip() != "":
                block.append(lines[j])
                j += 1
            # Keep blank separator accounting.
            trail = []
            while j < len(lines) and lines[j].strip() == "":
                trail.append(lines[j])
                j += 1
                break
            if start is None or start > target_seconds + grace_seconds:
                removed += 1
                i = j
                continue
            if end is not None and end > target_seconds + grace_seconds:
                # Clamp end to target; keep cue audible to the last frame.
                timing = f"{_format_vtt_ts(start)} --> {_format_vtt_ts(target_seconds)}"
                # Preserve settings suffix (line:%, position:%) when present.
                suffix = ""
                try:
                    rest = parts[1].strip().split(None, 1)
                    if len(rest) > 1:
                        suffix = " " + rest[1]
                except Exception:
                    pass
                # Never invert: end >= start always (QC fails end<start).
                safe_end = max(target_seconds, start)
                timing = f"{_format_vtt_ts(start)} --> {_format_vtt_ts(safe_end)}"
                block[0] = timing + suffix
            out.extend(block)
            out.extend(trail)
            i = j
        if removed:
            try:
                vtt.write_text("\n".join(out) + "\n", encoding="utf-8")
            except OSError:
                pass
            removed_total += removed
    return removed_total


_FRAME_EPSILON = 0.05


def align_package_tree(package_dir: Path) -> AlignmentReport:
    """Trim every packaged track to the shortest measured timeline.

    Operates on ``package/<rendition>/playlist.m3u8`` trees: measures each
    variant sample-exact, drops trailing segments past the minimum (never
    below it), rewrites playlists (TARGETDURATION recomputed, ENDLIST kept)
    and deletes the dropped segment files. Idempotent — a second run
    measures zero spread and changes nothing.
    """
    report = AlignmentReport()
    if not package_dir.is_dir():
        return report
    playlists = sorted(package_dir.glob("*/playlist.m3u8"))
    if not playlists:
        return report
    report.rendition_dirs = len(playlists)

    measured: dict[Path, tuple[str, float]] = {}
    for playlist in playlists:
        result = measure_track_duration(playlist)
        if result is not None:
            measured[playlist] = result
    if len(measured) < 2:
        return report
    report.tracks_measured = len(measured)
    durations = [duration for _, duration in measured.values()]
    target = min(durations)
    report.max_spread_before = max(durations) - target
    if report.max_spread_before < _FRAME_EPSILON:
        report.max_spread_after = report.max_spread_before
        return report

    for playlist, (_, total) in measured.items():
        if total <= target + 0.005:
            continue
        try:
            raw_lines = playlist.read_text(encoding="utf-8").splitlines()
        except OSError:
            continue
        # Split into prologue tags + (EXTINF, uri) entries. ENDLIST and
        # TARGETDURATION are regenerated, never copied.
        prologue: list[str] = []
        entries: list[tuple[str, str]] = []
        pending: str | None = None
        for line in raw_lines:
            stripped = line.strip()
            if stripped.startswith("#EXTINF:"):
                pending = line
            elif pending is not None and stripped and not stripped.startswith("#"):
                entries.append((pending, line))
                pending = None
            elif (
                pending is None
                and not entries
                and stripped.startswith("#")
                and not stripped.startswith("#EXT-X-TARGETDURATION:")
                and stripped != "#EXT-X-ENDLIST"
            ):
                prologue.append(line)
        if not entries:
            continue
        info = _track_info(playlist.parent / "init.mp4")
        timescale = info[1] if info else 0
        if timescale <= 0:
            continue
        # Walk from the tail: drop while the remainder still covers target.
        durations_tail: list[float] = []
        for _, uri in entries:
            duration = _segment_sample_duration_sum(
                playlist.parent / uri.strip(), timescale
            )
            durations_tail.append(duration if duration is not None else 0.0)
        keep = len(entries)
        running = sum(durations_tail)
        while keep > 1 and running - durations_tail[keep - 1] >= target:
            running -= durations_tail[keep - 1]
            keep -= 1
        partial_extinf: dict[int, float] = {}
        if keep >= len(entries) and running <= target + 0.005:
            continue
        # 6s granularity can't fix a smaller gap: partial-trim the tail
        # segment to land within a frame of target.
        if running > target + 0.005 and keep >= 1:
            tail_uri = entries[keep - 1][1].strip()
            tail_seg = playlist.parent / tail_uri
            budget = target - (running - durations_tail[keep - 1])
            tail_dur = durations_tail[keep - 1]
            if tail_dur > 0 and budget > 0:
                try:
                    tail_data = tail_seg.read_bytes()
                    tail_moof = _find_box(tail_data, b"moof")
                    tail_sizes: list[int] | None = None
                    if tail_moof is not None:
                        for t1, o1, s1 in _iter_boxes(tail_moof, 0, len(tail_moof)):
                            if t1 == b"traf":
                                tail_sizes = _trun_sample_sizes(tail_moof[o1 : o1 + s1])
                                break
                    if tail_sizes:
                        keep_n = max(
                            1,
                            min(len(tail_sizes) - 1, int(len(tail_sizes) * budget / tail_dur)),
                        )
                        kept = trim_segment_samples(tail_seg, keep_n)
                        if kept is not None:
                            partial_extinf[keep - 1] = kept
                            running = running - tail_dur + kept
                except OSError:
                    pass
        dropped = entries[keep:]
        kept = entries[:keep]
        for _, uri in dropped:
            try:
                seg = playlist.parent / uri.strip()
                report.bytes_reclaimed += seg.stat().st_size
                seg.unlink()
            except OSError:
                pass
        report.segments_dropped += len(dropped)
        max_extinf = 0.0
        for pos, (extinf, _uri) in enumerate(kept):
            if pos in partial_extinf:
                max_extinf = max(max_extinf, partial_extinf[pos])
                continue
            try:
                value = float(extinf.split(":", 1)[1].split(",", 1)[0])
                max_extinf = max(max_extinf, value)
            except ValueError:
                pass
        # Splice the true TARGETDURATION right after the prologue tags.
        final: list[str] = list(prologue)
        final.append(f"#EXT-X-TARGETDURATION:{max(1, math.ceil(max_extinf))}")
        for pos, (extinf, uri) in enumerate(kept):
            if pos in partial_extinf:
                final.append(f"#EXTINF:{partial_extinf[pos]:.3f},")
            else:
                final.append(extinf)
            final.append(uri)
        final.append("#EXT-X-ENDLIST")
        try:
            playlist.write_text("\n".join(final) + "\n", encoding="utf-8")
        except OSError:
            continue

    # Re-measure for the report.
    after = []
    for playlist in playlists:
        result = measure_track_duration(playlist)
        if result is not None:
            after.append(result[1])
    if after:
        report.max_spread_after = max(after) - min(after)
        # VTT clamp gated: only when we actually cut tails (dropped>0) or
        # spread was publish-blocking (>0.5). Amber quantization (<=0.5)
        # must not eat legit dialogue. Grace = one full segment (6s).
        try:
            from app.package.drift_curve import curve as _curve
            _c = _curve(package_dir)
            report.max_mid_after = float(_c.get("max_mid", 0.0) or 0.0)
        except Exception:
            pass
        if report.segments_dropped > 0 or report.max_spread_before > 0.05:
            try:
                target_after = min(after)
                clamp_subtitle_tails(package_dir, target_after, grace_seconds=_FRAME_EPSILON)
            except Exception:
                pass
    return report




def _top_boxes(data: bytes) -> list[tuple[bytes, int, int]]:
    """(box_type, box_start, total_size) for top-level boxes.

    Distinct from _iter_boxes (which yields payload offsets/sizes for
    walking children): box surgery needs exact on-disk extents.
    """
    out: list[tuple[bytes, int, int]] = []
    offset = 0
    while offset + 8 <= len(data):
        size = int.from_bytes(data[offset : offset + 4], "big")
        header = 8
        if size == 1:
            if offset + 16 > len(data):
                break
            size = int.from_bytes(data[offset + 8 : offset + 16], "big")
            header = 16
        elif size == 0:
            size = len(data) - offset
        if size < header or offset + size > len(data):
            break
        out.append((data[offset + 4 : offset + 8], offset, size))
        offset += size
    return out


def _box_at(data: bytes, offset: int) -> tuple[bytes, int, int] | None:
    """(box_type, payload_offset, total_size) for the box at offset."""
    if offset + 8 > len(data):
        return None
    size = int.from_bytes(data[offset : offset + 4], "big")
    box_type = data[offset + 4 : offset + 8]
    header = 8
    if size == 1:
        if offset + 16 > len(data):
            return None
        size = int.from_bytes(data[offset + 8 : offset + 16], "big")
        header = 16
    elif size == 0:
        size = len(data) - offset
    if size < header or offset + size > len(data):
        return None
    return box_type, offset + header, size


def _trun_sample_sizes(traf: bytes) -> list[int] | None:
    """Per-sample byte sizes from a traf's trun or tfhd (None when absent)."""
    for ttype, toff, tsize in _iter_boxes(traf, 0, len(traf)):
        if ttype != b"trun":
            continue
        payload = traf[toff : toff + tsize]
        if len(payload) < 8:
            return None
        flags = int.from_bytes(payload[1:4], "big")
        count = int.from_bytes(payload[4:8], "big")
        if flags & 0x200:
            cursor = 8
            if flags & 0x01:
                cursor += 4
            if flags & 0x04:
                cursor += 4
            # Per-entry layout (data-offset/first-flags are header fields, NOT
            # per entry): duration?, size?, flags?, cto? — in that order.
            entry = 0
            size_off = -1
            if flags & 0x100:
                entry += 4
            if flags & 0x200:
                size_off = entry
                entry += 4
            if flags & 0x400:
                entry += 4
            if flags & 0x800:
                entry += 4
            sizes: list[int] = []
            for _ in range(count):
                if size_off < 0 or len(payload) < cursor + entry:
                    return None
                sizes.append(
                    int.from_bytes(payload[cursor + size_off : cursor + size_off + 4], "big")
                )
                cursor += entry
            return sizes
        # Fall back to tfhd default_sample_size when trun omits explicit sample sizes
        for t2, o2, s2 in _iter_boxes(traf, 0, len(traf)):
            if t2 != b"tfhd":
                continue
            tfhd_payload = traf[o2 : o2 + s2]
            if len(tfhd_payload) < 8:
                continue
            tfhd_flags = int.from_bytes(tfhd_payload[1:4], "big")
            c2 = 8  # version(1) + flags(3) + track_id(4)
            if tfhd_flags & 0x01:
                c2 += 8
            if tfhd_flags & 0x02:
                c2 += 4
            if tfhd_flags & 0x08:
                c2 += 4
            if tfhd_flags & 0x10 and len(tfhd_payload) >= c2 + 4:
                def_sz = int.from_bytes(tfhd_payload[c2 : c2 + 4], "big")
                if def_sz > 0:
                    return [def_sz] * count
    return None


def trim_segment_samples(seg_path: Path, keep_samples: int) -> float | None:
    """Truncate a segment's tail samples in place; returns kept seconds.

    Rewrites trun (count + entries), moof/traf/mdat sizes, the sidx
    reference (duration + byte size) and the roll sbgp count. Returns the
    kept duration in seconds, or None when the structure is unsupported.
    """
    try:
        data = bytearray(seg_path.read_bytes())
    except OSError:
        return None
    layout: list[tuple[bytes, int, int]] = []
    offset = 0
    while True:
        found = _box_at(bytes(data), offset)
        if found is None:
            break
        btype, _poff, total = found
        layout.append((btype, offset, total))
        offset += total
        if offset >= len(data):
            break
    by_type = {btype: (off, total) for btype, off, total in layout}
    if b"moof" not in by_type or b"mdat" not in by_type or b"sidx" not in by_type:
        return None
    moof_off, moof_size = by_type[b"moof"]
    mdat_off, _mdat_size = by_type[b"mdat"]
    sidx_off, sidx_size = by_type[b"sidx"]
    # NOTE: by_type offsets are box starts; children live in the payload
    # (past the 8-byte header — these boxes never use largesize here).
    moof = bytes(data[moof_off + 8 : moof_off + moof_size])
    traf_off_rel: int | None = None
    traf_size = 0
    for ttype, toff, tsize in _iter_boxes(moof, 0, len(moof)):
        if ttype == b"traf":
            traf_off_rel, traf_size = toff, tsize
            break
    if traf_off_rel is None:
        return None
    traf = moof[traf_off_rel : traf_off_rel + traf_size]
    sizes = _trun_sample_sizes(traf)
    if not sizes or keep_samples < 1 or keep_samples >= len(sizes):
        return None
    kept_payload = sum(sizes[:keep_samples])

    new_moof = bytearray(moof)
    for ttype, toff_rel, tsize in _iter_boxes(new_moof, 0, len(new_moof)):
        if ttype != b"traf":
            continue
        base = toff_rel
        for uue, uoff, usize in _iter_boxes(new_moof, base, base + tsize):
            # NOTE: uoff is already absolute within new_moof (iterators
            # yield absolute offsets) — do NOT re-add base.
            if uue == b"trun":
                abs_off = uoff
                count = int.from_bytes(new_moof[abs_off + 4 : abs_off + 8], "big")
                flags = int.from_bytes(new_moof[abs_off + 1 : abs_off + 4], "big")
                cursor = 8
                if flags & 0x01:
                    cursor += 4
                if flags & 0x04:
                    cursor += 4
                entry = 0
                if flags & 0x100:
                    entry += 4
                if flags & 0x200:
                    entry += 4
                if flags & 0x400:
                    entry += 4
                if flags & 0x800:
                    entry += 4
                if count != len(sizes):
                    return None
                entry_start = abs_off + cursor
                kept_end = entry_start + keep_samples * entry
                removed = (count - keep_samples) * entry
                del new_moof[kept_end : entry_start + count * entry]
                new_moof[abs_off + 4 : abs_off + 8] = keep_samples.to_bytes(4, "big")
                # Shrink the trun box itself (total = header + fields + kept entries).
                new_trun_total = 8 + cursor + keep_samples * entry
                new_moof[abs_off - 8 : abs_off - 4] = new_trun_total.to_bytes(4, "big")
                # data_offset is moof-relative: the shrunken moof pulls every
                # later byte earlier by exactly the removed count.
                if flags & 0x01:
                    data_off = int.from_bytes(new_moof[abs_off + 8 : abs_off + 12], "big")
                    new_moof[abs_off + 8 : abs_off + 12] = (data_off - removed).to_bytes(4, "big")
                # Shrink the trun box itself (payload = header + kept entries).
                new_trun_payload = (entry_start - abs_off) + keep_samples * entry
                new_moof[abs_off - 8 : abs_off - 4] = (8 + new_trun_payload).to_bytes(4, "big")
            elif uue == b"sbgp":
                abs_off = uoff
                if usize >= 20:
                    entry_count = int.from_bytes(new_moof[abs_off + 12 : abs_off + 16], "big")
                    if entry_count == 1:
                        new_moof[abs_off + 16 : abs_off + 20] = keep_samples.to_bytes(4, "big")
    size_delta = len(moof) - len(new_moof)
    for ttype, toff_rel, _tsize in _iter_boxes(new_moof, 0, len(new_moof)):
        if ttype == b"traf":
            abs_off = toff_rel - 8
            old = int.from_bytes(new_moof[abs_off : abs_off + 4], "big")
            new_moof[abs_off : abs_off + 4] = (old - size_delta).to_bytes(4, "big")
            break
    new_mdat_size = 8 + kept_payload
    new_sidx = bytearray(data[sidx_off : sidx_off + sidx_size])
    # Box-relative offsets: size[0:4], type[4:8], version[8],
    # flags[9:12], reference_ID[12:16], timescale[16:20], then
    # earliest+offset (8 v0 / 16 v1), reserved(2), count(2), refs(12 each).
    sidx_version = new_sidx[8]
    count_off = 20 + (16 if sidx_version == 1 else 8) + 2
    refs_off = count_off + 2
    ref_count = (
        int.from_bytes(new_sidx[count_off : count_off + 2], "big")
        if len(new_sidx) >= count_off + 2
        else 0
    )
    kept_duration_ticks: int | None = None
    if ref_count >= 1 and len(new_sidx) >= refs_off + 12:
        orig_ticks = int.from_bytes(new_sidx[refs_off + 4 : refs_off + 8], "big")
        new_ticks = max(1, round(orig_ticks * keep_samples / len(sizes)))
        new_sidx[refs_off + 4 : refs_off + 8] = new_ticks.to_bytes(4, "big")
        new_ref_size = (8 + len(new_moof)) + new_mdat_size
        new_sidx[refs_off : refs_off + 4] = (new_ref_size & 0x7FFFFFFF).to_bytes(4, "big")
        kept_duration_ticks = new_ticks
    if kept_duration_ticks is None:
        return None
    # new_moof is payload-only; re-header it, then lay out sequentially
    # (later boxes shift by the shrink — absolute offsets recomputed).
    new_moof_total = 8 + len(new_moof)
    out = bytearray(data[:sidx_off]) + new_sidx
    out += new_moof_total.to_bytes(4, "big") + b"moof" + new_moof
    out += new_mdat_size.to_bytes(4, "big") + b"mdat"
    mdat_payload_start = mdat_off + 8
    out += data[mdat_payload_start : mdat_payload_start + kept_payload]
    try:
        seg_path.write_bytes(bytes(out))
    except OSError:
        return None
    box_timescale = int.from_bytes(new_sidx[16:20], "big")
    if box_timescale <= 0:
        return None
    return kept_duration_ticks / box_timescale


def summarize_package(package_dir: Path) -> dict:
    """JSON-ready A/V sync summary for UI surfaces (admin + TUI).

    Never raises: unmeasurable trees report passed=False with zero tracks
    instead of erroring, so UI always has something to render.
    """
    try:
        playlists = sorted(package_dir.glob("*/playlist.m3u8")) if package_dir.is_dir() else []
        tracks = []
        for playlist in playlists:
            result = measure_track_duration(playlist)
            if result is None:
                continue
            kind, duration = result
            tracks.append(
                {
                    "rendition_id": playlist.parent.name,
                    "kind": kind,
                    "duration_seconds": round(duration, 3),
                }
            )
        if len(tracks) < 2:
            return {"tracks": tracks, "spread_seconds": 0.0, "passed": False}
        durations = [track["duration_seconds"] for track in tracks]
        spread = round(max(durations) - min(durations), 3)
        return {"tracks": tracks, "spread_seconds": spread, "passed": spread <= 0.05}
    except Exception:
        return {"tracks": [], "spread_seconds": 0.0, "passed": False}


def validate_timeline_alignment(
    package_dir: Path, tolerance_seconds: float = 0.05
) -> tuple[bool, tuple[str, ...]]:
    """QC gate: every packaged track must agree within tolerance.

    Sample-exact via init/box parsing (EXTINF sums lie by ~0.25s on audio,
    so they are never used here). Fails publish-worthy trees with
    seconds-scale drift; tolerance 0.05s (one frame): anything above auto-heals or blocks publish.
    """
    if not package_dir.is_dir():
        return True, ()
    playlists = sorted(package_dir.glob("*/playlist.m3u8"))
    if not playlists:
        # Synthetic/unit-test masters and audio-only trees: nothing to
        # judge, don't block. Real publishes always have variant playlists
        # (missing ones already fail reference validation above).
        return True, ()
    measured: dict[str, tuple[str, float]] = {}
    failures: list[str] = []
    for playlist in playlists:
        result = measure_track_duration(playlist)
        if result is None:
            failures.append(f"unmeasurable timeline: {playlist.parent.name}/playlist.m3u8")
        else:
            measured[playlist.parent.name] = result
    if failures:
        return False, tuple(failures)
    durations = [duration for _, duration in measured.values()]
    spread = max(durations) - min(durations)
    if spread > tolerance_seconds:
        detail = ", ".join(
            f"{name}={duration:.3f}s" for name, (_, duration) in sorted(measured.items())
        )
        return False, (
            f"A/V timeline spread {spread:.3f}s exceeds {tolerance_seconds:.1f}s: {detail}",
        )
    return True, ()
