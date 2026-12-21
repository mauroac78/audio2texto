"""Waking the worker when a job may be ready (parte 2, Modal).

Locally and in Docker the worker polls the queue, so :class:`JobDispatcher` does nothing.
On Modal the GPU only runs when called: :class:`ModalJobDispatcher` starts the GPU function,
which takes jobs until the queue is empty and ends. Up to ``max_gpus`` run at once, one job each.
Calling it too often is harmless.
"""

from __future__ import annotations

import re
import threading
from collections.abc import Callable
from typing import Any

from app.core.logging import get_logger

logger = get_logger("app.services.dispatcher")

# Successful POSTs after which a job may be ready to run: a new job, a retried or resumed one,
# the queue resumed, or a cancelled job that another one was waiting for
READY_ROUTES = re.compile(
    r"^/api/v1/(?:jobs|jobs/from-existing|jobs/[^/]+/(?:cancel|resume|retry|translate)"
    r"|uploads/[^/]+/complete|admin/queue/resume)/?$"
)


def may_make_a_job_ready(method: str, path: str, status_code: int) -> bool:
    # These routes answer 201 only for a job that was completed at once with an existing result
    if method != "POST" or not 200 <= status_code < 300 or status_code == 201:
        return False
    return READY_ROUTES.match(path) is not None


def start_gpus(function: Any, ready_jobs: int, max_gpus: int) -> int:
    """Start the GPU function for the jobs that nobody is about to take, and return how many calls.

    ``backlog`` counts the calls that have not started yet: each one will take a job. Two jobs sent
    together need two, even if the first call is still waiting for its GPU. While every GPU is busy
    a call waits behind them, which covers the moment one finds the queue empty and ends.
    """
    wanted = min(ready_jobs, max_gpus)
    if wanted < 1:
        return 0
    missing = max(0, wanted - int(function.get_current_stats().backlog))
    for _ in range(missing):
        function.spawn()
    return missing


class JobDispatcher:
    """The worker polls the queue by itself."""

    def notify(self) -> None:
        return None


class ModalJobDispatcher(JobDispatcher):
    """Starts the GPU function, see :func:`start_gpus`.

    The periodic check on Modal starts the GPU anyway if a job was left in the queue.
    """

    def __init__(
        self, app_name: str, function_name: str, ready_jobs: Callable[[], int], max_gpus: int = 1
    ) -> None:
        self.app_name = app_name
        self.function_name = function_name
        self.ready_jobs = ready_jobs
        self.max_gpus = max_gpus
        self._function: Any = None
        self._lock = threading.Lock()

    def _get_function(self) -> Any:
        if self._function is None:
            import modal

            self._function = modal.Function.from_name(self.app_name, self.function_name)
        return self._function

    def _start_missing(self) -> None:
        with self._lock:
            try:
                start_gpus(self._get_function(), self.ready_jobs(), self.max_gpus)
            except Exception:  # noqa: BLE001 - never fail the request; the periodic check retries
                logger.exception("Could not start the GPU function", extra={"event": "DISPATCH_FAILED"})

    def notify(self) -> None:
        threading.Thread(target=self._start_missing, name="dispatch-gpu", daemon=True).start()


def create_job_dispatcher(
    mode: str, app_name: str, function_name: str, ready_jobs: Callable[[], int], max_gpus: int = 1
) -> JobDispatcher:
    if mode == "modal":
        return ModalJobDispatcher(app_name, function_name, ready_jobs, max_gpus)
    return JobDispatcher()
