import asyncio
import logging
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from app import main


@pytest.mark.parametrize("status,duration,expected", [
    (503, 0.01, logging.ERROR),
    (500, 1.0, logging.ERROR),
    (200, 0.01, logging.DEBUG),
    (200, 1.0, logging.WARNING),
    (401, 0.01, logging.DEBUG),
])
def test_response_status_takes_priority_over_latency(monkeypatch, status, duration, expected):
    clock = iter([0, duration])
    monkeypatch.setattr(main.time, "perf_counter", lambda: next(clock))
    logger = Mock()
    monkeypatch.setattr(main, "access_logger", logger)
    request = SimpleNamespace(
        headers={}, method="GET", url=SimpleNamespace(path="/fixture"),
        state=SimpleNamespace(), scope={},
    )

    async def next_response(_):
        return SimpleNamespace(status_code=status, headers={})

    response = asyncio.run(main.add_request_logging_context(request, next_response))
    assert response.status_code == status
    assert logger.log.call_args.args[0] == expected
    assert logger.log.call_args.kwargs["extra"]["status_code"] == status
    assert main.get_request_context() == {}
