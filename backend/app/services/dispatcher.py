"""Waking the worker when a job may be ready (parte 2, Modal).

Locally and in Docker the worker polls the queue, so :class:`JobDispatcher` does nothing.
On Modal the GPU only runs when called: :class:`ModalJobDispatcher` starts the GPU function,
which takes jobs until the queue is empty and ends. Calling it too often is harmless.
"""

from __future__ import annotations

import re
import threading
from typing import Any

from app.core.logging import get_logger

logger = get_logger("app.services.dispatcher")

# Successful POSTs after which a job may be ready to run: a new job, a retried or resumed one,
# the queue resumed, or a cancelled job that another one was waiting for
READY_ROUTES = re.compile(
    r"^/api/v1/(?:jobs|jobs/from-existing|jobs/[^/]+/(?:cancel|resume|retry)"
    r"|uploads/[^/]+/complete|admin/queue/resume)/?$"
)


def may_make_a_job_ready(method: str, path: str, status_code: int) -> bool:
    # These routes answer 201 only for a job that was completed at once with an existing result
    if method != "POST" or not 200 <= status_code < 300 or status_code == 201:
        return False
    return READY_ROUTES.match(path) is not None


class JobDispatcher:
    """The worker polls the queue by itself."""

    def notify(self) -> None:
        return None


class ModalJobDispatcher(JobDispatcher):
    """Starts the GPU function unless a call to it is already waiting to run.

    With ``max_containers=1`` a running GPU takes the new job itself (it reloads before each
    one); a call waiting behind it covers the moment it finds the queue empty and ends.
    The periodic check on Modal starts the GPU anyway if a job was left in the queue.
    """

    def __init__(self, app_name: str, function_name: str) -> None:
        self.app_name = app_name
        self.function_name = function_name
        self._function: Any = None
        self._lock = threading.Lock()

    def _get_function(self) -> Any:
        if self._function is None:
            import modal

            self._function = modal.Function.from_name(self.app_name, self.function_name)
        return self._function

    def _spawn_if_none_waiting(self) -> None:
        with self._lock:
            try:
                fn = self._get_function()
                if fn.get_current_stats().backlog > 0:
                    return
                fn.spawn()
            except Exception:  # noqa: BLE001 - never fail the request; the periodic check retries
                logger.exception("Could not start the GPU function", extra={"event": "DISPATCH_FAILED"})

    def notify(self) -> None:
        threading.Thread(target=self._spawn_if_none_waiting, name="dispatch-gpu", daemon=True).start()


def create_job_dispatcher(mode: str, app_name: str, function_name: str) -> JobDispatcher:
    if mode == "modal":
        return ModalJobDispatcher(app_name, function_name)
    return JobDispatcher()
