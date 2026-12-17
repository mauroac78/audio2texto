from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
from datetime import datetime, timedelta, timezone

from sqlalchemy import select

from app.core.config import get_settings
from app.core.security import (
    active_admin_ids,
    create_api_key,
    list_api_keys,
    revoke_api_key,
    set_api_key_role,
)
from app.db.models import API_KEY_ROLES, Job, TERMINAL_JOB_STATUSES
from app.db.session import create_db_engine, create_session_factory, init_db


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m app.cli", description="Audio2text CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    keys_p = sub.add_parser("keys", help="Manage API keys")
    keys_sub = keys_p.add_subparsers(dest="keys_action", required=True)
    create_p = keys_sub.add_parser("create", help="Create a new API key")
    create_p.add_argument("--label", required=True, help="Human-readable label")
    create_p.add_argument(
        "--admin", action="store_true", help="Administrator: sees every job, manages keys and the queue"
    )
    keys_sub.add_parser("list", help="List API keys")
    revoke_p = keys_sub.add_parser("revoke", help="Revoke an API key by ID")
    revoke_p.add_argument("key_id", help="API key UUID")
    role_p = keys_sub.add_parser("set-role", help="Make an existing key an administrator or a user")
    role_p.add_argument("key_id", help="API key UUID")
    role_p.add_argument("role", choices=API_KEY_ROLES)

    jobs_p = sub.add_parser("jobs", help="Manage stored jobs")
    jobs_sub = jobs_p.add_subparsers(dest="jobs_action", required=True)
    purge_p = jobs_sub.add_parser("purge", help="Purge terminal jobs older than N days")
    purge_p.add_argument("--older-than-days", type=int, default=30)

    sub.add_parser("doctor", help="Check local environment (Python, FFmpeg, SQLite, disk)")

    lic_p = sub.add_parser("licenses", help="License compliance reports")
    lic_sub = lic_p.add_subparsers(dest="licenses_action", required=True)
    lic_sub.add_parser("report", help="Generate Markdown license inventory")

    return parser


def _cmd_doctor() -> int:
    settings = get_settings()
    ffmpeg_path = shutil.which("ffmpeg")
    ffprobe_path = shutil.which("ffprobe")
    ffmpeg_ver = "missing"
    if ffmpeg_path:
        proc = subprocess.run(
            [ffmpeg_path, "-version"], capture_output=True, text=True, timeout=10, check=False
        )
        if proc.returncode == 0 and proc.stdout:
            ffmpeg_ver = proc.stdout.splitlines()[0]

    data_dir = settings.resolved_data_dir
    data_dir.mkdir(parents=True, exist_ok=True)
    usage = shutil.disk_usage(data_dir)
    print(f"Python:  {sys.version.split()[0]}")
    print(f"FFmpeg:  {ffmpeg_ver}")
    print(f"ffprobe: {ffprobe_path or 'missing'}")
    print(f"DataDir: {data_dir} (free: {usage.free / (1024 ** 3):.2f} GiB)")
    print(f"Device:  {settings.device} ({settings.compute_type})")
    print(f"AllowNC: {settings.allow_noncommercial_models}")
    return 0 if (ffmpeg_path and ffprobe_path) else 1


def _warn_if_no_admin(session) -> None:
    if not active_admin_ids(session):
        print(
            "Warning: there is no active administrator key. Create one with "
            "'keys create --label NAME --admin' or 'keys set-role KEY_ID admin'.",
            file=sys.stderr,
        )


def main(argv: list[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)
    settings = get_settings()

    if args.command == "doctor":
        return _cmd_doctor()

    if args.command == "licenses" and args.licenses_action == "report":
        from app.models.manager import ModelManager

        manager = ModelManager(settings)
        print(manager.generate_licenses_markdown())
        return 0

    engine = create_db_engine(settings.resolved_database_url)
    init_db(engine)
    Session = create_session_factory(engine)
    try:
        with Session() as session:
            if args.command == "keys":
                if args.keys_action == "create":
                    record, raw = create_api_key(
                        session, label=args.label, role="admin" if args.admin else None
                    )
                    print(f"Created key {record.id} ({record.label}, {record.role})")
                    print(f"API Key (shown once): {raw}")
                    return 0
                if args.keys_action == "list":
                    keys = list_api_keys(session)
                    for k in keys:
                        state = "active" if k.is_active else "revoked"
                        print(f"{k.id}  {k.key_prefix}  {state:7s}  {k.role:5s}  {k.label}")
                    return 0
                if args.keys_action == "revoke":
                    ok = revoke_api_key(session, args.key_id)
                    if not ok:
                        print(f"Key not found: {args.key_id}", file=sys.stderr)
                        return 1
                    print(f"Key revoked: {args.key_id}")
                    _warn_if_no_admin(session)
                    return 0
                if args.keys_action == "set-role":
                    changed = set_api_key_role(session, args.key_id, args.role)
                    if changed is None:
                        print(f"Key not found: {args.key_id}", file=sys.stderr)
                        return 1
                    print(f"Key {changed.id} ({changed.label}) is now {changed.role}")
                    _warn_if_no_admin(session)
                    return 0

            if args.command == "jobs" and args.jobs_action == "purge":
                cutoff = datetime.now(timezone.utc) - timedelta(days=args.older_than_days)
                old_jobs = list(
                    session.scalars(
                        select(Job).where(
                            Job.status.in_(TERMINAL_JOB_STATUSES), Job.created_at < cutoff
                        )
                    ).all()
                )
                for job in old_jobs:
                    job_dir = settings.resolved_data_dir / "jobs" / job.id
                    if job_dir.exists():
                        shutil.rmtree(job_dir, ignore_errors=True)
                    session.delete(job)
                session.commit()
                print(f"Purged {len(old_jobs)} terminal jobs.")
                return 0
    finally:
        engine.dispose()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
