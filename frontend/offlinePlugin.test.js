import {runInNewContext} from 'node:vm'
import {expect, it, vi} from 'vitest'
import {offlinePlugin} from './offlinePlugin.ts'

function worker() {
  const hooks = new Map()
  const origin = 'https://lexora.test'
  const self = {
    location: {origin},
    clients: {claim: vi.fn()},
    addEventListener: (name, handler) => hooks.set(name, handler),
  }
  const caches = {
    keys: vi.fn(),
    delete: vi.fn(),
    open: vi.fn(async key => ({match: async path => key === 'lexora-shell-previous' &&
      path === '/assets/old.js' ? 'cached script' : undefined})),
  }
  const fetch = vi.fn(async () => 'network')
  let source = ''
  offlinePlugin().generateBundle.call({emitFile: asset => { source = asset.source }}, {}, {'assets/current.js': {}})
  const current = runInNewContext(source + '\nCACHE', {self, caches, URL, fetch})
  caches.keys.mockResolvedValue([current, 'unrelated', 'lexora-shell-oldest', 'lexora-shell-previous'])
  function request(path, method = 'GET') {
    let response
    hooks.get('fetch')({request: {method, url: new URL(path, origin).href}, respondWith: promise => { response = promise }})
    return response
  }
  return {hooks, caches, fetch, request}
}

it('keeps the active shell on rollback and the previous one for tabs that are still open', async () => {
  const {hooks, caches} = worker()
  let activation
  hooks.get('activate')({waitUntil: promise => { activation = promise }})
  await activation
  expect(caches.delete.mock.calls).toEqual([['lexora-shell-oldest']])
})

it('serves retained static assets to an old tab without caching API or auth responses', async () => {
  const {request, fetch, caches} = worker()
  for (const url of ['/api/words', '/auth/me', 'https://other.test/assets/old.js']) {
    expect(request(url)).toBeUndefined()
  }
  expect(request('/assets/old.js', 'POST')).toBeUndefined()
  expect(caches.open).not.toHaveBeenCalled()
  expect(await request('/assets/old.js')).toBe('cached script')
  expect(fetch).not.toHaveBeenCalled()
  expect(await request('/assets/missing.js')).toBe('network')
  expect(caches.open).not.toHaveBeenCalledWith('unrelated')
})
