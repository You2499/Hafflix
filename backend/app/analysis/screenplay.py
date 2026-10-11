from __future__ import annotations

import logging
import re
from collections import Counter
from pathlib import Path

log = logging.getLogger(__name__)

# Common subtitle fillers, sound effects and non-dialogue tokens to ignore
_STOPWORDS = {
    "a", "about", "above", "after", "again", "against", "all", "am", "an", "and", "any", "are",
    "aren't", "as", "at", "be", "because", "been", "before", "being", "below", "between", "both",
    "but", "by", "can't", "cannot", "could", "couldn't", "did", "didn't", "do", "does", "doesn't",
    "doing", "don't", "down", "during", "each", "few", "for", "from", "further", "had", "hadn't",
    "has", "hasn't", "have", "haven't", "having", "he", "he'd", "he'll", "he's", "her", "here",
    "here's", "hers", "herself", "him", "himself", "his", "how", "how's", "i", "i'd", "i'll",
    "i'm", "i've", "if", "in", "into", "is", "isn't", "it", "it's", "its", "itself", "let's",
    "me", "more", "most", "mustn't", "my", "myself", "no", "nor", "not", "of", "off", "on",
    "once", "only", "or", "other", "ought", "our", "ours", "ourselves", "out", "over", "own",
    "same", "shan't", "she", "she'd", "she'll", "she's", "should", "shouldn't", "so", "some",
    "such", "than", "that", "that's", "the", "their", "theirs", "them", "themselves", "then",
    "there", "there's", "these", "they", "they'd", "they'll", "they're", "they've", "this",
    "those", "through", "to", "too", "under", "until", "up", "very", "was", "wasn't", "we",
    "we'd", "we'll", "we're", "we've", "were", "weren't", "what", "what's", "when", "when's",
    "where", "where's", "which", "while", "who", "who's", "whom", "why", "why's", "with",
    "won't", "would", "wouldn't", "you", "you'd", "you'll", "you're", "you've", "your", "yours",
    "yourself", "yourselves", "yeah", "yes", "oh", "okay", "um", "uh", "hey", "well", "walk",
}


def parse_vtt_dialogue(vtt_path: Path) -> list[str]:
    """Parse a WebVTT subtitle track into clean spoken dialogue lines."""
    if not vtt_path.is_file():
        return []

    try:
        content = vtt_path.read_text(encoding="utf-8", errors="replace")
    except Exception as exc:
        log.warning("[SCREENPLAY] Failed to read VTT %s: %s", vtt_path, exc)
        return []

    lines: list[str] = []
    seen: set[str] = set()

    for raw_line in content.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("WEBVTT") or "-->" in line or line.isdigit():
            continue
        # Strip HTML/style tags (e.g. <i>, <b>, <c.color>)
        clean = re.sub(r"<[^>]+>", "", line).strip()
        # Skip bracketed sound cues e.g. [screaming], (gasps)
        if (clean.startswith("[") and clean.endswith("]")) or (clean.startswith("(") and clean.endswith(")")):
            continue
        if len(clean) > 2 and clean not in seen:
            seen.add(clean)
            lines.append(clean)

    return lines


def distill_screenplay(lines: list[str], max_words: int = 400) -> tuple[str, list[str]]:
    """Distill dialogue lines into narrative summary and key thematic phrases.

    Returns:
        (narrative_distillation_text, top_thematic_keywords)
    """
    if not lines:
        return "", []

    # Chronological acts sampling: Beginning (exposition), Middle (rising tension), End (climax)
    n = len(lines)
    act1 = lines[: int(n * 0.25)]
    act2 = lines[int(n * 0.25) : int(n * 0.75)]
    act3 = lines[int(n * 0.75) :]

    # Extract substantive phrases from acts
    sampled_dialogue = (
        act1[:12] + ["..."] + act2[len(act2) // 2 - 6 : len(act2) // 2 + 6] + ["..."] + act3[-12:]
    )
    distilled_text = " ".join(sampled_dialogue)

    # Word frequency for substantive thematic concepts (nouns / adjectives)
    words = []
    for line in lines:
        tokens = re.findall(r"\b[a-zA-Z]{3,}\b", line.lower())
        words.extend([t for t in tokens if t not in _STOPWORDS])

    counts = Counter(words)
    # Get top 8 thematic keywords
    top_keywords = [word.capitalize() for word, cnt in counts.most_common(8)]

    # Cap word length
    words_summary = distilled_text.split()
    if len(words_summary) > max_words:
        distilled_text = " ".join(words_summary[:max_words])

    return distilled_text, top_keywords
