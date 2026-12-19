// Binary FSRS-6 with 90% retention. Keep in sync with backend/stats/scheduling.py.
export const PRACTICE_SIZE = 10
const DAY = 86_400_000
type Memory = {difficulty: number; stability: number; lastAt: number; dueAt: number; missed: boolean}

export function review(previous: Memory | undefined, now: number, recalled: boolean): Memory {
  const rating = recalled ? 3 : 1
  let stability = recalled ? 2.3065 : 0.212
  let difficulty = 7.4133 - Math.exp(0.8334 * (rating - 1))
  if (previous) {
    const {difficulty: d, stability: s} = previous
    const elapsed = Math.floor((now - previous.lastAt) / DAY)
    if (elapsed < 1) {
      const factor = Math.exp(0.5425 * (rating - 3 + 0.0912)) * s ** -0.0658
      stability = s * (recalled ? Math.max(1, factor) : factor)
    } else {
      const decay = -0.1542
      const retention = (1 + (0.9 ** (1 / decay) - 1) * elapsed / s) ** decay
      if (recalled) {
        const growth = Math.exp(1.8722) * (11 - d) * s ** -0.1666 * Math.expm1((1 - retention) * 0.796)
        stability = s * (1 + growth)
      } else {
        stability = Math.min(
          1.4835 * d ** -0.0614 * ((s + 1) ** 0.2629 - 1) * Math.exp((1 - retention) * 1.6483),
          s / Math.exp(0.5425 * 0.0912),
        )
      }
    }
    const damped = d - (10 - d) * 3.0194 * (rating - 3) / 9
    difficulty = 0.001 * (7.4133 - Math.exp(0.8334 * 3)) + 0.999 * damped
  }
  stability = Math.max(0.001, stability)
  const days = Math.max(1, Math.min(36500, Math.round(stability)))
  return {difficulty: Math.max(1, Math.min(10, difficulty)), stability, lastAt: now, dueAt: now + days * DAY, missed: !recalled}
}
