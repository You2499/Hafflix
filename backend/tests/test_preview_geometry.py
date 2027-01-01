from PIL import Image

from app.analysis.preview_geometry import (
    FULL,
    measure_insets,
    preview_crops,
    preview_index,
    tile_size,
)


def test_tile_sizes_preserve_nonstandard_aspects():
    assert tile_size(3840, 2160) == (480, 270)
    assert tile_size(1920, 802) == (480, 200)
    assert tile_size(640, 480) == (480, 360)
    assert tile_size(1080, 1920) == (270, 480)


def test_mattes_require_consensus_and_protect_full_frame_scenes():
    frame = Image.new("RGB", (480, 270))
    frame.paste("white", (0, 35, 480, 236))
    crop = measure_insets(frame)
    assert crop == (0, 35, 0, 34)
    assert preview_crops([crop, None, FULL], 480, 270) == [FULL] * 3
    assert preview_crops([crop] * 4 + [None, FULL], 480, 270) == [crop] * 5 + [FULL]
    assert preview_crops([None] * 8, 480, 270) == [FULL] * 8
    assert preview_crops([(0, 65, 0, 2)] * 8, 480, 270) == [FULL] * 8


def test_pillarbox_note_leaves_original_webvtt_cues_unchanged():
    frame = Image.new("RGB", (480, 270))
    frame.paste("white", (60, 0, 420, 270))
    crop = measure_insets(frame)
    entries = [f"{i} --> {i + 1}\ns.webp#xywh={480 * i},0,480,270" for i in range(4)]
    index = preview_index(entries, [crop] * 3 + [FULL], 480, 270, 5)
    assert "NOTE preview-crop=60,0,60,0" in index
    assert "NOTE preview-crop=0,0,0,0" in index
    assert [e for e in index.strip().split("\n\n") if "-->" in e] == entries
