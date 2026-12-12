from __future__ import annotations

import json
import subprocess
from pathlib import Path

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app
from app.worker.supervisor import WorkerSupervisor


def _wav_bytes(tmp_path: Path) -> bytes:
    wav = tmp_path / "sample.wav"
    proc = subprocess.run(
        ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", str(wav)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    return wav.read_bytes()


def test_segment_corrections_end_to_end(tmp_path: Path) -> None:
    settings = Settings(
        data_dir=tmp_path / "data",
        bootstrap_api_key="a2t_segment_edits_key_1234567890123456",
        embedded_worker=False,
        asr_backend="fake",
        diarization_backend="fake",
        default_whisper_model="tiny",
        allowed_models="tiny,base,small",
    )
    app = create_app(settings)
    headers = {"X-API-Key": settings.bootstrap_api_key}

    with TestClient(app) as client:
        created = client.post(
            "/api/v1/jobs",
            headers=headers,
            files={"file": ("interview.wav", _wav_bytes(tmp_path), "audio/wav")},
            data={"options": json.dumps({"model_size": "tiny", "enable_diarization": True})},
        )
        assert created.status_code == 202
        job_id = created.json()["id"]

        # Not editable until it finishes
        early = client.patch(f"/api/v1/jobs/{job_id}/segments/0", headers=headers, json={"text": "hola"})
        assert early.status_code == 409
        assert early.json()["error"]["code"] == "JOB_NOT_READY"

        assert WorkerSupervisor(settings=settings, engine=app.state.engine).process_one() is True

        result = client.get(f"/api/v1/jobs/{job_id}/result", headers=headers).json()
        assert result["revision"] == 0
        seg = result["segments"][0]
        speakers = [s["id"] for s in result["speakers"]]
        other = next(s for s in speakers if s != seg["speaker"])

        edited = client.patch(
            f"/api/v1/jobs/{job_id}/segments/{seg['id']}",
            headers=headers,
            json={"text": "Texto corregido a mano", "speaker": other, "base_revision": 0},
        )
        assert edited.status_code == 200, edited.text
        body = edited.json()
        assert body["revision"] == 1
        assert body["segment"]["text"].strip() == "Texto corregido a mano"
        assert body["segment"]["speaker"] == other
        assert body["segment"]["original"]["text"] == seg["text"]
        assert body["segment"]["edited_at"]
        assert "Texto corregido a mano" in body["full_text"]
        assert all(w["speaker"] == other for w in body["segment"]["words"])

        # The jobs list shows that the transcript was corrected by hand
        listed = client.get("/api/v1/jobs", headers=headers).json()["items"]
        assert next(j for j in listed if j["id"] == job_id)["edited_segments"] == 1
        assert client.get(f"/api/v1/jobs/{job_id}", headers=headers).json()["edited_segments"] == 1

        # The exports carry the correction
        txt = client.get(f"/api/v1/jobs/{job_id}/export?format=txt", headers=headers)
        assert "Texto corregido a mano" in txt.text

        # A stale window is refused instead of overwriting
        stale = client.patch(
            f"/api/v1/jobs/{job_id}/segments/{seg['id']}",
            headers=headers,
            json={"text": "otra versión", "base_revision": 0},
        )
        assert stale.status_code == 409
        assert stale.json()["error"]["code"] == "RESULT_CONFLICT"

        # Renaming speakers shares the same revision counter
        renamed = client.patch(
            f"/api/v1/jobs/{job_id}/speakers",
            headers=headers,
            json={"speaker_names": {other: "Laura"}, "base_revision": 1},
        )
        assert renamed.status_code == 200
        assert renamed.json()["revision"] == 2

        for bad in ({"text": "   "}, {"speaker": "SPEAKER_99"}, {}):
            r = client.patch(f"/api/v1/jobs/{job_id}/segments/{seg['id']}", headers=headers, json=bad)
            assert r.status_code == 422, bad
        missing = client.patch(f"/api/v1/jobs/{job_id}/segments/999", headers=headers, json={"text": "hola"})
        assert missing.status_code == 404

        # Discard hides it from exports; revert brings everything back
        discarded = client.patch(f"/api/v1/jobs/{job_id}/segments/{seg['id']}", headers=headers, json={"discarded": True})
        assert discarded.json()["segment"]["discarded"] is True
        txt2 = client.get(f"/api/v1/jobs/{job_id}/export?format=txt", headers=headers)
        assert "Texto corregido a mano" not in txt2.text

        reverted = client.post(f"/api/v1/jobs/{job_id}/segments/{seg['id']}/revert", headers=headers, json={})
        assert reverted.status_code == 200
        rseg = reverted.json()["segment"]
        assert rseg["text"] == seg["text"]
        assert rseg["speaker"] == seg["speaker"]
        assert "original" not in rseg and "discarded" not in rseg

        listed_after = client.get("/api/v1/jobs", headers=headers).json()["items"]
        assert next(j for j in listed_after if j["id"] == job_id)["edited_segments"] == 0

        again = client.post(f"/api/v1/jobs/{job_id}/segments/{seg['id']}/revert", headers=headers)
        assert again.status_code == 409

        # Voices: add one, give it a fragment, join it into another and bring it back
        base = client.get(f"/api/v1/jobs/{job_id}/result", headers=headers).json()
        added = client.post(
            f"/api/v1/jobs/{job_id}/speakers",
            headers=headers,
            json={"name": "Carla", "base_revision": base["revision"]},
        )
        assert added.status_code == 201
        new_id = added.json()["speaker_id"]
        assert any(s["id"] == new_id and s.get("name") == "Carla" for s in added.json()["result"]["speakers"])
        moved = client.patch(
            f"/api/v1/jobs/{job_id}/segments/{seg['id']}", headers=headers, json={"speaker": new_id}
        )
        assert moved.status_code == 200

        in_use = client.post(f"/api/v1/jobs/{job_id}/speakers/{new_id}/delete", headers=headers, json={})
        assert in_use.status_code == 409 and in_use.json()["error"]["code"] == "SPEAKER_IN_USE"

        merged = client.post(
            f"/api/v1/jobs/{job_id}/speakers/merge", headers=headers, json={"from": new_id, "into": other}
        )
        assert merged.status_code == 200
        body = merged.json()
        assert body["moved_segments"] == 1
        assert all(s["id"] != new_id for s in body["result"]["speakers"])
        assert body["result"]["speaker_merges"][0]["from"] == new_id

        undone = client.post(f"/api/v1/jobs/{job_id}/speakers/merge/undo", headers=headers, json={"from": new_id})
        assert undone.status_code == 200
        restored = next(s for s in undone.json()["result"]["segments"] if s["id"] == seg["id"])
        assert restored["speaker"] == new_id

        empty = client.post(f"/api/v1/jobs/{job_id}/speakers", headers=headers, json={})
        empty_id = empty.json()["speaker_id"]
        gone = client.post(f"/api/v1/jobs/{job_id}/speakers/{empty_id}/delete", headers=headers)
        assert gone.status_code == 200
        assert all(s["id"] != empty_id for s in gone.json()["result"]["speakers"])

        # "Lo dice…": give the last word of a fragment to another voice, then rejoin it
        current = client.get(f"/api/v1/jobs/{job_id}/result", headers=headers).json()
        target = next(s for s in current["segments"] if len(s.get("words") or []) >= 2)
        last = len(target["words"]) - 1
        split = client.post(
            f"/api/v1/jobs/{job_id}/segments/{target['id']}/split",
            headers=headers,
            json={"from_word": last, "to_word": last, "speaker": new_id, "base_revision": current["revision"]},
        )
        assert split.status_code == 200, split.text
        part_ids = split.json()["segment_ids"]
        assert len(part_ids) == 2 and part_ids[0] == target["id"]
        parts = [s for s in split.json()["result"]["segments"] if s["id"] in part_ids]
        assert [p["speaker"] for p in parts] == [target["speaker"], new_id]
        assert client.get(f"/api/v1/jobs/{job_id}", headers=headers).json()["edited_segments"] >= 1

        rejoined = client.post(f"/api/v1/jobs/{job_id}/segments/{part_ids[1]}/revert", headers=headers, json={})
        assert rejoined.status_code == 200
        assert rejoined.json()["segment"]["id"] == target["id"]
        assert rejoined.json()["removed_segment_ids"] == [part_ids[1]]
        assert rejoined.json()["segment"]["text"] == target["text"]
