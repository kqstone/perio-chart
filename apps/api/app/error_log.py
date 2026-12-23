"""In-memory ring buffer of recent WARNING+ log records.

The admin console's system-status page shows these without needing
filesystem access to service logs (web mode has none to offer).
Admin-only endpoint; messages are truncated and never include
request bodies or credentials by construction of our log calls.
"""

from __future__ import annotations

import logging
import threading
from collections import deque
from datetime import datetime, timezone

_MAX = 200
_buffer: deque[dict] = deque(maxlen=_MAX)
_lock = threading.Lock()
_installed = False


class _RingHandler(logging.Handler):
    def emit(self, record: logging.LogRecord) -> None:
        try:
            entry = {
                "at": datetime.fromtimestamp(
                    record.created, tz=timezone.utc
                ).isoformat(),
                "level": record.levelname,
                "logger": record.name,
                "message": record.getMessage()[:500],
            }
        except Exception:
            return
        with _lock:
            _buffer.append(entry)


def install() -> None:
    global _installed
    if _installed:
        return
    handler = _RingHandler(level=logging.WARNING)
    logging.getLogger().addHandler(handler)
    _installed = True


def recent(limit: int = 50) -> list[dict]:
    with _lock:
        items = list(_buffer)
    return list(reversed(items[-limit:]))
