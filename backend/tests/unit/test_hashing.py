import hashlib
import json
import struct
from pathlib import Path

from app.services.hashing import compute_quick_hash_v1, compute_sha256_file

VECTORS_PATH = (
    Path(__file__).resolve().parents[3] / "docs" / "specs" / "quick-hash-vectors.json"
)


def _deterministic_bytes(size: int) -> bytes:
    if size == 0:
        return b""
    # Deterministic formula from §3.6.1: byte j = (j * 31 + 7) % 251
    # Cycle period is 251 because gcd(31, 251) == 1
    period = bytes((j * 31 + 7) % 251 for j in range(251))
    full, rem = divmod(size, 251)
    return period * full + period[:rem]


def test_quick_hash_v1_matches_normative_spec_and_vectors_file(tmp_path):
    assert VECTORS_PATH.exists(), f"Missing normative vectors file: {VECTORS_PATH}"
    vectors = json.loads(VECTORS_PATH.read_text(encoding="utf-8"))
    assert vectors["algorithm"] == "a2t-qh-v1"
    sizes_tested = []

    for vec in vectors["vectors"]:
        size = int(vec["size"])
        sizes_tested.append(size)
        path = tmp_path / f"sample_{size}.bin"
        # Write via chunks so even 73 MiB writes fast and tests real disk seeks
        period = bytes((j * 31 + 7) % 251 for j in range(251))
        chunk_unit = period * 4096  # ~1 MiB
        with path.open("wb") as fh:
            written = 0
            while written < size:
                remaining = size - written
                if remaining >= len(chunk_unit):
                    fh.write(chunk_unit)
                    written += len(chunk_unit)
                else:
                    fh.write(_deterministic_bytes(remaining))
                    written += remaining

        assert compute_quick_hash_v1(path) == vec["quick_hash"]
        assert compute_sha256_file(path) == vec["sha256"]

    assert sizes_tested == [
        0,
        1,
        1000,
        5 * 1024 * 1024,
        5 * 1024 * 1024 + 1,
        10 * 1024 * 1024 + 12345,
        73 * 1024 * 1024 + 999,
    ]


def test_quick_hash_algorithm_matches_reference_formula(tmp_path):
    data = _deterministic_bytes(6 * 1024 * 1024 + 17)
    p = tmp_path / "ref.bin"
    p.write_bytes(data)

    S = 1_048_576
    K = 5
    N = len(data)
    h = hashlib.sha256()
    h.update(b"a2t-qh-v1")
    h.update(struct.pack(">Q", N))
    for i in range(K):
        offset = (i * (N - S)) // (K - 1)
        h.update(data[offset : offset + S])
    expected = f"v1:{h.hexdigest()}"

    assert compute_quick_hash_v1(p) == expected
