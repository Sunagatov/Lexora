import {act, render} from '@testing-library/react'
import {MemoryRouter} from 'react-router-dom'
import {afterEach, expect, it, vi} from 'vitest'
import {UsageTracker} from '../components/UsageTracker'
import {recordUsageEvent} from '../api/statsApi'

vi.mock('../api/statsApi', () => ({recordUsageEvent: vi.fn()}))
vi.mock('@/features/auth/lib/redirectIfUnauthorized', () => ({redirectIfUnauthorized: vi.fn()}))

afterEach(() => {vi.useRealTimers()})

it.each(['pagehide', 'visibilitychange'])('records all eight foreground seconds on %s', async event => {
  vi.useFakeTimers()
  vi.mocked(recordUsageEvent).mockReset().mockResolvedValue(undefined)
  let visibility = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility as DocumentVisibilityState)
  render(<MemoryRouter><UsageTracker /></MemoryRouter>)
  await act(async () => {await vi.advanceTimersByTimeAsync(8000)})
  await act(async () => {
    visibility = 'hidden'
    if (event === 'pagehide') window.dispatchEvent(new Event(event))
    else document.dispatchEvent(new Event(event))
  })
  const seconds = vi.mocked(recordUsageEvent).mock.calls.reduce((total, [payload]) => total + payload.active_seconds, 0)
  expect(seconds).toBe(8)
})

it('does not resend an in-flight event or lose the seconds accumulated behind it', async () => {
  vi.useFakeTimers()
  let finish!: () => void
  const upload = new Promise<void>(resolve => { finish = resolve })
  const send = vi.mocked(recordUsageEvent).mockReset().mockReturnValueOnce(upload).mockResolvedValue(undefined)
  render(<MemoryRouter><UsageTracker /></MemoryRouter>)
  await vi.advanceTimersByTimeAsync(23_000)
  window.dispatchEvent(new Event('pagehide'))
  expect(send).toHaveBeenCalledTimes(1)
  finish()
  await vi.advanceTimersByTimeAsync(0)
  expect(send.mock.calls.map(([event]) => event.active_seconds)).toEqual([15, 8])
  expect(send.mock.calls[0][0].event_key).not.toBe(send.mock.calls[1][0].event_key)
})

it('retries the identical failed event before sending new activity', async () => {
  vi.useFakeTimers()
  const send = vi.mocked(recordUsageEvent).mockReset().mockRejectedValueOnce(new TypeError('offline')).mockResolvedValue(undefined)
  render(<MemoryRouter><UsageTracker /></MemoryRouter>)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(send.mock.calls[0][0]).toEqual(send.mock.calls[1][0])
  expect(send.mock.calls[2][0].active_seconds).toBe(15)
  expect(send.mock.calls[2][0].event_key).not.toBe(send.mock.calls[1][0].event_key)
})

it('keeps recording on long topic URLs with session storage denied', async () => {
  vi.useFakeTimers()
  const send = vi.mocked(recordUsageEvent).mockReset().mockResolvedValue(undefined)
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('Denied', 'SecurityError') })
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError') })
  render(<MemoryRouter initialEntries={['/topics/' + 'a'.repeat(145)]}><UsageTracker /></MemoryRouter>)
  await vi.advanceTimersByTimeAsync(15_000)
  expect(send.mock.calls[0][0]).toMatchObject({active_seconds: 15, route: null})
})

it('stops the active clock at the idle cutoff when the browser suspends timers', async () => {
  vi.useFakeTimers()
  const send = vi.mocked(recordUsageEvent).mockReset().mockResolvedValue(undefined)
  render(<MemoryRouter><UsageTracker /></MemoryRouter>)
  vi.setSystemTime(Date.now() + 31 * 60_000)
  window.dispatchEvent(new Event('pointerdown'))
  await vi.advanceTimersByTimeAsync(15_000)
  expect(send.mock.calls.map(([event]) => event.active_seconds)).toEqual([60, 15])
  expect(send.mock.calls[0][0].session_key).not.toBe(send.mock.calls[1][0].session_key)
})
