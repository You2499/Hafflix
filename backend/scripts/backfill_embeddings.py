import datetime
import json
import logging
import sqlite3
import sys
from pathlib import Path

# Setup paths
BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

from app.analysis.embedding import embedding_engine
from app.storage.convex_sync import build_sync_payload, _do_sync

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
log = logging.getLogger("backfill")

DB_PATH = BACKEND_DIR / "cinema" / "cinema.db"

# --force regenerates the 256d vector even when one exists (needed when the
# embedding document/prompt changes, e.g. Hafflix Intelligence V2). Without
# it, existing vectors are reused and only rails/chips refresh.
FORCE_EMBEDDINGS = "--force" in sys.argv

def backfill():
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
               quality_badges_json, embedding_json, thematic_rails_json, tmdb_id
        FROM assets
        """
    ).fetchall()

    log.info("Found %d assets in %s", len(rows), DB_PATH)

    for row in rows:
        asset_id = row["id"]
        title = row["title"]
        synopsis = row["synopsis"]
        tagline = row["tagline"]
        genres = json.loads(row["genres_json"]) if row["genres_json"] else []
        duration = row["duration_seconds"] or 0.0
        badges = json.loads(row["quality_badges_json"]) if row["quality_badges_json"] else {}
        asset_dir = BACKEND_DIR / "cinema" / "library" / "assets" / asset_id

        # Extract dialogue from the English screenplay VTT
        from app.analysis.screenplay import parse_vtt_dialogue, distill_screenplay, pick_dialogue_vtt
        from app.analysis.vision import sample_keyframe_scenes

        vtt_candidates = list(asset_dir.glob("**/subtitles/*.vtt"))
        dialogue_text = None
        dialogue_keywords = []
        vtt_file = pick_dialogue_vtt(vtt_candidates)
        if vtt_file is not None:
            dialogue_lines = parse_vtt_dialogue(vtt_file)
            dialogue_text, dialogue_keywords = distill_screenplay(dialogue_lines)

        # Sample timeline keyframe scenes from trickplay atlas or artwork
        keyframe_images = sample_keyframe_scenes(asset_dir)

        # Measured presentation mirrors PUBLISH so re-embedded vectors carry
        # the same audio/canvas truth as fresh publishes.
        backfill_audio_ch = badges.get("audio_channels") or 2
        if backfill_audio_ch >= 8:
            backfill_layout = "7.1 Studio Surround"
        elif backfill_audio_ch >= 6:
            backfill_layout = "5.1 Cinema Surround"
        else:
            backfill_layout = "Stereo"
        backfill_w = badges.get("primary_width", 1920)
        backfill_h = badges.get("primary_height", 1080)
        backfill_ratio = round(backfill_w / backfill_h, 2) if backfill_h > 0 else 1.78
        backfill_aspect = (
            "2.40:1 Anamorphic Scope"
            if backfill_ratio >= 2.30
            else ("2.00:1 Univisium" if backfill_ratio >= 1.95 else ("1.85:1 Flat" if backfill_ratio >= 1.80 else "16:9 Widescreen"))
        )

        from app.analysis.cluster_naming import generate_cinematic_rail

        existing_emb = json.loads(row["embedding_json"]) if row["embedding_json"] else None
        rails = [
            generate_cinematic_rail(
                title=title,
                genres=genres,
                synopsis=synopsis,
                dialogue_keywords=dialogue_keywords,
                audio_layout=backfill_layout,
                aspect_ratio=backfill_aspect,
            )
        ]

        if existing_emb and len(existing_emb) == 256 and not FORCE_EMBEDDINGS:
            emb = existing_emb
            log.info("Asset '%s' reused 256d vector; assigned rail via Gemini: %s", title, rails)
        else:
            emb, _ = embedding_engine.embed_movie_multimodal(
                title=title,
                synopsis=synopsis,
                tagline=tagline,
                genres=genres,
                dialogue_text=dialogue_text,
                dialogue_keywords=dialogue_keywords,
                keyframe_images=keyframe_images,
                audio_info={"channels": backfill_audio_ch, "layout": backfill_layout},
                video_info={"aspect_ratio": backfill_aspect},
            )
            log.info("Asset '%s' generated new multimodal vector + rail: %s", title, rails)

        # Full 4-pillar chip synthesis (parity with PUBLISH in worker/handlers.py):
        # screenplay dialogue + audio soundstage + video canvas + TMDB dossier.
        from app.analysis.cluster_naming import generate_editorial_chips, get_existing_spotlight_hooks
        from app.config import settings
        from app.tmdb.client import TmdbClient

        cast_rows = [x[0] for x in c.execute("SELECT name FROM cast_members WHERE asset_id = ? ORDER BY cast_order LIMIT 6", (asset_id,)).fetchall()]
        directors = []
        talent_dossier = None
        tmdb_id = row["tmdb_id"] if "tmdb_id" in row.keys() else None
        if tmdb_id and settings.tmdb_read_token:
            try:
                tmdb_client = TmdbClient(settings.tmdb_read_token)
                details = tmdb_client.movie_details(tmdb_id)
                directors = [m.name for m in details.crew if m.job == "Director"]
                if not tagline and details.tagline:
                    tagline = details.tagline
                talent_dossier = tmdb_client.get_talent_dossier(
                    tmdb_id,
                    dialogue_keywords=dialogue_keywords or None,
                    dialogue_text=dialogue_text,
                    is_documentary=any("documentar" in (g or "").lower() for g in genres),
                )
            except Exception as d_err:
                log.warning("Could not fetch director for %s: %s", title, d_err)

        # Reuse the measured presentation computed above (same truth as PUBLISH).
        backfill_audio_info = {
            "channels": backfill_audio_ch,
            "audio_label": badges.get("audio_label", "Cinema Audio"),
            "layout": backfill_layout,
        }
        backfill_video_info = {
            "width": backfill_w,
            "height": backfill_h,
            "aspect_ratio": backfill_aspect,
            "pacing": "Kinetic High-Paced Cuts" if backfill_ratio >= 2.30 else "Atmospheric Vistas",
        }

        chips = generate_editorial_chips(
            title=title,
            synopsis=synopsis,
            genres=genres,
            primary_shelf=rails[0] if rails else None,
            directors=directors,
            cast=cast_rows,
            tagline=tagline,
            talent_dossier=talent_dossier,
            existing_hooks=get_existing_spotlight_hooks(),
            dialogue_text=dialogue_text,
            dialogue_keywords=dialogue_keywords,
            audio_info=backfill_audio_info,
            video_info=backfill_video_info,
        )
        log.info("Asset '%s' generated spotlight chips via Gemini: %s", title, chips)

        # Update SQLite DB
        now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
        conn.execute(
            """
            UPDATE assets
            SET embedding_json = ?, thematic_rails_json = ?, spotlight_chips_json = ?, updated_at = ?
            WHERE id = ?
            """,
            (json.dumps(emb), json.dumps(rails), json.dumps(chips), now_iso, asset_id),
        )
        conn.commit()

        # Push to Convex
        payload = build_sync_payload(
            asset_id=asset_id,
            title=title,
            synopsis=synopsis,
            release_year=row["release_year"],
            runtime_min=row["runtime_min"],
            genres=genres,
            poster_url=row["poster_url"],
            backdrop_url=row["backdrop_url"],
            duration_seconds=duration,
            quality_badges=badges,
            embedding=emb,
            thematic_rails=rails,
            spotlight_chips=chips,
        )
        try:
            _do_sync(payload)
            log.info("Synced '%s' to Convex successfully.", title)
        except Exception as e:
            log.warning("Failed to sync '%s' to Convex: %s", title, e)

    embedding_engine.unload()
    conn.close()
    log.info("Backfill completed successfully.")

if __name__ == "__main__":
    backfill()
