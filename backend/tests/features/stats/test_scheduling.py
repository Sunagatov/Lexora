from datetime import UTC, datetime, timedelta

import pytest

from app.features.stats.scheduling import review


def test_binary_fsrs_vectors():
    # py-fsrs 6.3.4, no learning/relearning steps, no fuzzing.
    start = datetime(2026, 1, 1, tzinfo=UTC)
    memory = None
    for day, recalled, interval, stability, difficulty in [
        (0, True, 2, 2.3065, 2.118104),
        (2, True, 11, 10.964332, 2.111214),
        (2, False, 3, 3.325286, 7.392238),
        (20, True, 17, 17.213183, 7.380074),
        (30, False, 2, 1.677753, 9.124077),
    ]:
        now = start + timedelta(days=day)
        memory = review(memory, now, recalled)
        assert memory.due_at == now + timedelta(days=interval)
        assert memory.stability == pytest.approx(stability)
        assert memory.difficulty == pytest.approx(difficulty)
        assert memory.missed is not recalled
    assert review(None, start, False).due_at == start + timedelta(days=1)
