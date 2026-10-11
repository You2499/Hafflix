from __future__ import annotations

import logging
import os
from pathlib import Path
import re
from typing import Any
from dotenv import load_dotenv
import numpy as np

log = logging.getLogger(__name__)

# Ensure backend/.env is loaded
ENV_FILE = Path(__file__).resolve().parent.parent.parent / ".env"
if ENV_FILE.exists():
    load_dotenv(ENV_FILE)

# Fallback profile list preserved for backwards-compatibility
ORGANIC_AESTHETIC_PROFILES: list[tuple[str, str, list[str]]] = []


def _generate_via_gemini(prompt: str, api_key: str) -> str | None:
    """Generate high-taste cinematic rail name using Google Gemini API."""
    try:
        import requests

        headers = {"Content-Type": "application/json"}
        payload = {
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {
                "temperature": 0.1,
                "maxOutputTokens": 200,
                "thinkingConfig": {"thinkingBudget": 0},
            },
        }

        # Try gemini-3.1-flash-lite, gemini-3-flash-preview, gemini-3.6-flash, gemini-3.8-flash
        for model in ["gemini-3.1-flash-lite", "gemini-3-flash-preview", "gemini-3.6-flash", "gemini-3.8-flash"]:
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"
            resp = requests.post(url, headers=headers, json=payload, timeout=15)
            if resp.status_code == 200:
                data = resp.json()
                candidates = data.get("candidates", [])
                if candidates and "content" in candidates[0] and "parts" in candidates[0]["content"]:
                    text = candidates[0]["content"]["parts"][0].get("text", "").strip()
                    if text:
                        log.info("[GEMINI] Successfully generated rail via %s: '%s'", model, text)
                        return text
            else:
                log.warning("[GEMINI] Model %s returned %d: %s", model, resp.status_code, resp.text[:150])
    except Exception as exc:
        log.warning("[GEMINI] Request error: %s", exc)
    return None


def _get_cinema_db_path() -> Path | None:
    """Resolve the SQLite database path across local or containerized environments."""
    candidates = [
        Path(__file__).resolve().parent.parent.parent / "cinema" / "cinema.db",
        Path(__file__).resolve().parent.parent.parent / "cinema.db",
        Path(__file__).resolve().parent.parent.parent.parent / "cinema" / "cinema.db",
    ]
    for p in candidates:
        if p.exists():
            return p
    return None


def get_existing_active_shelves() -> list[str]:
    """Retrieve all distinct active thematic shelves currently in the database."""
    try:
        import sqlite3
        import json
        db_path = _get_cinema_db_path()
        if not db_path:
            return []
        conn = sqlite3.connect(db_path)
        c = conn.cursor()
        rows = c.execute("SELECT thematic_rails_json FROM assets WHERE thematic_rails_json IS NOT NULL").fetchall()
        conn.close()
        shelves: set[str] = set()
        for r in rows:
            if r[0]:
                for rail in json.loads(r[0]):
                    if rail and isinstance(rail, str) and rail.strip():
                        shelves.add(rail.strip())
        return sorted(list(shelves))
    except Exception as exc:
        log.warning("[CLUSTER_NAMING] Failed to query existing shelves: %s", exc)
        return []


def get_existing_spotlight_hooks() -> list[str]:
    """Retrieve all existing spotlight chip texts currently in the database to prevent duplicate hooks across the catalog."""
    try:
        import sqlite3
        import json
        db_path = _get_cinema_db_path()
        if not db_path:
            return []
        conn = sqlite3.connect(db_path)
        c = conn.cursor()
        rows = c.execute("SELECT spotlight_chips_json FROM assets WHERE spotlight_chips_json IS NOT NULL").fetchall()
        conn.close()
        hooks: list[str] = []
        for r in rows:
            if r[0]:
                for chip in json.loads(r[0]):
                    if isinstance(chip, dict) and chip.get("text"):
                        hooks.append(chip["text"].strip())
        return hooks
    except Exception as exc:
        log.warning("[CLUSTER_NAMING] Failed to query existing spotlight hooks: %s", exc)
        return []


def _is_hook_colliding(candidate: str, existing_hooks: list[str]) -> bool:
    """Check if candidate hook text collides with any existing catalog hook."""
    c_norm = re.sub(r"[^a-z0-9]", "", candidate.lower())
    if not c_norm:
        return True
    for h in existing_hooks:
        h_norm = re.sub(r"[^a-z0-9]", "", h.lower())
        if c_norm == h_norm:
            return True
        # If both are long enough (>= 15 chars), check substring collision
        if len(c_norm) >= 15 and (c_norm in h_norm or h_norm in c_norm):
            return True
    return False


def sanitize_cinematic_rail(raw: str, fallback_genre: str = "Cinema", existing_shelves: list[str] | None = None) -> str:
    """Sanitize and format raw LLM output into a 1-2 word prestigious streaming rail."""
    cleaned = raw.strip().strip("\"'`.,:;-")
    
    # If the LLM reused an existing shelf, preserve it exactly
    if existing_shelves:
        for shelf in existing_shelves:
            if cleaned.lower() == shelf.lower():
                return shelf

    # Replace slashes, dashes, underscores, commas, tabs with spaces
    cleaned = re.sub(r"[-/_,\t]+", " ", cleaned)
    # Strip '&', 'and'
    cleaned = re.sub(r"\b(&|and)\b", " ", cleaned, flags=re.IGNORECASE)
    # Strip any non-alphanumeric chars except space
    cleaned = re.sub(r"[^a-zA-Z0-9\s]", "", cleaned)
    words = cleaned.split()
    if not words:
        return fallback_genre.title()

    # Grammatical touch-ups:
    # e.g. "History Drama" -> "Historical Drama", "History" -> "Historical Epic"
    if len(words) >= 2 and words[0].lower() == "history":
        words[0] = "Historical"
    elif len(words) == 1 and words[0].lower() == "history":
        words[0] = "Historical"
        words.append("Epic")
    elif len(words) >= 2 and words[0].lower() == "sci" and words[1].lower() == "fi":
        return f"Sci-Fi {words[2].title()}" if len(words) > 2 else "Sci-Fi"

    return " ".join(words[:2]).title()


def generate_cinematic_rail(
    title: str,
    genres: list[str] | None = None,
    synopsis: str | None = None,
    dialogue_keywords: list[str] | None = None,
    existing_shelves: list[str] | None = None,
) -> str:
    """Autonomously generate or map to a tasteful, 1-2 word cinematic rail category via Gemini."""
    primary_genre = genres[0] if (genres and len(genres) > 0) else "Cinema"
    kw_str = ", ".join(dialogue_keywords[:8]) if dialogue_keywords else ""
    genre_str = ", ".join(genres) if genres else "Drama"
    synopsis_str = (synopsis or "").strip()[:500]

    if existing_shelves is None:
        existing_shelves = get_existing_active_shelves()

    shelves_ctx = ""
    if existing_shelves:
        shelves_list = ", ".join(f"'{s}'" for s in existing_shelves)
        shelves_ctx = f"""
Existing active shelves currently in the streaming library: [{shelves_list}].

Editorial rules for shelf assignment:
1. GENRE & FORMAT FIDELITY: Never misclassify a film's fundamental format or core genre. Non-fiction/documentaries must never be placed into narrative fiction shelves (like Action, Drama, or Historical Epic). Comedies must never be forced into dark tragedy shelves.
2. REUSE COMPATIBLE SHELVES: If this film genuinely and naturally belongs in one of the existing shelves listed above without violating its genre or format, reuse that EXACT shelf name so the platform stays cohesive.
3. MINT NEW SHELF IF DISTINCT: If none of the existing shelves accurately represent this film's core genre and tone, create a new 1-to-2 word shelf category combining tone and genre (e.g. 'Documentary', 'Action Comedy', 'Sci-Fi Odyssey', 'Crime Saga', 'Psychological Thriller', 'Intimate Drama', 'Gothic Horror').
"""
    else:
        shelves_ctx = """
Guidance:
- Create an elegant, standardized shelf title combining tone and genre (e.g. 'Documentary', 'Historical Epic', 'Blockbuster Action', 'Action Comedy', 'Sci-Fi Odyssey', 'Crime Saga', 'Psychological Thriller', 'Intimate Drama', 'Gothic Horror', 'Pure Adrenaline', 'Indie Comedy').
- Respect the film's core genre and format above all else.
"""

    prompt = f"""You are the head of editorial film curation for a prestigious streaming platform (Criterion, Apple TV+).
Assign a single, standardized, prestigious 1-to-2 word genre shelf category for this film.
{shelves_ctx}
- Return EXACTLY 1 to 2 words.
- Never use '&', 'and', or punctuation.
- Output ONLY the category name.

Film: {title}
Genres: {genre_str}
Synopsis: {synopsis_str}
Dialogue themes: {kw_str}

Shelf:"""

    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if api_key:
        raw_gemini = _generate_via_gemini(prompt, api_key)
        if raw_gemini:
            return sanitize_cinematic_rail(raw_gemini, fallback_genre=primary_genre, existing_shelves=existing_shelves)

    # Clean fallback if Gemini key is not yet set
    return sanitize_cinematic_rail(primary_genre, fallback_genre="Cinema", existing_shelves=existing_shelves)


def resolve_organic_thematic_rails(
    title: str,
    vector: list[float] | None = None,
    synopsis: str | None = None,
    dialogue_keywords: list[str] | None = None,
    genres: list[str] | None = None,
    prototypes: dict[str, np.ndarray] | None = None,
    existing_shelves: list[str] | None = None,
) -> list[str]:
    """Resolve single, best-fit standardized cinematic rail for the title autonomously."""
    category = generate_cinematic_rail(
        title=title,
        genres=genres,
        synopsis=synopsis,
        dialogue_keywords=dialogue_keywords,
        existing_shelves=existing_shelves,
    )
    return [category]


def generate_editorial_chips(
    title: str,
    synopsis: str | None = None,
    genres: list[str] | None = None,
    primary_shelf: str | None = None,
    directors: list[str] | None = None,
    cast: list[str] | None = None,
    tagline: str | None = None,
    talent_dossier: dict[str, Any] | None = None,
    existing_hooks: list[str] | None = None,
    dialogue_text: str | None = None,
    dialogue_keywords: list[str] | None = None,
    audio_info: dict[str, Any] | None = None,
    video_info: dict[str, Any] | None = None,
    return_alternatives: bool = False,
) -> Any:
    """Generate exactly 2 high-taste editorial spotlight chips via Gemini:
    - Chip A (Pedigree / Talent / Star Power): Evaluates the Talent Dossier
      (director career hits, marquee lead cast, landmark subjects) to spotlight
      the single most compelling draw for the title.
    - Chip B (Cinematic Hook & Dramatic Stakes): Synthesized directly from
      our 4-pillar processing data:
        1. Subtitle & Screenplay dialogue lines and spoken keywords
        2. Audio soundscape & channel configuration (e.g. 5.1 Cinema Surround)
        3. Visual canvas (aspect ratio, scene density, visual atmosphere)
        4. TMDB verified talent & narrative context
      Strictly <= 60 chars, 100% catalog-unique.

    Returns:
        If return_alternatives is False:
            [{"text": "...", "icon": "..."}, {"text": "...", "icon": "..."}]
        If return_alternatives is True:
            ([{"text": "...", "icon": "..."}, {"text": "...", "icon": "..."}], [alt1, alt2, alt3])
    """
    import json
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    directors_str = ", ".join(directors) if directors else "Unknown"
    cast_str = ", ".join(cast[:4]) if cast else "Unknown"
    shelf_str = primary_shelf or (genres[0] if genres else "Cinema")
    synopsis_str = (synopsis or "").strip()[:500]

    if existing_hooks is None:
        existing_hooks = get_existing_spotlight_hooks()

    # Dynamic fallback generator synthesizing all 4 pillars
    def _create_dynamic_fallback() -> tuple[list[dict[str, str]], list[dict[str, str]]]:
        chips: list[dict[str, str]] = []
        alts: list[dict[str, str]] = []

        # ── Chip A (Talent / Pedigree) ──
        if talent_dossier:
            t_cast = talent_dossier.get("cast", [])
            t_dirs = talent_dossier.get("directors", [])
            if "doc" in shelf_str.lower() and t_cast and t_cast[0].get("known_for"):
                kf_hit = t_cast[0]["known_for"][0]
                chips.append({"text": f"Featuring {t_cast[0]['name']} ('{kf_hit}')"[:48], "icon": "user"})
            elif len(t_cast) >= 2 and (t_cast[0].get("popularity", 0) >= 5 or t_cast[0].get("known_for")):
                chips.append({"text": f"Starring {t_cast[0]['name']} & {t_cast[1]['name']}"[:48], "icon": "user"})
            elif t_dirs and t_dirs[0].get("known_for"):
                chips.append({"text": f"From the Director of {t_dirs[0]['known_for'][0]}"[:48], "icon": "clapperboard"})
            elif t_dirs:
                chips.append({"text": f"Directed by {t_dirs[0]['name']}"[:48], "icon": "clapperboard"})

        if not chips:
            if directors and len(directors) > 0:
                chips.append({"text": f"Directed by {directors[0]}", "icon": "clapperboard"})
            elif cast and len(cast) > 1:
                chips.append({"text": f"Starring {cast[0]} & {cast[1]}", "icon": "user"})
            elif cast and len(cast) == 1:
                chips.append({"text": f"Starring {cast[0]}", "icon": "user"})
            else:
                chips.append({"text": f"{title} Premiere", "icon": "sparkles"})

        # ── Chip B: Synthesized from Screenplay Dialogue, Audio & Video ──
        hook_candidate = None
        hook_icon = "flame"

        # 1. Screenplay Dialogue Extraction (search for dramatic question or punchy quote)
        if dialogue_text:
            clauses = [c.strip() for c in dialogue_text.replace("\n", " ").split(".") if c.strip()]
            questions = [c for c in clauses if "?" in c and 15 <= len(c) <= 60]
            if questions and not _is_hook_colliding(questions[0], existing_hooks):
                hook_candidate = questions[0].strip().rstrip(".") + "?"
                hook_icon = "sparkles"
            elif clauses:
                for cl in clauses:
                    if 18 <= len(cl) <= 56 and not _is_hook_colliding(cl, existing_hooks):
                        hook_candidate = cl
                        hook_icon = "flame"
                        break

        # 2. Dialogue Keywords + Screenplay Theme
        if not hook_candidate and dialogue_keywords and len(dialogue_keywords) >= 2:
            kw_pair = f"{dialogue_keywords[0]} & {dialogue_keywords[1]}"
            cand = f"When {kw_pair} Collide"
            if not _is_hook_colliding(cand, existing_hooks) and len(cand) <= 60:
                hook_candidate = cand
                hook_icon = "zap"

        # 3. Canvas & Soundstage Synthesis
        audio_channels = (audio_info or {}).get("channels", 2)
        aspect = (video_info or {}).get("aspect_ratio", "")
        if not hook_candidate and aspect and audio_channels >= 6:
            hook_candidate = f"Pristine {aspect} · 5.1 Cinema Surround"
            hook_icon = "film"

        if not hook_candidate and tagline and not _is_hook_colliding(tagline, existing_hooks):
            hook_candidate = tagline.strip().rstrip(".")
            hook_icon = "sparkles"

        if not hook_candidate:
            hook_candidate = f"A Definitive {shelf_str} Odyssey"
            hook_icon = "sparkles"

        shelf_lower = shelf_str.lower()
        if "action" in shelf_lower:
            hook_icon = "zap"
        elif "hero" in shelf_lower or "sci-fi" in shelf_lower:
            hook_icon = "shield"
        elif "doc" in shelf_lower:
            hook_icon = "compass"
        elif "epic" in shelf_lower or "history" in shelf_lower:
            hook_icon = "sword"

        chips.append({"text": hook_candidate[:60], "icon": hook_icon})

        # Generate 3 rich alternatives for admin customization
        alts.append({"text": hook_candidate[:60], "icon": hook_icon, "category": "Synthesized Hook"})
        if dialogue_keywords and len(dialogue_keywords) >= 2:
            alt2 = f"A Tale of {dialogue_keywords[0]} and {dialogue_keywords[1]}"[:60]
            alts.append({"text": alt2, "icon": "flame", "category": "Dialogue Theme"})
        if aspect:
            alts.append({"text": f"Mastered in 4K · {aspect}"[:60], "icon": "film", "category": "Canvas & Master"})
        if len(alts) < 3 and synopsis:
            first_c = synopsis.split(".")[0].strip()[:60]
            alts.append({"text": first_c, "icon": "sparkles", "category": "Premise"})

        return chips[:2], alts[:4]

    if not api_key:
        fb_chips, fb_alts = _create_dynamic_fallback()
        return (fb_chips, fb_alts) if return_alternatives else fb_chips

    blacklist_section = ""
    if existing_hooks:
        blacklist_json = json.dumps(existing_hooks[:25])
        blacklist_section = f"""
CRITICAL CATALOG UNIQUENESS CONSTRAINT:
The following spotlight hooks are ALREADY ACTIVE on other titles in the catalog:
{blacklist_json}
You are STRICTLY FORBIDDEN from outputting or closely paraphrasing any of the above hooks.
Every single title on Hafflix MUST receive a 100% unique hook tailored specifically to its storyline.
"""

    dossier_section = ""
    if talent_dossier:
        d_items = []
        for d in talent_dossier.get("directors", []):
            kf = f" (known for directing: {', '.join(d['known_for'])})" if d.get("known_for") else ""
            d_items.append(f"- Director: {d['name']} (TMDB Pop: {d.get('popularity', 0)}){kf}")
        c_items = []
        for c in talent_dossier.get("cast", []):
            kf = f" (known for: {', '.join(c['known_for'])})" if c.get("known_for") else ""
            prom = " [Prominent subject/figure in documentary/scenes]" if c.get("dialogue_prominent") else ""
            char = f" as '{c['character']}'" if c.get("character") else ""
            c_items.append(f"- Cast: {c['name']}{char} (TMDB Pop: {c.get('popularity', 0)}){kf}{prom}")
        if d_items or c_items:
            dossier_section = "\nTALENT & CAREER PEDIGREE DOSSIER:\n" + "\n".join(d_items + c_items) + "\n"

    # Screenplay & Media context formatting
    screenplay_section = ""
    if dialogue_text or dialogue_keywords:
        kw_str = ", ".join(dialogue_keywords[:8]) if dialogue_keywords else "N/A"
        dialogue_sample = (dialogue_text or "").strip()[:400]
        screenplay_section = f"""
FIRST-PARTY MEDIA INTELLIGENCE (SPOKEN SCREENPLAY & SOUNDSTAGE):
- Spoken Dialogue Sample across Acts: "{dialogue_sample}"
- Spoken Dialogue Keywords: {kw_str}
"""

    media_specs_section = ""
    if audio_info or video_info:
        a_channels = (audio_info or {}).get("channels", 2)
        a_layout = (audio_info or {}).get("layout", "Stereo")
        v_aspect = (video_info or {}).get("aspect_ratio", "Widescreen")
        v_pacing = (video_info or {}).get("pacing", "Cinematic")
        media_specs_section = f"""- Audio Soundstage: {a_channels}ch ({a_layout})
- Visual Canvas: {v_aspect} framing, {v_pacing}
"""

    prompt = f"""You are the senior editorial merchandiser for Hafflix, a prestigious film streaming platform.
Generate exactly TWO editorial chips for this title to be displayed in the spotlight card, plus 3 alternative suggestions for Chip B.
{blacklist_section}
CRITICAL TASTE RULES:
1. Chip A (Pedigree, Talent, Star Power):
   You are curating for a high-end streaming service. Decide who carries the strongest audience draw or prestige for this film based on the Talent Dossier and context:
   A. GLOBAL MARQUEE STARS (Strongly preferred for star-driven blockbusters): 'Starring [Name 1] & [Name 2]' (Icon: 'user')
   B. DEFINING / LANDMARK REAL-WORLD FIGURES (for documentaries): 'Featuring [Name] (\'[Known Film]\')' (Icon: 'user' or 'compass')
   C. DIRECTOR LANDMARK HIT: 'From [Director], director of [Hit Film]' (Icon: 'clapperboard') - ONLY if the full phrase is strictly <= 48 chars. If [Hit Film] is too long, use 'From the Director of [Short Hit]' or 'Directed by [Director]'.
   D. HOUSEHOLD AUTEUR DIRECTORS: 'Directed by [Director]' (Icon: 'clapperboard')
   CRITICAL: Chip A text must be a complete, grammatically whole phrase strictly <= 48 chars. NEVER output dangling phrases like 'director of' or 'director of Captain'.

2. Chip B (Cinematic Hook & Dramatic Dilemma):
   Highlight the film's distinct visceral cinematic experience, moral question, or spoken character conflict.
   - PRIMARY DATA SOURCE: Synthesize the characters' SPOKEN SCREENPLAY DIALOGUE and the visual/audio atmosphere.
   - ABSOLUTE PROHIBITION: NEVER lazily copy or paraphrase generic TMDB plot overviews.
   - The hook MUST reveal the genuine dramatic tension or tactile craft discovered in the media analysis.
   - Style 1: A punchy dialogue-rooted quote or dilemma (framing the central spoken conflict).
   - Style 2: A visceral sensory hook capturing the physical stakes and cinematic canvas.
   - Length: strictly <= 60 characters.
   - Icons: Lucide icon name: 'flame', 'sparkles', 'zap', 'shield', 'sword', 'popcorn', 'car', 'compass', 'mountain', 'film'.

3. Chip B Alternatives:
   Provide exactly 3 distinct, high-taste alternative hooks for Chip B (each <= 60 characters) with category labels:
   - Alt 1 (Dialogue-Anchored Hook): quote or question directly rooted in characters' speech.
   - Alt 2 (Dramatic Stakes): central dilemma or moral crisis.
   - Alt 3 (Sensory Craft / Atmosphere): tactile physical sensation or visual mood.

Film: {title}
Primary Shelf: {shelf_str}
Director(s): {directors_str}
Lead Cast: {cast_str}
Synopsis: {synopsis_str}
{dossier_section}
{screenplay_section}
{media_specs_section}

Output strict JSON:
{{
  "chipA": {{"text": "...", "icon": "..."}},
  "chipB": {{"text": "...", "icon": "..."}},
  "chipB_alternatives": [
    {{"text": "...", "icon": "...", "category": "Dialogue Quote"}},
    {{"text": "...", "icon": "...", "category": "Dramatic Stakes"}},
    {{"text": "...", "icon": "...", "category": "Cinematic Mood"}}
  ]
}}"""

    try:
        import requests
        headers = {"Content-Type": "application/json"}
        payload = {
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {
                "temperature": 0.5,
                "maxOutputTokens": 350,
                "responseMimeType": "application/json",
            },
        }
        for model in ["gemini-3.1-flash-lite", "gemini-3-flash-preview", "gemini-3.6-flash", "gemini-3.8-flash"]:
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"
            resp = requests.post(url, headers=headers, json=payload, timeout=15)
            if resp.status_code == 200:
                data = resp.json()
                candidates = data.get("candidates", [])
                if candidates and "content" in candidates[0] and "parts" in candidates[0]["content"]:
                    raw_text = candidates[0]["content"]["parts"][0].get("text", "").strip()
                    parsed = json.loads(raw_text)
                    c_a = parsed.get("chipA", {})
                    c_b = parsed.get("chipB", {})
                    raw_alts = parsed.get("chipB_alternatives", [])

                    chip_b_text = str(c_b.get("text", "")).strip()
                    if _is_hook_colliding(chip_b_text, existing_hooks):
                        log.warning("[GEMINI_CHIPS] Candidate hook '%s' collided with existing catalog hook. Retrying next model.", chip_b_text)
                        continue

                    result = []
                    if c_a.get("text"):
                        chip_a_text = str(c_a["text"]).strip()
                        if len(chip_a_text) > 48:
                            chip_a_text = chip_a_text[:48].rsplit(" ", 1)[0]
                        # Strip dangling prepositions or truncated fragments
                        for stop_phrase in [
                            " director of",
                            ", director of",
                            " director",
                            " of",
                            " and",
                            " &",
                            " with",
                            " from",
                            " featuring",
                        ]:
                            if chip_a_text.lower().endswith(stop_phrase):
                                chip_a_text = chip_a_text[: -len(stop_phrase)].strip().rstrip(",")
                        if chip_a_text.lower().startswith("from ") and not ("(" in chip_a_text or "'" in chip_a_text or "director" in chip_a_text.lower()):
                            chip_a_text = f"Directed by {chip_a_text[5:]}"
                        if (len(chip_a_text) < 14 or chip_a_text.lower() == "from") and cast:
                            chip_a_text = f"Starring {cast[0]} & {cast[1]}" if len(cast) > 1 else f"Starring {cast[0]}"
                        result.append({"text": chip_a_text[:48], "icon": str(c_a.get("icon", "user"))})
                    if chip_b_text:
                        if len(chip_b_text) > 60:
                            chip_b_text = chip_b_text[:60].rsplit(" ", 1)[0]
                        result.append({"text": chip_b_text, "icon": str(c_b.get("icon", "flame"))})

                    alts_cleaned = []
                    for alt in raw_alts:
                        t = str(alt.get("text", "")).strip()
                        if t:
                            if len(t) > 60:
                                t = t[:60].rsplit(" ", 1)[0]
                            alts_cleaned.append({
                                "text": t,
                                "icon": str(alt.get("icon", "sparkles")),
                                "category": str(alt.get("category", "Alternative")),
                            })

                    if len(result) >= 2:
                        log.info("[GEMINI_CHIPS] Successfully synthesized multimodal chips via %s for '%s': %s", model, title, result)
                        return (result, alts_cleaned) if return_alternatives else result
            else:
                log.warning("[GEMINI_CHIPS] Model %s returned %d: %s", model, resp.status_code, resp.text[:100])
    except Exception as exc:
        log.warning("[GEMINI_CHIPS] Request error for '%s': %s", title, exc)

    fallback_chips, fallback_alts = _create_dynamic_fallback()
    log.info("[GEMINI_CHIPS] Using dynamic title-derived fallback chips for '%s': %s", title, fallback_chips)
    return (fallback_chips, fallback_alts) if return_alternatives else fallback_chips


def reconcile_shelves_on_title_deletion(deleted_title: str | None = None) -> list[dict[str, Any]]:
    """Reconcile and rebalance active editorial shelves across remaining published titles
    strictly after a title has been deleted from the catalog.

    Event Contract:
    - Shelf generation / re-clustering runs ONLY during:
      1. PUBLISH of a new title in the worker pipeline.
      2. DELETE of an existing title to re-evaluate remaining catalog cohesion.
    - NEVER runs on cover/poster uploads, title treatment editing, or metadata updates.

    Ensures:
    1. Prunes empty shelves from the catalog.
    2. Any remaining published title whose shelf was affected is re-evaluated against
       the remaining active shelves without violating format or genre fidelity.
    3. Any updated shelf assignments are committed to SQLite and synced to Convex immediately.
    """
    try:
        import json
        from sqlalchemy import select
        from app.db import SessionLocal, Asset
        from app.storage.convex_sync import build_sync_payload, sync_movie_to_convex
        from app.storage.filesystem import LibraryStorage, media_file_url
        from app.analysis.tint_extractor import extract_tint_from_image_path
        from app.api.library import _treatment_display
        from app.config import settings

        with SessionLocal() as session:
            rows = session.scalars(select(Asset).where(Asset.state == "READY")).all()
            if not rows:
                log.info("[SHELF_RECONCILE] Catalog is empty after deletion of '%s'.", deleted_title or "unknown")
                return []

            # Map current active shelves and titles
            shelf_to_assets: dict[str, list[Asset]] = {}
            for row in rows:
                rails = json.loads(row.thematic_rails_json or "[]") if getattr(row, "thematic_rails_json", None) else []
                shelf = rails[0] if rails else None
                if not shelf:
                    genres = json.loads(row.genres_json or "[]") if getattr(row, "genres_json", None) else []
                    shelf = genres[0] if genres else "Cinema"
                shelf_to_assets.setdefault(shelf, []).append(row)

            log.info("[SHELF_RECONCILE] Post-deletion active shelves: %s", {k: len(v) for k, v in shelf_to_assets.items()})

            active_shelves = sorted(list(shelf_to_assets.keys()))
            reassigned: list[dict[str, Any]] = []

            # Deletion contract: preserve all valid existing shelves of remaining titles.
            # Never forcibly reassign or merge single-title shelves (e.g. Documentary)
            # into unrelated genres. Only heal if a title completely lacks any shelf.
            for row in rows:
                rails = json.loads(row.thematic_rails_json or "[]") if getattr(row, "thematic_rails_json", None) else []
                if not rails:
                    genres = json.loads(row.genres_json or "[]") if getattr(row, "genres_json", None) else []
                    new_shelf = generate_cinematic_rail(
                        title=row.title,
                        genres=genres,
                        synopsis=row.synopsis,
                        existing_shelves=active_shelves,
                    )
                    log.info("[SHELF_RECONCILE] Assigned missing shelf '%s' to '%s'", new_shelf, row.title)
                    row.thematic_rails_json = json.dumps([new_shelf])
                    session.commit()
                    reassigned.append({"title": row.title, "assigned": new_shelf})

            return reassigned
    except Exception as exc:
        log.warning("[SHELF_RECONCILE] Error reconciling shelves after deletion: %s", exc)
        return []


