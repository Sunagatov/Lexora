import {review} from '../model/scheduling'

it('matches py-fsrs 6.3.4 without fuzz or learning steps, including a same-day miss', () => {
  let memory: ReturnType<typeof review> | undefined
  const day = 86_400_000
  for (const [elapsed, recalled, interval, stability, difficulty] of [
    [0, true, 2, 2.3065, 2.118104],
    [2, true, 11, 10.964332, 2.111214],
    [2, false, 3, 3.325286, 7.392238],
    [20, true, 17, 17.213183, 7.380074],
    [30, false, 2, 1.677753, 9.124077],
  ] as const) {
    memory = review(memory, elapsed * day, recalled)
    expect(memory.dueAt).toBe((elapsed + interval) * day)
    expect(memory.stability).toBeCloseTo(stability, 5)
    expect(memory.difficulty).toBeCloseTo(difficulty, 5)
  }
  expect(review(undefined, 0, false).dueAt).toBe(day)
})
