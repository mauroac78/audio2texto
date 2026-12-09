from datetime import datetime, timedelta, timezone

from app.api.schemas import JobSummary


def _summary(created: datetime) -> JobSummary:
    return JobSummary(
        id="j1", status="completed", progress_pct=100, original_filename="a.wav",
        created_at=created, updated_at=created,
    )


def test_naive_db_datetimes_are_serialized_as_utc():
    """SQLite drops tzinfo; without an explicit offset browsers read the value as local time."""
    payload = _summary(datetime(2026, 12, 9, 17, 0, 31)).model_dump(mode="json")
    assert payload["created_at"] in ("2026-12-09T17:00:31Z", "2026-12-09T17:00:31+00:00")


def test_aware_datetimes_are_normalized_to_utc():
    art = timezone(timedelta(hours=-3))
    payload = _summary(datetime(2026, 12, 9, 14, 0, 31, tzinfo=art)).model_dump(mode="json")
    assert payload["created_at"] in ("2026-12-09T17:00:31Z", "2026-12-09T17:00:31+00:00")


def test_job_summary_exposes_started_and_completed_at_as_utc():
    """The jobs list needs started_at to show elapsed processing time for running jobs."""
    from app.db.models import Job
    from app.services.jobs import job_to_summary

    job = Job(
        id="j2", status="running", stage="transcribing", progress_pct=40,
        original_filename="a.mp4", file_size_bytes=1, options={},
        created_at=datetime(2026, 12, 9, 19, 0, 0), updated_at=datetime(2026, 12, 9, 19, 1, 0),
        started_at=datetime(2026, 12, 9, 19, 0, 30), completed_at=None,
    )
    payload = job_to_summary(job).model_dump(mode="json")
    assert payload["started_at"] in ("2026-12-09T19:00:30Z", "2026-12-09T19:00:30+00:00")
    assert payload["completed_at"] is None
