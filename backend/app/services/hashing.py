from __future__ import annotations

import hashlib
import struct
from pathlib import Path

QUICK_HASH_VERSION = "v1"
QUICK_HASH_TAG = b"a2t-qh-v1"
QUICK_HASH_SAMPLE_SIZE = 1_048_576  # 1 MiB
QUICK_HASH_SAMPLE_COUNT = 5
STREAM_READ_SIZE = 1_048_576


def compute_quick_hash_v1(path: Path) -> str:
    """Normative a2t-qh-v1 quick hash (§3.6.1).

    Reads at most 5 MiB across 5 evenly spaced 1 MiB windows regardless of file size.
    """
    total_size = path.stat().st_size
    h = hashlib.sha256()
    h.update(QUICK_HASH_TAG)
    h.update(struct.pack(">Q", total_size))

    with path.open("rb") as fh:
        if total_size <= QUICK_HASH_SAMPLE_COUNT * QUICK_HASH_SAMPLE_SIZE:
            while True:
                chunk = fh.read(STREAM_READ_SIZE)
                if not chunk:
                    break
                h.update(chunk)
        else:
            span = total_size - QUICK_HASH_SAMPLE_SIZE
            for i in range(QUICK_HASH_SAMPLE_COUNT):
                offset = (i * span) // (QUICK_HASH_SAMPLE_COUNT - 1)
                fh.seek(offset)
                remaining = QUICK_HASH_SAMPLE_SIZE
                while remaining > 0:
                    chunk = fh.read(min(STREAM_READ_SIZE, remaining))
                    if not chunk:
                        break
                    h.update(chunk)
                    remaining -= len(chunk)

    return f"{QUICK_HASH_VERSION}:{h.hexdigest()}"


def compute_sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(STREAM_READ_SIZE)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()
