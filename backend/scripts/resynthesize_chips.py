#!/usr/bin/env python3
"""Resynthesize Spotlight Editorial Chips across active catalog titles using
our 4-pillar first-party media intelligence:
1. Screenplay Dialogue & Spoken Keywords (WebVTT)
2. Audio Soundstage & Channels (5.1 Cinema Surround, etc.)
3. Visual Canvas & Aspect Ratio (2.40:1 Anamorphic Scope, etc.)
4. TMDB Talent Dossier & Narrative Dilemma Context
"""

import datetime
import json
import logging
import sqlite3
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

from app.analysis.cluster_naming import generate_editorial_chips
from app.analysis.screenplay import distill_screenplay, parse_vtt_dialogue
from app.config import settings
from app.storage.convex_sync import build_sync_payload, sync_movie_to_convex
from app.tmdb.client import TmdbClient

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
log = logging.getLogger("resynthesize_chips")

DB_PATH = BACKEND_DIR / "cinema" / "cinema.db"


def resynthesize_all() -> None:
    if not DB_PATH.exists():
        log.error("Database not found at %s", DB_PATH)
        return

    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    c = conn.cursor()

    rows = c.execute(
        """
        SELECT id, title, synopsis, tagline, genres_json, duration_seconds,
               poster_url, backdrop_url, release_year, runtime_min,
               quality_badges_json, embedding_json, thematic_rails_json,
               spotlight_chips_json, tmdb_id, state
        FROM assets
        ORDER BY created_at DESC
        """
    ).fetchall()

    log.info("Found %d assets in library database", len(rows))

    tmdb_client = None
    if settings.tmdb_read_token:
        try:
            tmdb_client = TmdbClient(settings.tmdb_read_token)
        except Exception as exc:
            log.warning("Could not initialize TMDB client: %s", exc)

    existing_active_hooks: list[str] = []

    for row in rows:
        asset_id = row["id"]
        title = row["title"]
        synopsis = row["synopsis"]
        tagline = row["tagline"]
        genres = json.loads(row["genres_json"]) if row["genres_json"] else []
        badges = json.loads(row["quality_badges_json"]) if row["quality_badges_json"] else {}
        rails = json.loads(row["thematic_rails_json"]) if row["thematic_rails_json"] else []
        primary_shelf = rails[0] if rails else (genres[0] if genres else "Cinema")
        tmdb_id = row["tmdb_id"]
        asset_dir = BACKEND_DIR / "cinema" / "library" / "assets" / asset_id

        log.info("─── Processing '%s' (%s) ───", title, asset_id)

        # 1. Screenplay Dialogue Parsing
        dialogue_text = None
        dialogue_keywords: list[str] = []
        vtt_candidates = list(asset_dir.glob("**/subtitles/*.vtt"))
        if vtt_candidates:
            vtt_file = vtt_candidates[0]
            for cand in vtt_candidates:
                if "subtitle-1" in cand.name or "en" in cand.name.lower():
                    vtt_file = cand
                    break
            try:
                dialogue_lines = parse_vtt_dialogue(vtt_file)
                dialogue_text, dialogue_keywords = distill_screenplay(dialogue_lines)
                log.info("  [Screenplay] Extracted %d lines (%s keywords: %s)",
                         len(dialogue_lines), len(dialogue_keywords), dialogue_keywords[:6])
            except Exception as vtt_exc:
                log.warning("  [Screenplay] VTT parse failed: %s", vtt_exc)

        # 2. Audio & Video Canvas Extraction
        audio_ch = badges.get("audio_channels") or 2
        audio_layout = "5.1 Cinema Surround" if audio_ch >= 6 else ("7.1 Studio Surround" if audio_ch >= 8 else "Stereo")
        audio_info = {
            "channels": audio_ch,
            "audio_label": badges.get("audio_label", "Cinema Audio"),
            "layout": audio_layout,
        }

        v_w = badges.get("primary_width", 1920)
        v_h = badges.get("primary_height", 1080)
        v_ratio = round(v_w / v_h, 2) if v_h > 0 else 1.78
        aspect_ratio_str = (
            "2.40:1 Anamorphic Scope"
            if v_ratio >= 2.30
            else ("2.00:1 Univisium" if v_ratio >= 1.95 else ("1.85:1 Flat" if v_ratio >= 1.80 else "16:9 Widescreen"))
        )
        video_info = {
            "width": v_w,
            "height": v_h,
            "aspect_ratio": aspect_ratio_str,
            "pacing": "Kinetic High-Paced Cuts" if v_ratio >= 2.30 else "Atmospheric Vistas",
        }
        log.info("  [Media] Audio: %s (%s), Video: %s", audio_layout, audio_ch, aspect_ratio_str)

        # 3. TMDB Talent Dossier & Cast
        cast_rows = [
            x[0]
            for x in c.execute(
                "SELECT name FROM cast_members WHERE asset_id = ? ORDER BY cast_order LIMIT 6",
                (asset_id,),
            ).fetchall()
        ]
        directors = []
        talent_dossier = None
        if tmdb_id and tmdb_client:
            try:
                details = tmdb_client.movie_details(tmdb_id)
                directors = [m.name for m in details.crew if m.job == "Director"]
                if not tagline and details.tagline:
                    tagline = details.tagline
                talent_dossier = tmdb_client.get_talent_dossier(
                    tmdb_id,
                    dialogue_keywords=dialogue_keywords or None,
                )
            except Exception as t_exc:
                log.warning("  [TMDB] Talent fetch warning: %s", t_exc)

        # 4. Generate Editorial Spotlight Chips via 4-Pillar Gemini / Multimodal Synthesis
        chips, alts = generate_editorial_chips(
            title=title,
            synopsis=synopsis,
            genres=genres,
            primary_shelf=primary_shelf,
            directors=directors,
            cast=cast_rows,
            tagline=tagline,
            talent_dossier=talent_dossier,
            existing_hooks=existing_active_hooks,
            dialogue_text=dialogue_text,
            dialogue_keywords=dialogue_keywords,
            audio_info=audio_info,
            video_info=video_info,
            return_alternatives=True,
        )

        log.info("  [Synthesized Chips]:")
        for i, ch in enumerate(chips):
            log.info("    Chip %s [%s]: '%s'", "A" if i == 0 else "B", ch.get("icon"), ch.get("text"))
        log.info("  [Alternative Hooks for Admin]:")
        for alt in alts:
            log.info("    - [%s / %s]: '%s'", alt.get("category"), alt.get("icon"), alt.get("text"))

        if len(chips) >= 2:
            existing_active_hooks.append(chips[1]["text"])

        # 5. Commit to SQLite
        now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
        conn.execute(
            """
            UPDATE assets
            SET spotlight_chips_json = ?, updated_at = ?
            WHERE id = ?
            """,
            (json.dumps(chips), now_iso, asset_id),
        )
        conn.commit()

        # 6. Push to Convex
        if row["state"] == "READY":
            try:
                emb = json.loads(row["embedding_json"]) if row["embedding_json"] else None
                from app.api.library import _treatment_display
                disp = _treatment_display(asset_dir)
                treatment_path = asset_dir / "title-treatment.png"
                treatment_source_path = asset_dir / "title-treatment-source.webp"
                if not treatment_source_path.exists():
                    treatment_source_path = asset_dir / "title-treatment-source.png"
                treatment_url = f"/api/v3/assets/{asset_id}/title-treatment" if treatment_path.exists() else None
                treatment_source_url = (
                    f"/api/v3/assets/{asset_id}/title-treatment-source" if treatment_source_path.exists() else None
                )

                # Tint extraction
                from app.analysis.tint_extractor import extract_tint_from_image_path
                poster_path = asset_dir / "thumbnails" / "poster.webp"
                backdrop_path = asset_dir / "thumbnails" / "backdrop.webp"
                poster_tint = extract_tint_from_image_path(poster_path) if poster_path.exists() else None
                backdrop_tint = extract_tint_from_image_path(backdrop_path) if backdrop_path.exists() else None

                payload = build_sync_payload(
                    asset_id=asset_id,
                    title=title,
                    synopsis=synopsis,
                    release_year=row["release_year"],
                    runtime_min=row["runtime_min"],
                    genres=genres,
                    poster_url=row["poster_url"],
                    backdrop_url=row["backdrop_url"],
                    duration_seconds=row["duration_seconds"] or 0.0,
                    quality_badges=badges,
                    tint_color=poster_tint,
                    backdrop_tint=backdrop_tint,
                    title_treatment_url=treatment_url,
                    title_treatment_source_url=treatment_source_url,
                    title_treatment_display=disp.model_dump() if disp else None,
                    embedding=emb,
                    thematic_rails=rails,
                    spotlight_chips=chips,
                )
                sync_movie_to_convex(payload, blocking=True)
                log.info("  [Convex] Successfully synced updated chips for '%s'", title)
            except Exception as sync_exc:
                log.warning("  [Convex] Sync warning for '%s': %s", title, sync_exc)

    log.info("Resynthesis complete across all catalog titles.")


if __name__ == "__main__":
    resynthesize_all()
