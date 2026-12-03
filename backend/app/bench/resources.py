from __future__ import annotations

import ctypes
import os
import sys
import threading
import time
from typing import Any


def _fallback_rss_bytes() -> int:
    if sys.platform == "win32":
        class _ProcessMemoryCounters(ctypes.Structure):
            _fields_ = [
                ("cb", ctypes.c_ulong),
                ("PageFaultCount", ctypes.c_ulong),
                ("PeakWorkingSetSize", ctypes.c_size_t),
                ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t),
                ("PeakPagefileUsage", ctypes.c_size_t),
            ]

        counters = _ProcessMemoryCounters()
        counters.cb = ctypes.sizeof(_ProcessMemoryCounters)
        kernel32 = ctypes.windll.kernel32
        kernel32.GetCurrentProcess.restype = ctypes.c_void_p
        psapi = ctypes.windll.psapi
        psapi.GetProcessMemoryInfo.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_ulong]
        psapi.GetProcessMemoryInfo.restype = ctypes.c_int
        handle = kernel32.GetCurrentProcess()
        if psapi.GetProcessMemoryInfo(handle, ctypes.byref(counters), counters.cb):
            return int(counters.WorkingSetSize)
    return 0


class ResourceMonitor:
    """Background resource sampler tracking process+children RAM and optional NVML VRAM."""

    def __init__(self, interval_seconds: float = 0.05) -> None:
        self.interval_seconds = interval_seconds
        self.peak_ram_mb: float = 0.0
        self.peak_vram_mb: float | None = None
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._psutil: Any = None
        self._proc: Any = None
        self._nvml_handle: Any = None
        self._pynvml: Any = None

    def _sample_once(self) -> None:
        rss_bytes = 0
        if self._proc is not None:
            try:
                rss_bytes += int(self._proc.memory_info().rss)
                for child in self._proc.children(recursive=True):
                    try:
                        rss_bytes += int(child.memory_info().rss)
                    except Exception:  # noqa: BLE001
                        pass
            except Exception:  # noqa: BLE001
                rss_bytes = _fallback_rss_bytes()
        else:
            rss_bytes = _fallback_rss_bytes()

        ram_mb = rss_bytes / (1024.0 * 1024.0)
        if ram_mb > self.peak_ram_mb:
            self.peak_ram_mb = round(ram_mb, 2)

        if self._pynvml is not None and self._nvml_handle is not None:
            try:
                info = self._pynvml.nvmlDeviceGetMemoryInfo(self._nvml_handle)
                used_mb = round(info.used / (1024.0 * 1024.0), 2)
                if self.peak_vram_mb is None or used_mb > self.peak_vram_mb:
                    self.peak_vram_mb = used_mb
            except Exception:  # noqa: BLE001
                pass

    def _run(self) -> None:
        while not self._stop.is_set():
            self._sample_once()
            self._stop.wait(self.interval_seconds)

    def __enter__(self) -> ResourceMonitor:
        try:
            import psutil  # noqa: PLC0415

            self._psutil = psutil
            self._proc = psutil.Process(os.getpid())
        except ImportError:
            self._psutil = None
            self._proc = None

        try:
            import pynvml  # noqa: PLC0415

            pynvml.nvmlInit()
            self._pynvml = pynvml
            if pynvml.nvmlDeviceGetCount() > 0:
                self._nvml_handle = pynvml.nvmlDeviceGetHandleByIndex(0)
        except Exception:  # noqa: BLE001
            self._pynvml = None
            self._nvml_handle = None

        self._sample_once()
        self._stop.clear()
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=2.0)
            self._thread = None
        self._sample_once()
        if self._pynvml is not None:
            try:
                self._pynvml.nvmlShutdown()
            except Exception:  # noqa: BLE001
                pass
