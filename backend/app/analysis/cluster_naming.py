from __future__ import annotations

import json
import logging
import os
from pathlib import Path
import re
import time
import random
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

# Fast flash models first with automatic failover so unavailable/overloaded
# preview or GA IDs never stall UI endpoints.
GEMINI_MODEL_ORDER: list[str] = [
    "gemini-3-flash-preview",
    "gemini-3.1-flash-lite",
    "gemini-3.8-flash",
]
GEMINI_TIMEOUT_SECONDS = 8
GEMINI_MAX_ATTEMPTS = 2
GEMINI_RETRYABLE_STATUS: set[int] = {408, 429, 500, 502, 503, 504}
_MODEL_COOLDOWN_UNTIL: dict[str, float] = {}
_MODEL_COOLDOWN_SECONDS = 120.0


def _ordered_gemini_models() -> list[str]:
    now = time.monotonic()
    ready = [m for m in GEMINI_MODEL_ORDER if _MODEL_COOLDOWN_UNTIL.get(m, 0.0) <= now]
    return ready or list(GEMINI_MODEL_ORDER)


def _gemini_post(
    url: str,
    headers: dict[str, str],
    payload: dict[str, Any],
    attempts: int = GEMINI_MAX_ATTEMPTS,
) -> Any | None:
    """POST to Gemini with retry + backoff on transient failures.

    Returns the successful (or final non-retryable) response, or None when
    every attempt hit a network timeout/connection error. Never raises.
    """
    import requests

    last_resp = None
    max_attempts = max(1, attempts)
    for attempt in range(1, max_attempts + 1):
        try:
            resp = requests.post(url, headers=headers, json=payload, timeout=GEMINI_TIMEOUT_SECONDS)
        except (requests.exceptions.Timeout, requests.exceptions.ConnectionError) as exc:
            log.warning("[GEMINI] Network error (attempt %d/%d): %s", attempt, max_attempts, exc)
            if attempt < max_attempts:
                time.sleep(1.0 * attempt + random.uniform(0, 0.5))
                continue
            return None
        except Exception as exc:
            log.warning("[GEMINI] Request error: %s", exc)
            return None
        if resp.status_code == 200:
            return resp
        if resp.status_code in GEMINI_RETRYABLE_STATUS and attempt < max_attempts:
            log.warning(
                "[GEMINI] Transient HTTP %d (attempt %d/%d), backing off: %s",
                resp.status_code, attempt, max_attempts, resp.text[:150],
            )
            time.sleep(1.0 * attempt + random.uniform(0, 0.5))
            last_resp = resp
            continue
        return resp
    return last_resp


def _parse_gemini_json(raw_text: str) -> dict[str, Any]:
    """Parse Gemini JSON output tolerating fences and raw control characters.

    The model occasionally returns ```json fences or literal newlines inside
    strings (previously crashed with 'Invalid control character' and skipped
    all remaining failover models). Raises only if truly unparseable.
    """
    cleaned = (raw_text or "").strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```[a-zA-Z]*\s*", "", cleaned)
        cleaned = re.sub(r"\s*```$", "", cleaned).strip()
    try:
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass
    try:
        parsed = json.loads(cleaned, strict=False)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass
    sanitized = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", cleaned)
    parsed = json.loads(sanitized)
    if not isinstance(parsed, dict):
        raise ValueError("Gemini JSON top-level is not an object")
    return parsed


def _generate_via_gemini(prompt: str, api_key: str) -> str | None:
    """Generate high-taste cinematic rail name using Google Gemini API.

    Tier 1 is Vertex AI (GCP billing); Tier 2 is the AI Studio REST key.
    """
    try:
        from app.analysis.vertex_client import vertex_configured, vertex_generate

        if vertex_configured():
            _, v_text = vertex_generate(prompt, temperature=0.1, max_tokens=200, response_json=False)
            if v_text:
                log.info("[GEMINI] Successfully generated rail via Vertex: '%s'", v_text)
                return v_text
    except Exception as v_exc:
        log.warning("[GEMINI] Vertex tier error: %s", v_exc)
    try:
        headers = {"Content-Type": "application/json"}
        payload = {
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {
                "temperature": 0.1,
                "maxOutputTokens": 200,
                "thinkingConfig": {"thinkingBudget": 0},
            },
        }

        # Fastest-first failover (see GEMINI_MODEL_ORDER).
        models = _ordered_gemini_models()
        for model in models:
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"
            resp = _gemini_post(url, headers=headers, payload=payload, attempts=1 if len(models) > 1 else GEMINI_MAX_ATTEMPTS)
            if resp is None:
                _MODEL_COOLDOWN_UNTIL[model] = time.monotonic() + _MODEL_COOLDOWN_SECONDS
                continue
            if resp.status_code == 200:
                data = resp.json()
                candidates = data.get("candidates", [])
                if candidates and "content" in candidates[0] and "parts" in candidates[0]["content"]:
                    text = candidates[0]["content"]["parts"][0].get("text", "").strip()
                    if text:
                        log.info("[GEMINI] Successfully generated rail via %s: '%s'", model, text)
                        return text
            else:
                if resp.status_code in GEMINI_RETRYABLE_STATUS or resp.status_code == 404:
                    _MODEL_COOLDOWN_UNTIL[model] = time.monotonic() + _MODEL_COOLDOWN_SECONDS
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
    audio_layout: str | None = None,
    aspect_ratio: str | None = None,
) -> str:
    """Autonomously generate or map to a tasteful, 1-2 word cinematic rail category via Gemini."""
    primary_genre = genres[0] if (genres and len(genres) > 0) else "Cinema"
    kw_str = ", ".join(dialogue_keywords[:8]) if dialogue_keywords else ""
    genre_str = ", ".join(genres) if genres else "Drama"
    synopsis_str = (synopsis or "").strip()[:500]
    media_ctx = ""
    if audio_layout or aspect_ratio:
        media_ctx = f"\nMeasured presentation: {audio_layout or 'Stereo audio'} / {aspect_ratio or 'Widescreen canvas'}."

    if existing_shelves is None:
        existing_shelves = get_existing_active_shelves()

    shelves_ctx = ""
    if existing_shelves:
        shelves_list = ", ".join(f"'{s}'" for s in existing_shelves)
        shelves_ctx = f"""
Existing active shelves currently in the streaming library: [{shelves_list}].

Editorial rules for shelf assignment:
1. GENRE & FORMAT FIDELITY: Never misclassify a film's fundamental format or core genre. Non-fiction/documentaries must never be placed into narrative fiction shelves (like Action, Drama, or Historical Epic). Comedies must never be forced into dark tragedy shelves.
2. REUSE IS THE DEFAULT: The platform stays cohesive by reusing shelves. If the film fits in one of the existing shelves above without distorting its genre or format, reuse that EXACT shelf name. Do not mint near-duplicates (e.g. never mint 'Action Comedy' when 'Action' already houses the film's peers).
3. MINT ONLY WHEN GENUINELY NEW: Create a new 1-to-2 word shelf category combining tone and genre (e.g. 'Documentary', 'Action Comedy', 'Sci-Fi Odyssey', 'Crime Saga', 'Psychological Thriller', 'Intimate Drama', 'Gothic Horror') ONLY when no existing shelf fits without distortion.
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
Dialogue themes: {kw_str}{media_ctx}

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
    audio_layout: str | None = None,
    aspect_ratio: str | None = None,
) -> list[str]:
    """Resolve single, best-fit standardized cinematic rail for the title autonomously."""
    category = generate_cinematic_rail(
        title=title,
        genres=genres,
        synopsis=synopsis,
        dialogue_keywords=dialogue_keywords,
        existing_shelves=existing_shelves,
        audio_layout=audio_layout,
        aspect_ratio=aspect_ratio,
    )
    return [category]


def _shorten_chip_a(text: str) -> str:
    """Fit Chip A into 48 chars on a word boundary (callers pre-shorten
    'Title: Subtitle' known_for credits, mirroring admin suggestions)."""
    text = (text or "").strip()
    if len(text) > 48:
        text = text[:48].rsplit(" ", 1)[0]
    return text.strip().rstrip(",")


def _landmark_chip_a(name: str, known_for_hit: str) -> str:
    """Compose a 'Featuring Name ('Hit')' doc-subject chip within 48 chars."""
    cand = f"Featuring {name} ('{known_for_hit}')"
    if len(cand) > 48 and ":" in known_for_hit:
        cand = f"Featuring {name} ('{known_for_hit.split(':')[0].strip()}')"
    return _shorten_chip_a(cand)


def _assemble_chips(
    parsed: dict[str, Any],
    model: str,
    title: str,
    cast: list[str] | None,
    existing_hooks: list[str] | None,
) -> tuple[list[dict[str, str]], list[dict[str, str]]] | None:
    """Assemble Chip A/B + alternatives from a parsed Gemini JSON payload.

    Shared by the Vertex tier and the AI Studio REST tier. Returns None when
    the payload collides with an existing catalog hook or is incomplete, so
    callers fail over to the next model/tier.

    No post-hoc overrides here: Chip A correctness comes from the prompt +
    the ranked dossier, never from rewriting the model's answer. (The offline
    fallback has its own landmark branch for when no model is reachable.)
    """
    c_a = parsed.get("chipA", {}) if isinstance(parsed.get("chipA"), dict) else {}
    c_b = parsed.get("chipB", {}) if isinstance(parsed.get("chipB"), dict) else {}
    raw_alts = parsed.get("chipB_alternatives", [])
    if not isinstance(raw_alts, list):
        raw_alts = []

    chip_b_text = str(c_b.get("text", "")).strip()
    if _is_hook_colliding(chip_b_text, existing_hooks or []):
        log.warning("[GEMINI_CHIPS] Candidate hook '%s' collided with existing catalog hook. Retrying next model.", chip_b_text)
        return None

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
        if not isinstance(alt, dict):
            continue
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
        return result, alts_cleaned
    log.warning("[GEMINI_CHIPS] Model %s returned incomplete chips, trying next.", model)
    return None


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
            # Landmark subject: first cast member WITH a known_for credit, even
            # if ranking placed a dialogue-prominent extra first. This keeps
            # e.g. Nirmal Purja ('14 Peaks') ahead of single-mention names.
            landmark = next((c for c in t_cast if c.get("known_for")), None)
            if "doc" in shelf_str.lower() and landmark:
                chips.append({"text": _landmark_chip_a(landmark["name"], landmark["known_for"][0]), "icon": "user"})
            elif len(t_cast) >= 2 and (t_cast[0].get("popularity", 0) >= 5 or t_cast[0].get("known_for")):
                chips.append({"text": _shorten_chip_a(f"Starring {t_cast[0]['name']} & {t_cast[1]['name']}"), "icon": "user"})
            elif t_dirs and t_dirs[0].get("known_for"):
                chips.append({"text": _shorten_chip_a(f"From the Director of {t_dirs[0]['known_for'][0]}"), "icon": "clapperboard"})
            elif t_dirs:
                chips.append({"text": _shorten_chip_a(f"Directed by {t_dirs[0]['name']}"), "icon": "clapperboard"})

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
        dilemma_candidate = None

        # 1. Screenplay Dialogue Extraction (search for dramatic question or punchy quote)
        if dialogue_text:
            clauses = [c.strip() for c in dialogue_text.replace("\n", " ").split(".") if c.strip()]
            questions = [c for c in clauses if "?" in c and 15 <= len(c) <= 60]
            for q in questions:
                if not _is_hook_colliding(q, existing_hooks):
                    dilemma_candidate = q.strip().rstrip(".") + "?"
                    break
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

        # Generate 3 rich alternatives for admin customization:
        # Dramatic Stakes + Character Dilemma + Hostile World.
        alts.append({"text": hook_candidate[:60], "icon": hook_icon, "category": "Synthesized Hook"})
        if dialogue_keywords and len(dialogue_keywords) >= 2:
            stakes = f"The fight for {dialogue_keywords[0]} against {dialogue_keywords[1]}"[:60]
            alts.append({"text": stakes, "icon": "flame", "category": "Dramatic Stakes"})
        if dilemma_candidate:
            alts.append({"text": dilemma_candidate[:60], "icon": "zap", "category": "Character Dilemma"})
        elif dialogue_keywords and len(dialogue_keywords) >= 1:
            alts.append({"text": f"What would you sacrifice for {dialogue_keywords[0]}?"[:60], "icon": "zap", "category": "Character Dilemma"})
        if aspect:
            world = f"A world of {dialogue_keywords[0]} and {dialogue_keywords[1]}" if dialogue_keywords and len(dialogue_keywords) >= 2 else f"Inside the {aspect} canvas"
            alts.append({"text": world[:60], "icon": "film", "category": "Hostile World"})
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
        # Landmark subject star-line: computed from the ranked dossier (first
        # cast entry carrying a known_for credit), surfaced above the lists so
        # the Chip A rule below can point at one unambiguous name. Fully
        # data-driven — works for any future documentary subject.
        star_line = ""
        if "documentar" in shelf_str.lower():
            lm = next((c for c in talent_dossier.get("cast", []) if c.get("known_for")), None)
            if lm:
                lm_kf = lm["known_for"][0]
                if len(lm_kf) > 40 and ":" in lm_kf:
                    lm_kf = lm_kf.split(":")[0].strip()
                star_line = (
                    f"DOCUMENTARY LANDMARK SUBJECT (this film's defining real-world figure, "
                    f"headlines Chip A): {lm['name']} ('{lm_kf}')\n"
                )
        if d_items or c_items:
            dossier_section = "\nTALENT & CAREER PEDIGREE DOSSIER:\n" + star_line + "\n".join(d_items + c_items) + "\n"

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
   B. DEFINING / LANDMARK REAL-WORLD FIGURES (for documentaries: the dossier names the DOCUMENTARY LANDMARK SUBJECT explicitly — Chip A MUST be 'Featuring [Name] ('[Short Known Film]')' for them with Icon 'user' or 'compass'. Never substitute the director when a landmark subject is named.)
   C. DIRECTOR LANDMARK HIT: 'From [Director], director of [Hit Film]' (Icon: 'clapperboard') - ONLY if the full phrase is strictly <= 48 chars. If [Hit Film] is too long, use 'From the Director of [Short Hit]' or 'Directed by [Director]'.
   D. HOUSEHOLD AUTEUR DIRECTORS: 'Directed by [Director]' (Icon: 'clapperboard')
   CRITICAL: Chip A text must be a complete, grammatically whole phrase strictly <= 48 chars. NEVER output dangling phrases like 'director of' or 'director of Captain'.

  2. Chip B (Cinematic Hook & Dramatic Dilemma):
    Highlight the film's distinct visceral cinematic experience, moral question, or spoken character conflict.
    - PRIMARY DATA SOURCE: Synthesize the characters' SPOKEN SCREENPLAY DIALOGUE and the visual/audio atmosphere.
    - ABSOLUTE PROHIBITION: NEVER lazily copy or paraphrase generic TMDB plot overviews.
    - The hook MUST reveal the genuine dramatic tension or tactile craft discovered in the media analysis.
    - Style 1: A punchy dialogue-rooted dilemma (framing the central spoken conflict).
    - Style 2: A visceral sensory hook capturing the physical stakes and cinematic canvas.
    - Length: strictly <= 60 characters.
    - Icons: any valid single-word Lucide icon name. Prefer this curated set
      ('flame', 'sparkles', 'zap', 'shield', 'sword', 'popcorn', 'car',
      'compass', 'mountain', 'film', 'user', 'clapperboard', 'star', 'heart',
      'trophy', 'video'); only reach for another real Lucide name (e.g.
      'crown', 'ghost', 'waves', 'rocket', 'skull', 'anchor') when nothing on
      the list fits the hook. NEVER invent a name.

  3. Chip B Alternatives:
    Provide exactly 3 distinct, high-taste alternative hooks for Chip B (each <= 60 characters) with these exact categories:
    - Alt 1 (Dramatic Stakes): what is on the line if the hero fails — the cost of losing.
    - Alt 2 (Character Dilemma): the hero's impossible choice — two goods (or two evils) with no clean answer, phrased as tension, NEVER as a quoted line.
    - Alt 3 (Hostile World): the setting as adversary — the place, arena, or conditions actively working against the hero.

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
    {{"text": "...", "icon": "...", "category": "Dramatic Stakes"}},
    {{"text": "...", "icon": "...", "category": "Character Dilemma"}},
    {{"text": "...", "icon": "...", "category": "Hostile World"}}
  ]
}}"""

    # Tier 1: Vertex AI (GCP billing). Tier 2 below: AI Studio REST key.
    try:
        from app.analysis.vertex_client import vertex_configured, vertex_generate

        if vertex_configured():
            v_model, v_text = vertex_generate(prompt, temperature=0.5, max_tokens=350, response_json=True)
            if v_text:
                try:
                    v_parsed = _parse_gemini_json(v_text)
                except Exception as v_parse_exc:
                    log.warning("[GEMINI_CHIPS] Vertex payload unparseable (%s), falling back to REST tier.", v_parse_exc)
                    v_parsed = None
                if v_parsed is not None:
                    try:
                        assembled = _assemble_chips(v_parsed, f"vertex:{v_model}", title, cast, existing_hooks)
                    except Exception as v_build_exc:
                        log.warning("[GEMINI_CHIPS] Vertex chip build failed (%s), falling back to REST tier.", v_build_exc)
                        assembled = None
                    if assembled is not None:
                        result, alts_cleaned = assembled
                        return (result, alts_cleaned) if return_alternatives else result
    except Exception as v_exc:
        log.warning("[GEMINI_CHIPS] Vertex tier error for '%s': %s", title, v_exc)

    try:
        headers = {"Content-Type": "application/json"}
        payload = {
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {
                "temperature": 0.5,
                "maxOutputTokens": 512,
                "responseMimeType": "application/json",
                "thinkingConfig": {"thinkingBudget": 0},
            },
        }
        # Tier 2: AI Studio REST failover (see GEMINI_MODEL_ORDER). Per-model
        # errors (including malformed JSON) must NOT abort remaining models.
        models = _ordered_gemini_models()
        for model in models:
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"
            resp = _gemini_post(url, headers=headers, payload=payload, attempts=1 if len(models) > 1 else GEMINI_MAX_ATTEMPTS)
            if resp is None:
                _MODEL_COOLDOWN_UNTIL[model] = time.monotonic() + _MODEL_COOLDOWN_SECONDS
                continue
            if resp.status_code == 200:
                try:
                    data = resp.json()
                    candidates = data.get("candidates", [])
                    if candidates and "content" in candidates[0] and "parts" in candidates[0]["content"]:
                        raw_text = candidates[0]["content"]["parts"][0].get("text", "").strip()
                        parsed = _parse_gemini_json(raw_text)
                    else:
                        log.warning("[GEMINI_CHIPS] Model %s returned no candidates, trying next.", model)
                        continue
                except Exception as parse_exc:
                    log.warning("[GEMINI_CHIPS] Model %s returned unparseable JSON (%s), trying next.", model, parse_exc)
                    continue
                try:
                    assembled = _assemble_chips(parsed, model, title, cast, existing_hooks)
                except Exception as build_exc:
                    log.warning("[GEMINI_CHIPS] Model %s chip build failed (%s), trying next.", model, build_exc)
                    continue
                if assembled is not None:
                    result, alts_cleaned = assembled
                    return (result, alts_cleaned) if return_alternatives else result
                continue
            else:
                if resp.status_code in GEMINI_RETRYABLE_STATUS or resp.status_code == 404:
                    _MODEL_COOLDOWN_UNTIL[model] = time.monotonic() + _MODEL_COOLDOWN_SECONDS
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


