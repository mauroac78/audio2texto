"""Standalone worker supervisor entrypoint: python -m app.worker."""
from __future__ import annotations

import signal
import sys

from app.core.config import get_settings
from app.core.logging import configure_logging
from app.core.worker_info import detect_gpu_name, write_worker_info
from app.db.session import create_db_engine, init_db
from app.models.manager import ModelManager
from app.worker.supervisor import WorkerSupervisor


def main() -> int:
    settings = get_settings()
    configure_logging(settings.log_level)
    ModelManager(settings).validate_startup()
    # Lets the API show the real device, precision and GPU (its own settings are not the worker's).
    write_worker_info(settings, gpu_name=detect_gpu_name(settings.device))

    engine = create_db_engine(settings.resolved_database_url)
    init_db(engine)
    supervisor = WorkerSupervisor(settings=settings, engine=engine)

    def _handle_signal(_signum, _frame) -> None:
        supervisor.stop()

    signal.signal(signal.SIGINT, _handle_signal)
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _handle_signal)

    try:
        supervisor.run_forever()
    finally:
        engine.dispose()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
