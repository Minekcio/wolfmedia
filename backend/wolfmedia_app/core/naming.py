"""Batch-safe output filename renderer & common-root helper shared by Image and Media Forge."""

from __future__ import annotations

import os
from datetime import date
from pathlib import Path

from .fs_safe import sanitize_filename

_MODE_TAGS: dict[str, str] = {
    "target_mb": "compressed",
    "trim": "trim",
    "webm": "webm",
    "gif": "gif",
    "extract_audio": "audio",
    "normalize_audio": "norm",
}


def find_common_root(paths: list[Path]) -> Path | None:
    """Return the deepest common parent directory across paths (or None across different drives)."""
    if not paths:
        return None
    if len(paths) == 1:
        return paths[0].parent
    try:
        return Path(os.path.commonpath([str(p.parent) for p in paths]))
    except ValueError:
        return None


def render_batch_filename(
    src: Path,
    *,
    ext: str,
    index: int,
    total: int,
    pattern: str = "{name}",
    start_index: int = 1,
    mode: str = "",
    dimensions: tuple[int, int] | None = None,
    today: str | None = None,
) -> str:
    """Render a sanitized output filename with batch tokens and automatic collision protection.

    Supported tokens:
      {name}   - original file stem
      {index}  - zero-padded sequence number (001, 002...; expands to 4+ digits for large batches)
      {n}      - unpadded sequence number (1, 2...)
      {folder} - immediate parent folder name
      {date}   - YYYY-MM-DD
      {ext}    - output extension without dot
      {mode}   - conversion action tag (compressed, trim, webm, gif, audio, norm) or format
      {w}, {h}, {dims} - image output dimensions when available
    """
    clean_ext = ext.lstrip(".").lower() or "out"
    tpl = (pattern or "").strip() or "{name}"

    try:
        start = max(0, int(start_index))
    except (TypeError, ValueError):
        start = 1

    seq_num = start + max(0, index)
    max_num = start + max(0, total - 1)
    pad_width = max(3, len(str(max_num)))
    idx_padded = f"{seq_num:0{pad_width}d}"

    # Smart batch guard: if processing >1 files and template has no per-file token, append _{index}
    has_unique_token = any(tok in tpl for tok in ("{name}", "{index}", "{n}"))
    if total > 1 and not has_unique_token:
        tpl = f"{tpl}_{{index}}"

    folder_name = sanitize_filename(src.parent.name or "folder", fallback="folder", max_length=48)
    date_str = today or date.today().isoformat()
    mode_tag = _MODE_TAGS.get(mode, mode or clean_ext)
    w_str = str(dimensions[0]) if dimensions else ""
    h_str = str(dimensions[1]) if dimensions else ""
    dims_str = f"{w_str}x{h_str}" if dimensions else ""

    rendered = (
        tpl.replace("{name}", src.stem)
        .replace("{index}", idx_padded)
        .replace("{n}", str(seq_num))
        .replace("{folder}", folder_name)
        .replace("{date}", date_str)
        .replace("{ext}", clean_ext)
        .replace("{mode}", mode_tag)
        .replace("{dims}", dims_str)
        .replace("{w}", w_str)
        .replace("{h}", h_str)
    )
    rendered = rendered.strip(" _.-")
    if not rendered:
        rendered = f"{src.stem}_{idx_padded}" if total > 1 else src.stem
    return sanitize_filename(f"{rendered}.{clean_ext}")
