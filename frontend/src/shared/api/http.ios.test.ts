import {afterEach, expect, it, vi} from 'vitest'

vi.mock('@/shared/platform', () => ({isIOSApp: true}))
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('sends packaged iOS API calls to Lexora with the existing session headers', async () => {
  vi.stubEnv('VITE_API_BASE_URL', '')
  const {buildApiUrl, networkRequest} = await import('./http')
  const fetch = vi.fn().mockResolvedValue(Response.json({ok: true}))
  vi.stubGlobal('fetch', fetch)
  const path = '/api/preferences'
  await expect(networkRequest(path, {headers: {'X-CSRF-Token': 'test-only'}})).resolves.toEqual({ok: true})
  expect(buildApiUrl(path)).toBe('https://lexora.zuf.uk/api/preferences')
  expect(fetch).toHaveBeenCalledWith(buildApiUrl(path), expect.objectContaining({credentials: 'include'}))
  expect(fetch.mock.calls[0][1].headers.get('X-CSRF-Token')).toBe('test-only')
})

it('classifies iOS connection failures the same way as the browser', async () => {
  const {networkRequest} = await import('./http')
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue({code: 'NSURLErrorDomain'}))
  await expect(networkRequest('/auth/session')).rejects.toBeInstanceOf(TypeError)
})

it('releases a timed-out iOS upload and retries with the same operation body', async () => {
  const {networkRequest} = await import('./http')
  let finishFirst!: (response: Response) => void
  const fetch = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve }))
    .mockResolvedValueOnce(Response.json({entity_id: 21}))
  vi.stubGlobal('fetch', fetch)
  const controller = new AbortController()
  const timeout = new DOMException('Deadline passed', 'TimeoutError')
  const body = JSON.stringify({id: 'same-operation-id', entity_id: 21})
  const upload = networkRequest('/api/offline/changes', {method: 'POST', body, signal: controller.signal})
  const outcome = upload.catch(error => error)
  controller.abort(timeout)
  try {
    expect(await Promise.race([outcome, new Promise(resolve => setTimeout(() => resolve('still waiting'), 30))])).toBe(timeout)
    await expect(networkRequest('/api/offline/changes', {method: 'POST', body})).resolves.toEqual({entity_id: 21})
    expect(fetch.mock.calls.map(([, init]) => init.body)).toEqual([body, body])
  } finally {
    finishFirst(Response.json({entity_id: 21}))
    await outcome
  }
})

it('does not start an iOS request if it is already aborted', async () => {
  const {networkRequest} = await import('./http')
  const fetch = vi.fn().mockResolvedValue(Response.json({ok: true}))
  vi.stubGlobal('fetch', fetch)
  const controller = new AbortController()
  controller.abort()
  await expect(networkRequest('/api/offline/changes', {signal: controller.signal})).rejects.toBe(controller.signal.reason)
  expect(fetch).not.toHaveBeenCalled()
})

it('preserves the explicit CSRF token from a fresh session over stale shared storage', async () => {
  const {CSRF_TOKEN_STORAGE_KEY} = await import('../auth/storage')
  const {buildRequestHeaders} = await import('./http')
  localStorage.setItem(CSRF_TOKEN_STORAGE_KEY, 'test-old')
  try {
    expect(buildRequestHeaders({'x-csrf-token': 'test-fresh'}).get('X-CSRF-Token')).toBe('test-fresh')
    expect(buildRequestHeaders().get('X-CSRF-Token')).toBe('test-old')
  } finally { localStorage.removeItem(CSRF_TOKEN_STORAGE_KEY) }
})
