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

    @property
    def model(self):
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
        return self._model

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


embedding_engine = EmbeddingEngine()
