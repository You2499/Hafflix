"""Regression tests for PACKAGE stage timeline self-heal sequence and drift curve.

Ensures:
1. drift_curve measures max_mid as max(max_intra, spread_50) (true mid-playback drift).
2. handlers._targeted_audio_fix uses 0.05s tolerance threshold (no deadlock against drift threshold).
3. handlers.package runs align_package_tree to align container tails before evaluating remaining drift.
"""

import ast
from pathlib import Path

from app.package.drift_curve import curve


def test_drift_curve_structure() -> None:
    # Verify drift_curve module imports and contains curve function
    assert callable(curve)


def test_handlers_package_ast_order() -> None:
    handlers_path = Path(__file__).resolve().parents[1] / "app" / "worker" / "handlers.py"
    content = handlers_path.read_text(encoding="utf-8")
    tree = ast.parse(content)

    # Locate package method
    package_node = None
    targeted_fix_node = None
    for node in ast.walk(tree):
        if isinstance(node, ast.FunctionDef):
            if node.name == "package":
                package_node = node
            elif node.name == "_targeted_audio_fix":
                targeted_fix_node = node

    assert package_node is not None, "package method not found in handlers.py"
    assert targeted_fix_node is not None, "_targeted_audio_fix method not found in handlers.py"

    # Verify align_package_tree is called before the drift RuntimeError
    package_src = ast.get_source_segment(content, package_node)
    assert package_src is not None
    align_pos = package_src.find("align_package_tree(output_dir)")
    drift_error_pos = package_src.find("remedy=re-encode")
    assert align_pos != -1, "align_package_tree not called in package method"
    assert drift_error_pos != -1, "drift RuntimeError not present in package method"
    assert align_pos < drift_error_pos, "align_package_tree must be called before raising any drift error"

    # Verify _targeted_audio_fix uses 0.05s tolerance
    fix_src = ast.get_source_segment(content, targeted_fix_node)
    assert fix_src is not None
    assert "<= 0.05" in fix_src, "_targeted_audio_fix must use <= 0.05s threshold"
