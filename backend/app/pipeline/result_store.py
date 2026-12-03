from __future__ import annotations

import json
import os
from pathlib import Path

from app.pipeline.types import JobResultPayload


def write_result_json(path: Path, payload: JobResultPayload) -> None:
    """Atomically persist result.json via .tmp -> fsync -> os.replace (§3.2-2)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(".json.tmp")
    serialized = json.dumps(payload.to_dict(include_words=True), ensure_ascii=False, indent=2) + "\n"
    with tmp_path.open("w", encoding="utf-8") as fh:
        fh.write(serialized)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp_path, path)


def read_result_json(path: Path) -> JobResultPayload:
    raw = json.loads(path.read_text(encoding="utf-8"))
    return JobResultPayload.from_dict(raw)
