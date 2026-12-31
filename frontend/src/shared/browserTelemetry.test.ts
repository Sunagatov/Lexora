import { afterEach, describe, expect, it, vi } from 'vitest'
import { observeRequests, sanitizeTelemetry } from './browserTelemetry'
import type { TransportItem } from '@grafana/faro-web-sdk'

const sanitize = (input: unknown) => sanitizeTelemetry(input as TransportItem)

describe('browser telemetry privacy', () => {
  it('keeps code locations without error text, URLs with queries, user or session data', () => {
    const result = sanitize({
      type: 'exception',
      meta: {
        app: { name: 'test' },
        user: { email: 'private@example.com' },
        page: { url: 'https://site/?token=secret' },
      },
      payload: {
        timestamp: '2026-11-08T00:00:00Z',
        type: 'TypeError',
        value: 'password=secret',
        context: { input: 'private' },
        stacktrace: {
          frames: [
            {
              filename: 'https://site/assets/app.js?token=secret',
              function: 'private',
              lineno: 12,
            },
            { filename: 'https://site/users/private@example.com', function: 'private' },
          ],
        },
      },
    })
    expect(result).toMatchObject({
      payload: {
        type: 'TypeError',
        stacktrace: { frames: [{ filename: 'https://site/assets/app.js', lineno: 12 }] },
      },
    })
    expect(JSON.stringify(result)).not.toMatch(/secret|private|email|password/)
  })

  it('only accepts finite known performance measurements', () => {
    const result = sanitize({
      type: 'measurement',
      meta: {},
      payload: {
        type: 'http',
        timestamp: 'now',
        values: { status: 503, duration_ms: 50, backgrounded: 1, input: 123, lcp: Infinity },
        context: { token: 'secret' },
      },
    })
    expect(result?.payload).toEqual({
      type: 'http',
      timestamp: 'now',
      values: { status: 503, duration_ms: 50, backgrounded: 1 },
    })
    expect(sanitize({ type: 'log', meta: {}, payload: { message: 'private' } })).toBeNull()
  })
})

describe('request observation', () => {
  let cleanup: (() => void) | undefined
  afterEach(() => {
    cleanup?.()
    cleanup = undefined
    vi.restoreAllMocks()
  })

  it('preserves the response and does not report its own collector request', async () => {
    const response = { status: 503 } as Response
    vi.spyOn(window, 'fetch').mockResolvedValue(response)
    const report = vi.fn()
    cleanup = observeRequests(report, 'https://monitor/collect')
    expect(await window.fetch('/api/private?token=secret')).toBe(response)
    expect(report).toHaveBeenCalledWith(503, expect.any(Number), false)
    await window.fetch('https://monitor/collect')
    expect(report).toHaveBeenCalledTimes(1)
  })

  it('preserves network failures even when reporting fails, and ignores cancelled requests', async () => {
    const failure = new TypeError('network down')
    const fetch = vi.spyOn(window, 'fetch').mockRejectedValue(failure)
    const report = vi.fn(() => {
      throw new Error('monitor unavailable')
    })
    cleanup = observeRequests(report, 'https://monitor/collect')
    await expect(window.fetch('/api')).rejects.toBe(failure)
    fetch.mockRejectedValue(new DOMException('cancelled', 'AbortError'))
    await expect(window.fetch('/api')).rejects.toMatchObject({ name: 'AbortError' })
    expect(report).toHaveBeenCalledTimes(1)
  })

  it('marks elapsed time spanning a hidden tab without dropping the response', async () => {
    vi.spyOn(window, 'fetch').mockImplementation(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      return {status: 200} as Response
    })
    vi.spyOn(performance, 'now').mockReturnValueOnce(1).mockReturnValue(60_001)
    const report = vi.fn()
    cleanup = observeRequests(report, 'https://monitor/collect')
    expect((await window.fetch('/api')).status).toBe(200)
    expect(report).toHaveBeenCalledExactlyOnceWith(200, 60_000, true)
  })

  it('observes repeated XHR requests once each without recording their contents', () => {
    vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(function (this: XMLHttpRequest) {
      this.dispatchEvent(new Event('loadend'))
    })
    const report = vi.fn()
    cleanup = observeRequests(report, 'https://monitor/collect')
    const xhr = new XMLHttpRequest()
    Object.defineProperty(xhr, 'status', { value: 500 })
    xhr.send('private')
    xhr.send('private')
    expect(report).toHaveBeenCalledTimes(2)
    expect(report).toHaveBeenLastCalledWith(500, expect.any(Number), false)
  })
})
