"""Binary FSRS-6, using the default parameters from open-spaced-repetition.

Mirror frontend/stats/model/scheduling.ts. At 90% retention, the next
interval in days is stability. No fuzzing or intraday learning steps.
"""
from dataclasses import dataclass
from datetime import datetime, timedelta
from math import exp, expm1


@dataclass(frozen=True, slots=True)
class Memory:
    difficulty: float
    stability: float
    last_at: datetime
    due_at: datetime
    missed: bool


def review(previous: Memory | None, at: datetime, recalled: bool) -> Memory:
    rating = 3 if recalled else 1  # Good or Again
    if previous is None:
        stability = 2.3065 if recalled else 0.212
        difficulty = 7.4133 - exp(0.8334 * (rating - 1))
    else:
        d, s = previous.difficulty, previous.stability
        elapsed = (at - previous.last_at).days
        if elapsed < 1:
            factor = exp(0.5425 * (rating - 3 + 0.0912)) * s ** -0.0658
            stability = s * (max(1, factor) if recalled else factor)
        else:
            decay = -0.1542
            retention = (1 + (0.9 ** (1 / decay) - 1) * elapsed / s) ** decay
            if recalled:
                growth = exp(1.8722) * (11 - d) * s ** -0.1666 * expm1((1 - retention) * 0.796)
                stability = s * (1 + growth)
            else:
                stability = min(
                    1.4835 * d ** -0.0614 * ((s + 1) ** 0.2629 - 1) * exp((1 - retention) * 1.6483),
                    s / exp(0.5425 * 0.0912),
                )
        damped = d - (10 - d) * 3.0194 * (rating - 3) / 9
        difficulty = 0.001 * (7.4133 - exp(0.8334 * 3)) + 0.999 * damped
    stability = max(0.001, stability)
    days = max(1, min(36500, int(stability + 0.5)))
    due = at + timedelta(days=min(days, (datetime.max.date() - at.date()).days))
    return Memory(max(1, min(10, difficulty)), stability, at, due, not recalled)
