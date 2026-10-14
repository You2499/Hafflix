from __future__ import annotations

import json
import logging
import os
from pathlib import Path
from typing import Any

import numpy as np

log = logging.getLogger(__name__)

# Ensure Hugging Face cache is strictly project-local
PROJECT_CACHE_DIR = Path(__file__).resolve().parent.parent.parent / ".cache" / "huggingface"
os.environ.setdefault("HF_HOME", str(PROJECT_CACHE_DIR))

# High-impact cinematic micro-rail prototypes for Use Case 4 (Thematic Rails)
THEMATIC_RAIL_TAXONOMY: list[tuple[str, str]] = [
    (
        "High-Stakes & Adrenaline",
        "High-octane action, intense pursuit, explosive spectacle, thrilling danger, fast cars, and death-defying missions",
    ),
    (
        "Mind-Bending & Speculative",
        "Fascinating sci-fi concepts, cosmic mysteries, future technology, existential questions, and alternate realities",
    ),
    (
        "Gritty Crime & Underworld",
        "Organized crime syndicates, street detectives, corruption, tense investigations, gritty urban stakes, and heists",
    ),
    (
        "Psychological Suspense & Twists",
        "Paranoia, mind games, shocking plot twists, dark secrets, claustrophobic dread, and unraveling sanity",
    ),
    (
        "Survival & The Elements",
        "Extreme wilderness survival, man against raw nature, isolation, perilous environments, and sheer endurance",
    ),
    (
        "Intimate Character Studies",
        "Poignant personal journeys, deep human drama, emotional struggles, moving life experiences, and authentic relationships",
    ),
    (
        "Witty Escapes & Satire",
        "Sharp comedic timing, witty banter, eccentric characters, satirical humor, fun misadventures, and playful charm",
    ),
    (
        "Dark Atmosphere & Dread",
        "Eerie mysteries, gothic horror, supernatural occurrences, creeping shadows, haunted terror, and spine-chilling dread",
    ),
    (
        "Epic Quests & Sagas",
        "Grand scale adventures, sweeping journeys, monumental battles, kingdoms, destiny, and larger-than-life heroics",
    ),
    (
        "Intrigue, Secrets & Lies",
        "Espionage, conspiracies, undercover operations, betrayals, political games, and dangerous secrets",
    ),
    (
        "Bittersweet Heart & Romance",
        "Soulful romantic connections, tender moments, heartfelt longing, emotional chemistry, and poignant romance",
    ),
    (
        "Kinetic & Unhinged Fun",
        "Wild chaos, outrageous comedy, stylish violence, unhinged energy, and non-stop entertainment",
    ),
]


class EmbeddingEngine:
    """EmbeddingGemma 2 multimodal perception engine for Hafflix.

    - Uses the multimodal vision + text backbone of google/embeddinggemma-2
    - Truncates to 256 dimensions using Matryoshka Representation Learning (MRL)
    - Normalizes embeddings to unit length for direct dot-product cosine similarity
    - Runs in bfloat16 on Apple Silicon (MPS), CUDA GPU, or CPU
    """

    def __init__(self, model_id: str = "google/embeddinggemma-2", truncate_dim: int = 256) -> None:
        self.model_id = model_id
        self.truncate_dim = truncate_dim
        self._model = None
        import threading

        self._lock = threading.Lock()
        self._last_used = 0.0

    @property
    def model(self):
        import threading
        import time

        # Single-flight lazy init — concurrent encodes must never double-load 1.4G.
        if self._model is None:
            with self._lock:
                if self._model is None:
                    from sentence_transformers import SentenceTransformer
                    import torch

                    device = (
                        "mps"
                        if torch.backends.mps.is_available()
                        else ("cuda" if torch.cuda.is_available() else "cpu")
                    )
                    log.info("[EMBEDDING] Initializing EmbeddingGemma 2 (%s) on %s...", self.model_id, device)

                    # Multimodal initialization: loads vision + text encoders (audio_config None)
                    self._model = SentenceTransformer(
                        self.model_id,
                        device=device,
                        config_kwargs={"audio_config": None},
                        truncate_dim=self.truncate_dim,
                        model_kwargs={"torch_dtype": torch.bfloat16},
                    )
                    log.info("[EMBEDDING] EmbeddingGemma 2 multimodal (vision + text) ready.")
        try:
            import time as _t

            self._last_used = _t.monotonic()
        except Exception:
            pass
        return self._model

    def encode_locked(self, inputs: list[Any], normalize: bool = True) -> Any:
        """Thread-safe single-flight encode (text batch or image batch)."""
        with self._lock:
            return self.model.encode(inputs, normalize_embeddings=normalize)

    def maybe_unload_idle(self, idle_seconds: float = 600.0) -> bool:
        """Unload when idle longer than threshold. Returns True when unloaded."""
        import time as _t

        if self._model is None:
            return False
        if _t.monotonic() - (self._last_used or 0.0) < idle_seconds:
            return False
        with self._lock:
            if self._model is not None and _t.monotonic() - (self._last_used or 0.0) >= idle_seconds:
                self.unload()
                return True
        return False

    def unload(self) -> None:
        """Explicitly unload EmbeddingGemma 2 from RAM and clear Apple Silicon MPS / CUDA caches."""
        if self._model is not None:
            del self._model
            self._model = None
            import gc
            gc.collect()
            try:
                import torch
                if torch.backends.mps.is_available():
                    torch.mps.empty_cache()
                elif torch.cuda.is_available():
                    torch.cuda.empty_cache()
            except Exception:
                pass
            log.info("[EMBEDDING] EmbeddingGemma 2 unloaded from memory and GPU cache cleared.")

    def embed_movie_multimodal(
        self,
        title: str,
        synopsis: str | None = None,
        tagline: str | None = None,
        genres: list[str] | None = None,
        cast_names: list[str] | None = None,
        dialogue_text: str | None = None,
        dialogue_keywords: list[str] | None = None,
        keyframe_images: list[Any] | None = None,
        audio_info: dict[str, Any] | None = None,
        video_info: dict[str, Any] | None = None,
    ) -> tuple[list[float], list[str]]:
        """Embed a movie into a multimodal 256d vector fusing dialogue, narrative & scene vision."""
        from app.analysis.cluster_naming import resolve_organic_thematic_rails

        genre_str = ", ".join(genres) if genres else "none"
        cast_str = ", ".join(cast_names[:6]) if cast_names else "none"
        synopsis_str = (synopsis or "").strip()
        tagline_str = (tagline or "").strip()
        dialogue_str = (dialogue_text or "").strip()
        audio_layout = (audio_info or {}).get("layout") if audio_info else None
        aspect_ratio = (video_info or {}).get("aspect_ratio") if video_info else None

        document_text = f"{title}. {synopsis_str} "
        if tagline_str:
            document_text += f"Tagline: {tagline_str} "
        document_text += f"Genres: {genre_str}. Cast: {cast_str}."
        # Acoustic + canvas truth as text: the audio waveform encoder is not
        # loaded (text+vision setup), so the measured soundstage and framing
        # enter the vector through the document instead of being dropped.
        if audio_layout:
            document_text += f" Audio: {audio_layout}."
        if aspect_ratio:
            document_text += f" Visual canvas: {aspect_ratio}."
        if dialogue_str:
            document_text += f" Spoken Screenplay Dialogue: {dialogue_str[:1400]}."

        text_emb = self.model.encode(
            document_text,
            prompt_name="Document",
            normalize_embeddings=True,
        )
        text_vec = np.asarray(text_emb, dtype=np.float32)

        # Vision embedding from scene keyframes if available
        if keyframe_images and len(keyframe_images) > 0:
            try:
                img_embs = self.model.encode(keyframe_images, normalize_embeddings=True)
                vis_vec = np.mean(np.asarray(img_embs, dtype=np.float32), axis=0)
                vis_norm = np.linalg.norm(vis_vec)
                if vis_norm > 0:
                    vis_vec = vis_vec / vis_norm
                # Multimodal fusion: 65% narrative & dialogue truth, 35% cinematography vision
                fused = 0.65 * text_vec + 0.35 * vis_vec
                fused_norm = np.linalg.norm(fused)
                vec = fused / fused_norm if fused_norm > 0 else text_vec
            except Exception as e:
                log.warning("[EMBEDDING] Vision encoding fallback to text: %s", e)
                vec = text_vec
        else:
            vec = text_vec

        # Resolve organic micro-rails
        thematic_rails = resolve_organic_thematic_rails(
            title=title,
            vector=vec.tolist(),
            synopsis=synopsis,
            dialogue_keywords=dialogue_keywords,
            genres=genres,
            audio_layout=audio_layout,
            aspect_ratio=aspect_ratio,
        )

        return [round(float(x), 6) for x in vec.tolist()], thematic_rails

    def embed_movie_metadata(
        self,
        title: str,
        synopsis: str | None = None,
        tagline: str | None = None,
        genres: list[str] | None = None,
        cast_names: list[str] | None = None,
    ) -> tuple[list[float], list[str]]:
        """Backward-compatible metadata-only embedding method."""
        return self.embed_movie_multimodal(
            title=title,
            synopsis=synopsis,
            tagline=tagline,
            genres=genres,
            cast_names=cast_names,
        )

    def embed_texts(self, documents: list[str]) -> list[list[float]]:
        """Batch text-only embed (Tuner pool). Unit-norm 256d, 6dp. Thread-safe."""
        import numpy as np

        if not documents:
            return []
        embs = self.encode_locked(documents, normalize=True)
        arr = np.asarray(embs, dtype=np.float32)
        if arr.ndim == 1:
            arr = arr[None, :]
        out: list[list[float]] = []
        for row in arr:
            n = float(np.linalg.norm(row))
            v = row / n if n > 0 else row
            out.append([round(float(x), 6) for x in v.tolist()])
        return out

    def embed_tuner_title(
        self,
        document_text: str,
        poster_images: list[Any] | None = None,
    ) -> list[float]:
        """Tuner vector in the SAME 256d space: 0.65 text + 0.35 poster vision.

        Falls back to text-only when no art (same rule as catalog keyframes).
        Thread-safe via encode_locked.
        """
        import numpy as np

        text_emb = self.encode_locked([document_text], normalize=True)
        text_vec = np.asarray(text_emb, dtype=np.float32)[0]
        if poster_images:
            try:
                img_embs = self.encode_locked(poster_images, normalize=True)
                vis_vec = np.mean(np.asarray(img_embs, dtype=np.float32), axis=0)
                vis_norm = float(np.linalg.norm(vis_vec))
                if vis_norm > 0:
                    vis_vec = vis_vec / vis_norm
                fused = 0.65 * text_vec + 0.35 * vis_vec
                fused_norm = float(np.linalg.norm(fused))
                vec = fused / fused_norm if fused_norm > 0 else text_vec
            except Exception as e:
                log.warning("[EMBEDDING] Tuner vision fallback to text: %s", e)
                vec = text_vec
        else:
            vec = text_vec
        return [round(float(x), 6) for x in vec.tolist()]


def build_tuner_document(enriched: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    """Build the supercharged TMDB doc text + compact dossier from one enriched payload.

    Uses TMDB to its full extent: title/year/runtime/cert/tagline/genres/
    keywords/crew/cast+known_for/studio/countries/language/saga/reception/
    overview/review-excerpt. No hardcoding beyond field caps (top-N trims).
    Returns (doc_text, dossier).
    """
    import re

    def _str(v: Any) -> str:
        return str(v or "").strip()

    title = _str(enriched.get("title"))
    release_date = enriched.get("release_date") if isinstance(enriched.get("release_date"), str) else ""
    year = release_date[:4] if release_date and len(release_date) >= 4 else ""
    runtime = enriched.get("runtime")
    runtime_str = f"{int(runtime)}min" if isinstance(runtime, int) and runtime > 0 else ""
    tagline = _str(enriched.get("tagline"))
    overview = _str(enriched.get("overview"))
    genres = [str(g.get("name")) for g in (enriched.get("genres") or []) if isinstance(g, dict) and g.get("name")][:6]

    # Keywords (thematic atoms)
    kw: list[str] = []
    _kw = enriched.get("keywords")
    if isinstance(_kw, dict):
        for k in (_kw.get("keywords") or [])[:12]:
            if isinstance(k, dict) and k.get("name"):
                kw.append(str(k["name"]))
    elif isinstance(_kw, list):
        for k in _kw[:12]:
            if isinstance(k, dict) and k.get("name"):
                kw.append(str(k["name"]))

    # Credits: directors + top cast
    directors: list[str] = []
    cast_names: list[str] = []
    characters: list[str] = []
    _credits = enriched.get("credits")
    if isinstance(_credits, dict):
        for m in (_credits.get("crew") or []):
            if isinstance(m, dict) and m.get("job") == "Director" and m.get("name"):
                directors.append(str(m["name"]))
                if len(directors) >= 2:
                    break
        for m in (_credits.get("cast") or [])[:6]:
            if isinstance(m, dict) and m.get("name"):
                cast_names.append(str(m["name"]))
                if m.get("character"):
                    characters.append(str(m["character"]))

    # Certification (US first)
    cert = ""
    _rd = enriched.get("release_dates")
    if isinstance(_rd, dict):
        for r in (_rd.get("results") or []):
            if isinstance(r, dict) and r.get("iso_3166_1") == "US":
                for d in (r.get("release_dates") or []):
                    if isinstance(d, dict) and d.get("certification"):
                        cert = str(d["certification"])
                        break
                break

    # Collection / saga
    saga = ""
    _coll = enriched.get("belongs_to_collection")
    if isinstance(_coll, dict) and _coll.get("name"):
        saga = str(_coll["name"])

    # Studios / countries / languages
    studios = [str(c.get("name")) for c in (enriched.get("production_companies") or [])[:3] if isinstance(c, dict) and c.get("name")]
    countries = [str(c.get("iso_3166_1")) for c in (enriched.get("production_countries") or [])[:4] if isinstance(c, dict) and c.get("iso_3166_1")]
    langs = [str(v) for v in (enriched.get("spoken_languages") or [])[:4] if isinstance(v, dict) and (v.get("english_name") or v.get("iso_639_1"))] if isinstance(enriched.get("spoken_languages"), list) else []
    orig_lang = _str(enriched.get("original_language"))

    # Reception
    va = enriched.get("vote_average")
    vc = enriched.get("vote_count")
    reception = ""
    try:
        if isinstance(va, (int, float)) and float(va) > 0 and isinstance(vc, int):
            reception = f"{float(va):.1f} ({int(vc)} votes)"
    except Exception:
        reception = ""

    # Review excerpt (1 top review, trimmed to sentence-ish 400 chars)
    review_excerpt = ""
    _rev = enriched.get("reviews")
    if isinstance(_rev, dict):
        results = _rev.get("results") or []
        if results and isinstance(results[0], dict):
            content = _str(results[0].get("content"))
            content = re.sub(r"\s+", " ", content)[:400]
            review_excerpt = content

    # Neighbor titles (similar + recommendations) — pre-warm unowned graph
    neighbors: list[str] = []
    for key in ("similar", "recommendations"):
        block = enriched.get(key)
        if isinstance(block, dict):
            for item in (block.get("results") or [])[:6]:
                if isinstance(item, dict) and item.get("title"):
                    neighbors.append(str(item["title"]))

    parts = [f"{title}."]
    if year:
        parts.append(f"({year})")
    if runtime_str:
        parts.append(f"{runtime_str}.")
    if cert:
        parts.append(f"Tone: {cert}.")
    if tagline:
        parts.append(f"Tagline: {tagline}")
    if genres:
        parts.append(f"Genres: {', '.join(genres)}.")
    if kw:
        parts.append(f"Keywords: {', '.join(kw)}.")
    if directors:
        parts.append(f"Director: {', '.join(directors)}.")
    if cast_names:
        parts.append(f"Cast: {', '.join(cast_names)}.")
    if studios:
        parts.append(f"Studio: {', '.join(studios)}.")
    if countries:
        parts.append(f"Countries: {', '.join(countries)}.")
    if orig_lang or langs:
        parts.append(f"Language: {orig_lang or ''} {'/'.join(langs) if langs else ''}.".strip())
    if saga:
        parts.append(f"Saga: {saga}.")
    if reception:
        parts.append(f"Reception: {reception}.")
    if overview:
        parts.append(overview)
    if review_excerpt:
        parts.append(f"Audience note: {review_excerpt}")
    if neighbors:
        parts.append(f"Viewers of related also: {', '.join(dict.fromkeys(neighbors))}.")

    doc = re.sub(r"\s+", " ", " ".join(p for p in parts if p).strip())
    dossier = {
        "tmdb_id": enriched.get("id"),
        "title": title,
        "overview": overview,
        "release_date": release_date,
        "year": year,
        "runtime_min": runtime if isinstance(runtime, int) else None,
        "cert": cert,
        "genres": genres,
        "keywords": kw,
        "directors": directors,
        "cast": cast_names,
        "studios": studios,
        "saga": saga,
        "vote_average": va,
        "vote_count": vc,
        "poster_path": enriched.get("poster_path"),
        "backdrop_paths": [
            b.get("file_path")
            for b in (((enriched.get("images") or {}).get("backdrops") or [])[:2])
            if isinstance(b, dict) and b.get("file_path")
        ],
    }
    return doc, dossier


embedding_engine = EmbeddingEngine()
