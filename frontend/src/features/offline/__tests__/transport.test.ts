import type {Replica} from '../types'
import type {StudyQueue} from '@/features/smart-review/types/studyQueueTypes'
import {act, render, waitFor} from '@testing-library/react'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {createElement} from 'react'
import {createMemoryRouter, RouterProvider} from 'react-router-dom'

const fake = vi.hoisted(() => ({
  replica: undefined as Replica | undefined,
  ios: false,
  adapter: undefined as undefined | ((path: string, init: RequestInit, network: (path: string, init: RequestInit) => Promise<unknown>) => Promise<unknown>),
  network: vi.fn(), read: vi.fn(), write: vi.fn(), writeMix: vi.fn(), writeSync: vi.fn(), lock: Promise.resolve() as Promise<unknown>,
}))
vi.mock('@/shared/api/http', () => ({networkRequest: fake.network, setRequestAdapter: (adapter: typeof fake.adapter) => { fake.adapter = adapter }}))
vi.mock('@/shared/platform', () => ({get isIOSApp() { return fake.ios }}))
vi.mock('../storage', async importOriginal => ({
  ...await importOriginal<typeof import('../storage')>(),
  readReplica: async () => { fake.read(); return structuredClone(fake.replica) },
  initializeMixProgress: async () => {},
  deleteOfflineValue: async () => {},
  readOfflineValue: async () => undefined,
  readRecallUploadState: async () => ({attempts: [], paused: false, hasReplica: !!fake.replica}),
  mutateOfflineValue: async () => {},
  writeReplica: async (replica: Replica) => { fake.write(); fake.replica = structuredClone(replica) },
  writeWordState: async (replica: Replica) => { fake.replica = structuredClone(replica) },
  writeSyncState: async ({changes, cursor, backupCursor, refreshDraft, catalogEpoch, forceWordIds, forceTopicIds, revisions, revision, savedAt, public_config, blockedChanges, refreshPending}: Replica) => {
    fake.writeSync()
    Object.assign(fake.replica!, structuredClone({changes, cursor, backupCursor, refreshDraft, catalogEpoch, forceWordIds, forceTopicIds, revisions, revision,
      savedAt, public_config, blockedChanges, refreshPending}))
  },
  writeMixState: async ({mixes, mixReviewedAt, nextId}: Replica) => {
    fake.writeMix()
    Object.assign(fake.replica!, structuredClone({mixes, mixReviewedAt, nextId}))
  },
  withOfflineLock: (work: () => Promise<unknown>, name?: string) => {
    if (name === 'lexora-offline-sync') return work()
    const result = fake.lock.then(work)
    fake.lock = result.catch(() => {})
    return result
  },
}))

async function setup(online = false) {
  vi.resetModules()
  const {rememberOfflineAccess} = await import('@/shared/auth/offlineAccess')
  rememberOfflineAccess()
  vi.stubGlobal('indexedDB', {})
  vi.stubGlobal('BroadcastChannel', class { onmessage = null; postMessage() {} })
  vi.spyOn(window, 'setInterval').mockReturnValue(1)
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online)
  fake.adapter = undefined
  fake.network.mockReset(); fake.read.mockClear(); fake.write.mockClear(); fake.writeMix.mockClear(); fake.writeSync.mockClear(); fake.lock = Promise.resolve()
  fake.replica = {version: 1, words: [], topics: [], changes: [], nextId: -1, savedAt: new Date().toISOString()}
  const {changeItem} = await import('../changes')
  changeItem(fake.replica, 'topic', 'create', -1, {name: 'People'})
  changeItem(fake.replica, 'word', 'create', -1, {term: 'patient', topic_ids: [-1], knowledge_level: 1})
  fake.replica.changes = []
  const offline = await import('../offline')
  const refresh = vi.fn()
  await offline.initializeOffline(refresh)
  const request = (path: string, init: RequestInit = {}) => fake.adapter!(path, init, fake.network)
  return {offline, refresh, request}
}

afterEach(() => {
  fake.ios = false
  Reflect.deleteProperty(navigator, 'serviceWorker')
  Reflect.deleteProperty(navigator, 'locks')
  localStorage.removeItem('lexora-offline-logout')
  localStorage.removeItem('lexora-offline-access')
  localStorage.removeItem('lexora-language-preferences')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it.each(['library', 'translation'])('does not apply a waiting offline edit in a changed %s context', async kind => {
  const {request} = await setup()
  const {setLanguagePreferences} = await import('@/features/languages/api')
  const before = structuredClone(fake.replica)
  let release!: () => void
  fake.lock = new Promise<void>(resolve => { release = resolve })
  const pending = kind === 'library'
    ? request('/api/topics', {method: 'POST', body: JSON.stringify({name: 'English topic'})})
    : request(`/api/words/${fake.replica!.words[0].id}`, {method: 'PUT', body: JSON.stringify({definition: 'Russian explanation'})})
  setLanguagePreferences(kind === 'library'
    ? {language: 'es', translationLanguage: 'ru'}
    : {language: 'en', translationLanguage: 'en'})
  release()
  await expect(pending).rejects.toMatchObject({status: 409})
  expect(fake.replica).toEqual(before)
})

it('saves the library in the packaged iOS app without a service worker', async () => {
  fake.ios = true
  Object.defineProperty(navigator, 'locks', {configurable: true, value: {}})
  const {offline} = await setup()
  fake.network.mockResolvedValueOnce(structuredClone(fake.replica!)).mockResolvedValueOnce(undefined)
  await offline.saveOffline()
  expect(offline.offlineStatus()).toMatchObject({saved: true, words: 1})
  expect(fake.network.mock.calls.map(([path]) => path)).toEqual(['/api/offline/snapshot?include_revisions=true&include_cursor=true&cursor_version=2', '/api/smart-review'])
})

it('opens a saved iOS library immediately when the phone is offline', async () => {
  fake.ios = true
  Object.defineProperty(navigator, 'locks', {configurable: true, value: {}})
  const {request} = await setup()
  await expect(request('/auth/session')).resolves.toEqual({authenticated: true, csrf_token: ''})
  expect(fake.network).not.toHaveBeenCalled()
})

it('keeps the saved copy after a session rejection and requires online sign-in to reopen it', async () => {
  fake.ios = true
  Object.defineProperty(navigator, 'locks', {configurable: true, value: {}})
  const {request, offline} = await setup(true)
  const {ApiError} = await import('@/shared/api/apiError')
  fake.network.mockRejectedValueOnce(new ApiError(401, 'Session rejected'))
  await expect(request('/auth/session')).rejects.toMatchObject({status: 401})
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  await expect(request('/auth/session')).resolves.toMatchObject({authenticated: false})
  await expect(request('/api/words/-2')).rejects.toMatchObject({status: 401})
  expect(offline.offlineStatus().saved).toBe(true)
})

it('retries a refresh-only outage while the app is still open', async () => {
  const {request, offline} = await setup(true)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  fake.network.mockResolvedValueOnce({csrf_token: 'test-only'}).mockRejectedValueOnce(new TypeError('Temporary outage'))
  await offline.syncOffline(true)
  expect(offline.offlineStatus()).toMatchObject({offline: true, refreshPending: true, pending: 0})
  fake.network.mockResolvedValueOnce({csrf_token: 'test-only'})
    .mockResolvedValueOnce({version: 1, words: fake.replica!.words, topics: fake.replica!.topics})
  const tick = vi.mocked(window.setInterval).mock.calls.find(([, delay]) => delay === 60_000)?.[0]
  expect(tick).toBeTypeOf('function')
  if (typeof tick === 'function') tick()
  await offline.syncOffline()
  expect(offline.offlineStatus()).toMatchObject({offline: false, refreshPending: undefined})
  fake.network.mockResolvedValueOnce({recovered: true})
  await expect(request('/api/stats/library')).resolves.toEqual({recovered: true})
})

it('keeps online-only statistics and usage requests out of saved-library storage', async () => {
  const {request} = await setup(true)
  fake.read.mockClear()
  fake.network.mockResolvedValue({ok: true})
  await expect(request('/api/stats/learning')).resolves.toEqual({ok: true})
  await expect(request('/api/stats/library/entries?gap=translation')).resolves.toEqual({ok: true})
  await expect(request('/api/stats/usage', {method: 'POST', body: '{}'})).resolves.toEqual({ok: true})
  expect(fake.read).not.toHaveBeenCalled()
})

it('merges changed records and purges while keeping the authoritative revision inventory', async () => {
  const {offline} = await setup()
  const latest = fake.replica!
  latest.words[0] = {...latest.words[0], id: 21, topic_ids: [5]}
  latest.topics[0] = {...latest.topics[0], id: 5}
  latest.revisions = {version: 1, word_hashes: {'21': 'old', '22': 'removed'}, topic_hashes: {'5': 'retained'}}
  latest.words.push({...latest.words[0], id: 22, term: 'removed'})
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  fake.network.mockImplementation(async (path: string, init: RequestInit) => {
    if (path === '/auth/session') return {csrf_token: 'test-only'}
    if (path === '/api/offline/delta?include_cursor=true&cursor_version=2') {
      expect(JSON.parse(String(init.body))).toEqual(latest.revisions)
      return {version: 1, words: [{...latest.words[0], term: 'updated'}], topics: [],
        removed_word_ids: [22], removed_topic_ids: [],
        revisions: {version: 1, word_hashes: {'21': 'new'}, topic_hashes: {}}}
    }
    throw Error(`Unexpected request ${path}`)
  })
  await offline.syncOffline(true)
  expect(fake.replica?.words.map(({id, term}) => [id, term])).toEqual([[21, 'updated']])
  expect(fake.replica?.topics.map(topic => topic.id)).toEqual([5])
  expect(fake.replica?.revisions).toEqual({version: 1, word_hashes: {'21': 'new'}, topic_hashes: {'5': 'retained'}})
  expect(fake.network.mock.calls.map(([path]) => path)).toEqual(['/auth/session', '/api/offline/delta?include_cursor=true&cursor_version=2'])
})

it('uses the catalog cursor and requests the canonical word after an accepted edit', async () => {
  const {request, offline} = await setup()
  const {remapId} = await import('../changes')
  remapId(fake.replica!, 'word', -2, 21)
  const cursor = {version: 1 as const, epoch: 'a'.repeat(32), revision: '11'}
  fake.replica!.cursor = cursor
  fake.replica!.words.push({...fake.replica!.words[0], id: 22})
  await request('/api/words/21', {method: 'PUT', body: JSON.stringify({knowledge_level: 4})})
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  fake.network.mockImplementation(async (path: string, init: RequestInit) => {
    if (path === '/auth/session') return {csrf_token: 'test-only'}
    if (path === '/api/offline/changes') return {entity_id: 21}
    expect(path).toBe('/api/offline/cursor?cursor_version=2')
    expect(JSON.parse(String(init.body))).toEqual({cursor, force_word_ids: [21], force_topic_ids: []})
    return {version: 1, cursor: {...cursor, revision: '12'},
      words: [{...fake.replica!.words[0], term: 'canonical'}], topics: [],
      removed_word_ids: [22], removed_topic_ids: []}
  })

  await offline.syncOffline(true)
  expect(fake.replica!.words).toMatchObject([{id: 21, term: 'canonical', knowledge_level: 4}])
  expect(fake.replica!.cursor?.revision).toBe('12')
  expect(fake.replica!.forceWordIds).toBeUndefined()
  expect(fake.network.mock.calls.map(([path]) => path)).toEqual(['/auth/session', '/api/offline/changes', '/api/offline/cursor?cursor_version=2'])
})

it('uploads independent words in one request and keeps a rejected word without blocking the rest', async () => {
  const {request, offline} = await setup()
  const {remapId} = await import('../changes')
  remapId(fake.replica!, 'topic', -1, 1)
  remapId(fake.replica!, 'word', -2, 21)
  fake.replica!.words.push({...fake.replica!.words[0], id: 22, term: 'unrelated'})
  fake.replica!.cursor = {version: 1, epoch: 'a'.repeat(32), revision: '1'}
  for (const id of [21, 22]) await request(`/api/words/${id}`, {method: 'PUT', body: JSON.stringify({knowledge_level: 4})})
  const [rejected, valid] = fake.replica!.changes
  fake.write.mockClear()
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  fake.network.mockImplementation(async (path: string, init: RequestInit) => {
    if (path === '/auth/session') return {csrf_token: 'test-only'}
    if (path === '/api/offline/cursor?cursor_version=2') return {version: 1, cursor: {...fake.replica!.cursor, revision: '2'},
      words: [{...fake.replica!.words[0], knowledge_level: 3},
        {...fake.replica!.words[1], term: 'independent server change'}], topics: [], removed_word_ids: [], removed_topic_ids: []}
    expect(path).toBe('/api/offline/changes/batch')
    expect(JSON.parse(String(init.body)).changes.map((edit: {id: string}) => edit.id)).toEqual([rejected.id, valid.id])
    return {results: [
      {change_id: rejected.id, status: 409, detail: 'This word no longer exists'},
      {change_id: valid.id, status: 200, result: {entity_id: 22}},
    ]}
  })
  await offline.syncOffline(true)
  expect(fake.replica!.changes.map(edit => edit.id)).toEqual([rejected.id])
  expect(offline.offlineStatus()).toMatchObject({pending: 1, issues: [{changeId: rejected.id, message: 'This word no longer exists'}]})
  expect(fake.replica!.words[0].knowledge_level).toBe(4)
  expect(fake.replica!.words[1].term).toBe('independent server change')
  expect(fake.write).toHaveBeenCalledTimes(1)
  expect(fake.writeSync).toHaveBeenCalledTimes(1)
})

it('repairs a definitive duplicate rejection with the queued corrected name', async () => {
  const {request, offline} = await setup()
  const {ApiError} = await import('@/shared/api/apiError')
  const {remapId} = await import('../changes')
  remapId(fake.replica!, 'topic', -1, 1)
  const newWord = await request('/api/words', {method: 'POST',
    body: JSON.stringify({term: 'meadow', topic_ids: [1]})}) as {id: number}
  await request('/api/words/' + newWord.id, {method: 'PUT', body: JSON.stringify({term: 'sunny meadow'})})
  const original = fake.replica!.changes[0]
  const sent: Array<{id: string; data: {term: string}}> = []
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  fake.network.mockImplementation(async (path: string, init: RequestInit) => {
    if (path === '/auth/session') return {csrf_token: 'test-only'}
    if (path.includes('/snapshot?')) return {version: 1, words: fake.replica!.words, topics: fake.replica!.topics}
    const edit = JSON.parse(String(init.body))
    sent.push(edit)
    if (edit.id === original.id) throw new ApiError(409, 'Duplicate word')
    return {entity_id: 23}
  })
  await offline.syncOffline(true)
  expect(sent.map(edit => edit.data.term)).toEqual(['meadow', 'sunny meadow'])
  expect(sent[1].id).not.toBe(original.id)
  expect(offline.offlineStatus().pending).toBe(0)
  expect(fake.replica!.words.find(word => word.id === 23)?.term).toBe('sunny meadow')
})

it('adds an offline topic without removing one independently added on the server', async () => {
  const {request, offline} = await setup()
  const {ApiError} = await import('@/shared/api/apiError')
  const {remapId} = await import('../changes')
  remapId(fake.replica!, 'topic', -1, 1)
  remapId(fake.replica!, 'word', -2, 21)
  fake.replica!.topics.push({...fake.replica!.topics[0], id: 2, name: 'Local'}, {...fake.replica!.topics[0], id: 3, name: 'Remote'})
  const remote = {...fake.replica!.words[0], topic_ids: [1, 3]}
  await request('/api/words/batch', {method: 'PATCH', body: JSON.stringify({word_ids: [21], add_topic_ids: [2]})})
  const change = fake.replica!.changes[0]
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  fake.network.mockImplementation(async (path: string, init: RequestInit) => {
    if (path === '/auth/session') return {csrf_token: 'test-only'}
    if (path.includes('/snapshot?')) return {version: 1, words: [remote], topics: fake.replica!.topics}
    const sent = JSON.parse(String(init.body))
    expect(sent).not.toHaveProperty('topicDelta')
    if (sent.id === change.id) throw new ApiError(409, 'Conflict', {
      code: 'offline_edit_conflict', change_id: sent.id, server_item: remote,
      fields: [{field: 'topic_ids', before: [1], device: [1, 2], server: [1, 3]}],
    })
    expect(sent.data.topic_ids).toEqual([1, 3, 2])
    remote.topic_ids = sent.data.topic_ids
    return {entity_id: 21}
  })
  await offline.syncOffline(true)
  expect(fake.replica!.words[0].topic_ids).toEqual([1, 3, 2])
  expect(offline.offlineStatus()).toMatchObject({pending: 0, conflict: undefined})
})

it('keeps the library download when the optional Daily Word Mix request times out', async () => {
  fake.ios = true
  Object.defineProperty(navigator, 'locks', {configurable: true, value: {}})
  const {offline} = await setup(true)
  const snapshot = structuredClone(fake.replica!)
  await offline.removeOffline()
  fake.network.mockResolvedValueOnce(snapshot).mockRejectedValueOnce(new DOMException('Timed out', 'TimeoutError'))
  await offline.saveOffline()
  expect(offline.offlineStatus()).toMatchObject({saved: true, words: 1})
})

it('cancels a delete restored before uploading and mirrors the server pronunciation reset', async () => {
  const {request} = await setup()
  await request('/api/words/-2', {method: 'DELETE'})
  await request('/api/trash/words/-2/restore', {method: 'POST'})
  expect(fake.replica!.changes).toEqual([])
  expect(fake.replica!.words[0].deleted_at).toBeNull()
  fake.replica!.words[0].pronunciation_ipa = '/old/'
  fake.replica!.words[0].pronunciation_audio_url = 'https://example.test/old.mp3'
  await request('/api/words/-2', {method: 'PUT', body: JSON.stringify({term: 'impatient'})})
  await request('/api/words/-2', {method: 'PUT', body: JSON.stringify({pronunciation_ipa: '/new/'})})
  expect(fake.replica!.changes[1].before).toMatchObject({pronunciation_ipa: null, pronunciation_audio_url: null})
})

it('keeps delete and restore separate if the delete may have reached the server', async () => {
  const {request, offline} = await setup()
  await request('/api/words/-2', {method: 'DELETE'})
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  fake.network.mockResolvedValueOnce({csrf_token: 'test-only'}).mockRejectedValueOnce(new TypeError('Lost receipt'))
  await offline.syncOffline(true)
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  await request('/api/trash/words/-2/restore', {method: 'POST'})
  expect(fake.replica!.changes.map(change => change.action)).toEqual(['delete', 'restore'])
  expect(fake.replica!.changes[0]).not.toHaveProperty('unsentDelete')
})

it('shows the chosen server value immediately if downloading the catalog fails', async () => {
  const {request, offline} = await setup()
  const {remapId} = await import('../changes')
  const {ApiError} = await import('@/shared/api/apiError')
  remapId(fake.replica!, 'topic', -1, 1)
  remapId(fake.replica!, 'word', -2, 21)
  const serverWord = {...fake.replica!.words[0], knowledge_level: 3}
  await request('/api/words/21', {method: 'PUT', body: JSON.stringify({knowledge_level: 4})})
  const edit = fake.replica!.changes[0]
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  fake.network.mockImplementation(async (path: string) => {
    if (path === '/auth/session') return {csrf_token: 'test-only'}
    if (path === '/api/offline/changes') throw new ApiError(409, 'Conflict', {
      code: 'offline_edit_conflict', change_id: edit.id, server_item: serverWord,
      fields: [{field: 'knowledge_level', before: 1, device: 4, server: 3}],
    })
    throw new TypeError('Connection interrupted during download')
  })
  await offline.syncOffline(true)
  await offline.resolveOfflineConflict('server')
  expect(offline.offlineStatus()).toMatchObject({pending: 0, conflict: undefined, offline: true, refreshPending: true})
  await expect(request('/api/words/21')).resolves.toMatchObject({knowledge_level: 3})
})

it.each(['server', 'device'] as const)('resolves a queued conflict using the %s version and keeps later edits', async choice => {
  const {request, offline} = await setup()
  const {remapId} = await import('../changes')
  const {ApiError} = await import('@/shared/api/apiError')
  remapId(fake.replica!, 'word', -2, 21)
  const serverWord = {...fake.replica!.words[0], knowledge_level: 2}
  await request('/api/words/21', {method: 'PUT', body: JSON.stringify({knowledge_level: 4})})
  await request('/api/words/21', {method: 'PUT', body: JSON.stringify({is_favorite: true})})
  const [conflicting, later] = structuredClone(fake.replica!.changes)
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  const applied: Replica['changes'] = []
  const fields = [{field: 'knowledge_level', before: 1, device: 4, server: 2}]
  fake.network.mockImplementation(async (path: string, init: RequestInit) => {
    if (path === '/auth/session') return {csrf_token: 'test-only'}
    if (path === '/api/offline/snapshot?include_revisions=true&include_cursor=true&cursor_version=2') {
      return {version: 1, words: [serverWord], topics: []}
    }
    expect(path).toBe('/api/offline/changes')
    expect(init.headers).toMatchObject({'X-Lexora-Conflict-Details': 'true'})
    const edit = JSON.parse(String(init.body))
    if (edit.id === conflicting.id) throw new ApiError(409, 'Conflict', {
      code: 'offline_edit_conflict', change_id: edit.id, server_item: serverWord, fields,
    })
    applied.push(edit)
    Object.assign(serverWord, edit.data)
    return {entity_id: 21}
  })

  await offline.syncOffline(true)
  expect(offline.offlineStatus()).toMatchObject({pending: 2, conflict: {changeId: conflicting.id, fields}})
  await offline.resolveOfflineConflict(choice)
  if (choice === 'device') {
    expect(applied[0].id).not.toBe(conflicting.id)
    expect(applied[0].before.knowledge_level).toBe(2)
  }
  expect(applied.map(edit => edit.id)).toHaveLength(choice === 'device' ? 2 : 1)
  expect(applied[applied.length - 1]).toEqual(later)
  expect(fake.replica!.words[0]).toMatchObject({knowledge_level: choice === 'device' ? 4 : 2, is_favorite: true})
  expect(offline.offlineStatus()).toMatchObject({pending: 0, conflict: undefined})
})

it('restores a backup locally and waits for explicit sync, while protecting current pending edits', async () => {
  const {offline, request} = await setup()
  const backup = structuredClone(fake.replica!)
  backup.words[0].term = 'from backup'
  backup.revisions = {version: 1, word_hashes: {}, topic_hashes: {}}
  await request('/api/words/-2', {method: 'PUT', body: JSON.stringify({knowledge_level: 4})})
  await expect(offline.restoreOfflineBackup(backup)).rejects.toThrow('Sync your current edits')
  fake.replica!.changes = []
  await offline.restoreOfflineBackup(backup)
  expect(fake.replica?.words[0].term).toBe('from backup')
  expect(fake.replica?.revisions).toBeUndefined()
  expect(offline.offlineStatus().restorePaused).toBe(true)
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  await offline.syncOffline(true)
  expect(fake.network).not.toHaveBeenCalled()
  fake.network.mockResolvedValueOnce({version: 1, words: backup.words, topics: backup.topics})
  await offline.resumeOfflineSync()
  expect(fake.network.mock.calls.map(([path]) => path)).toEqual(['/api/offline/snapshot?include_revisions=true&include_cursor=true&cursor_version=2'])
  expect(offline.offlineStatus().restorePaused).toBeUndefined()
})

it('keeps staged edits and recall read-only if the backup belongs to another library', async () => {
  const {offline, request} = await setup()
  const {changeItem} = await import('../changes')
  const backup = {...structuredClone(fake.replica!), catalogEpoch: 'a'.repeat(32)}
  changeItem(backup, 'word', 'update', -2, {knowledge_level: 4})
  await offline.restoreOfflineBackup({...backup, recallAttempts: [{
    id: crypto.randomUUID(), wordId: 21, occurredAt: new Date().toISOString(),
    recalled: true, language: 'en', translationLanguage: 'ru',
  }]})
  await expect(request('/api/words/-2', {method: 'PUT', body: JSON.stringify({knowledge_level: 3})})).rejects.toMatchObject({status: 409})
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  fake.network.mockResolvedValueOnce({epoch: 'b'.repeat(32)})
  await expect(offline.resumeOfflineSync()).rejects.toThrow('different Lexora library')
  expect(offline.offlineStatus().restorePaused).toBe(true)
  expect(fake.replica?.stagedRecall).toHaveLength(1)
  expect(fake.network.mock.calls.map(([path]) => path)).toEqual(['/api/offline/identity'])
})

it('retries deferred iOS sign-out with the session CSRF token', async () => {
  fake.ios = true
  Object.defineProperty(navigator, 'locks', {configurable: true, value: {}})
  const {request} = await setup()
  localStorage.setItem('lexora-offline-logout', '1')
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  fake.network.mockResolvedValueOnce({csrf_token: 'test-only'}).mockResolvedValueOnce({ok: true})
  await expect(request('/auth/session')).resolves.toMatchObject({authenticated: false})
  expect(fake.network).toHaveBeenLastCalledWith('/auth/logout', {method: 'POST', headers: {'X-CSRF-Token': 'test-only'}, signal: expect.any(AbortSignal)})
  expect(localStorage.getItem('lexora-offline-logout')).toBeNull()
})

it.each([
  'levels=4', 'search=calm', 'cefr_levels=B2', 'positions=noun', 'topic_ids=8',
  'favorites_only=true', 'completeness=complete', 'levels=4&cefr_levels=A1',
])('keeps the saved-copy summary aligned with list filters: %s', async filters => {
  const {request} = await setup()
  fake.replica!.words[0].cefr_level = 'A1'
  fake.replica!.words[0].part_of_speech = 'adjective'
  fake.replica!.topics.push({...structuredClone(fake.replica!.topics[0]), id: 8, name: 'Other', slug: 'other'})
  fake.replica!.words.push({...structuredClone(fake.replica!.words[0]), id: 9, term: 'calm',
    knowledge_level: 4, cefr_level: 'B2', part_of_speech: 'noun', topic_ids: [8], is_favorite: true,
    definition: 'A calm state', translation_entries: ['test translation'], example_entries: ['A calm day.']})
  const list = await request(`/api/words?${filters}`) as {total: number}
  const summary = await request(`/api/words/summary?${filters}`) as {total: number; scope_total: number; level_counts: Record<number, number>}
  const expected = filters === 'levels=4&cefr_levels=A1' ? 0 : 1
  expect(list.total).toBe(expected)
  expect(summary).toEqual({total: expected, scope_total: expected, level_counts: expected ? {4: 1} : {}})
})

it('summarizes every matching word rather than only the current saved-copy page', async () => {
  const {request} = await setup()
  fake.replica!.words.push({...structuredClone(fake.replica!.words[0]), id: 9, term: 'calm', knowledge_level: 4})
  const list = await request('/api/words?page_size=1') as {words: unknown[]; total: number}
  const summary = await request('/api/words/summary?page_size=1')
  expect(list.words).toHaveLength(1)
  expect(list.total).toBe(2)
  expect(summary).toEqual({total: 2, scope_total: 2, level_counts: {1: 1, 4: 1}})
})

it('clears saved data after all-device revocation succeeds', async () => {
  const {request} = await setup()
  fake.network.mockResolvedValueOnce({ok: true})
  await request('/auth/logout-all', {method: 'POST'})
  expect(fake.replica).toBeUndefined()
  expect(fake.network).toHaveBeenCalledWith('/auth/logout-all', {method: 'POST', signal: expect.any(AbortSignal)})
})

it('does not claim all devices are signed out when the network is unavailable', async () => {
  const {request} = await setup()
  fake.network.mockRejectedValueOnce(new TypeError('Network unavailable'))
  await expect(request('/auth/logout-all', {method: 'POST'})).rejects.toThrow('Network unavailable')
  expect(fake.replica?.words).toHaveLength(1)
})

it('copies the current practice set and its progress when saving all words offline', async () => {
  const {offline, request} = await setup()
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  Object.defineProperty(navigator, 'serviceWorker', {configurable: true, value: {
    register: async () => ({active: {state: 'activated'}}), ready: Promise.resolve(),
  }})
  const snapshot = structuredClone(fake.replica!)
  const mix: StudyQueue = {id: 40, generated_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86_400_000).toISOString(), is_active: true,
    total_count: 1, completed_count: 1, items: [{id: 50, word_id: -2, position: 0, word: snapshot.words[0], is_completed: true, completed_at: '2026-10-17'}]}
  fake.network.mockImplementation(async (path: string) => path === '/api/offline/snapshot?include_revisions=true&include_cursor=true&cursor_version=2' ? snapshot : mix)
  await offline.saveOffline()
  expect(fake.replica!.mixes!.en).toEqual(mix)
  const savedMix = await request('/api/smart-review') as StudyQueue
  expect(savedMix.id).toBe(40)
  expect(savedMix.completed_count).toBe(1)
  fake.replica!.mixes!.en.expires_at = '2000-01-01T00:00:00Z'
  const renewed = await request('/api/smart-review') as StudyQueue
  expect(renewed.id).not.toBe(40)
  expect(renewed.completed_count).toBe(0)
})

it('saves only practice state and shares the ID sequence with offline word creation', async () => {
  fake.ios = true
  Object.defineProperty(navigator, 'locks', {configurable: true, value: {}})
  const {request} = await setup()
  const first = await request('/api/smart-review') as StudyQueue
  await request('/api/smart-review')
  expect(fake.writeMix).toHaveBeenCalledTimes(1)
  const next = await request('/api/smart-review/refresh', {method: 'POST'}) as StudyQueue
  expect(next.id).not.toBe(first.id)
  expect(next.items[0].id).not.toBe(first.items[0].id)
  const completed = await request(`/api/smart-review/items/${next.items[0].id}/complete`, {method: 'POST'}) as StudyQueue
  expect(completed.completed_count).toBe(1)
  await expect(request(`/api/smart-review/items/${first.items[0].id}/complete`, {method: 'POST'})).rejects.toThrow('not found')
  expect(fake.write).not.toHaveBeenCalled()
  expect(fake.writeMix).toHaveBeenCalledTimes(3)
  const word = await request('/api/words', {method: 'POST', body: JSON.stringify({term: 'calm', topic_ids: [-1]})}) as {id: number}
  expect(word.id).toBeLessThan(next.items[0].id)
  expect(await request('/api/smart-review')).toMatchObject({id: next.id, completed_count: 1})
  expect(fake.network).not.toHaveBeenCalled()
})

it('keeps rating pages stable but refreshes list counts after CRUD', async () => {
  const {request, refresh} = await setup()
  await request('/api/words/-2', {method: 'PUT', body: JSON.stringify({knowledge_level: 4})})
  expect(refresh).not.toHaveBeenCalled()
  await request('/api/words/-2', {method: 'DELETE'})
  expect(refresh).toHaveBeenLastCalledWith(true)
  expect((await request('/api/words') as {total: number}).total).toBe(0)
  expect(fake.replica?.changes).toHaveLength(2)
})

it.each([
  {transport: 'cursor', additionalEdit: false, manual: false, resetPage: false},
  {transport: 'snapshot', additionalEdit: false, manual: false, resetPage: false},
  {transport: 'cursor', additionalEdit: true, manual: false, resetPage: true},
  {transport: 'cursor', additionalEdit: false, manual: true, resetPage: true},
])('handles rating acknowledgments for $transport (remote edit: $additionalEdit, manual: $manual)', async ({
  transport, additionalEdit, manual, resetPage,
}) => {
  fake.ios = true
  Object.defineProperty(navigator, 'locks', {configurable: true, value: {}})
  const {request, offline, refresh} = await setup()
  const {remapId} = await import('../changes')
  const replica = fake.replica!
  remapId(replica, 'topic', -1, 1)
  remapId(replica, 'word', -2, 21)
  const cursor = {version: 2 as const, epoch: 'a'.repeat(32), revision: '11', checkpoint: 'b'.repeat(32)}
  if (transport === 'cursor') replica.cursor = cursor
  const patient = structuredClone(replica.words[0])
  const calm = {...patient, id: 22, term: 'calm'}
  replica.words.push(calm)

  await request('/api/words/21', {method: 'PUT', body: JSON.stringify({knowledge_level: 4, progress_source: 'study_list'})})
  expect(refresh).not.toHaveBeenCalled()
  const canonical = {...patient, knowledge_level: 4, updated_at: '2026-11-28T22:00:01.999Z'}
  const otherWord = {...calm, term: additionalEdit ? 'quiet' : calm.term}
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  fake.network.mockImplementation(async (path: string) => {
    if (path === '/auth/session') return {csrf_token: 'test-only'}
    if (path === '/api/offline/changes') return {entity_id: 21}
    if (path === '/api/offline/cursor') return {version: 1, cursor: {...cursor, revision: '12'}, topics: [],
      words: additionalEdit ? [canonical, otherWord] : [canonical], removed_word_ids: [], removed_topic_ids: []}
    if (path.startsWith('/api/offline/snapshot')) return {version: 1, words: [canonical, otherWord], topics: replica.topics}
    return undefined
  })

  await offline.syncOffline(manual)

  expect(fake.replica?.changes).toHaveLength(0)
  expect(fake.replica?.words).toEqual([canonical, otherWord])
  expect(refresh).toHaveBeenCalledExactlyOnceWith(resetPage)
})

it('retains an unchanged operation after a lost response, then remaps dependencies on retry', async () => {
  const {request, offline} = await setup()
  await request('/api/words', {method: 'POST', body: JSON.stringify({term: 'calm', topic_ids: [-1], knowledge_level: 1})})
  // The real topic would already have a server ID before any word is synced.
  const {remapId} = await import('../changes')
  remapId(fake.replica!, 'topic', -1, 10)
  const temporary = fake.replica!.words.find(w => w.term === 'calm')!.id
  await request(`/api/words/${temporary}`, {method: 'PUT', body: JSON.stringify({knowledge_level: 4})})
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  const sent: string[] = []
  let dropped = false
  fake.network.mockImplementation(async (path: string, init: RequestInit) => {
    if (path === '/auth/session') return {csrf_token: 'test-only'}
    if (path === '/api/offline/snapshot?include_revisions=true&include_cursor=true&cursor_version=2') return {version: 1, words: fake.replica!.words, topics: fake.replica!.topics}
    sent.push(String(init.body))
    const edit = JSON.parse(String(init.body))
    if (!dropped) { dropped = true; throw new TypeError('Response lost after server commit') }
    return {entity_id: edit.action === 'create' ? 20 : edit.entity_id}
  })
  await offline.syncOffline()
  expect(fake.replica!.changes).toHaveLength(2)
  await offline.syncOffline()
  expect(sent[1]).toBe(sent[0])
  expect(JSON.parse(sent[2]).entity_id).toBe(20)
  expect(fake.replica!.changes).toHaveLength(0)
  expect(fake.replica!.words.find(w => w.term === 'calm')!.id).toBe(20)
})

it.each(['study_list', 'smart_review'])('retries a saved %s rating with its original practice timestamp', async progressSource => {
  const {request, offline} = await setup()
  const {remapId} = await import('../changes')
  remapId(fake.replica!, 'topic', -1, 1)
  remapId(fake.replica!, 'word', -2, 2)
  await request('/api/words/2', {method: 'PUT', body: JSON.stringify({knowledge_level: 1, progress_source: progressSource})})
  const recordedAt = fake.replica!.changes[0].occurred_at
  expect(recordedAt).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/))
  expect(recordedAt).toBe(fake.replica!.words[0].updated_at)
  await request('/api/words/2', {method: 'PUT', body: JSON.stringify({knowledge_level: 4})})
  expect(fake.replica!.changes[1].occurred_at).toBeDefined()

  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  const sent: string[] = []
  fake.network.mockImplementation(async (path: string, init: RequestInit) => {
    if (path === '/auth/session') return {csrf_token: 'test-only'}
    if (path === '/api/offline/snapshot?include_revisions=true&include_cursor=true&cursor_version=2') return {version: 1, words: fake.replica!.words, topics: fake.replica!.topics}
    sent.push(String(init.body))
    if (sent.length === 1) throw new TypeError('Response lost after server commit')
    return {entity_id: 2}
  })
  await offline.syncOffline()
  expect(fake.replica!.changes).toHaveLength(2)
  await offline.syncOffline()

  expect(JSON.parse(sent[0])).toMatchObject({occurred_at: recordedAt, data: {progress_source: progressSource}})
  expect(sent[1]).toBe(sent[0])
  expect(fake.replica!.changes).toHaveLength(0)
})

it('keeps the saved copy and edits available when synchronization hits a conflict', async () => {
  const {request, offline} = await setup()
  const {ApiError} = await import('@/shared/api/apiError')
  await request('/api/words/-2', {method: 'PUT', body: JSON.stringify({knowledge_level: 4})})
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  fake.network.mockImplementation(async (path: string) => {
    if (path === '/auth/session') return {csrf_token: 'test-only'}
    throw new ApiError(409, 'Changed on the server')
  })
  await offline.syncOffline()
  expect(offline.offlineStatus().issues).toMatchObject([{message: 'Changed on the server'}])
  expect(fake.replica!.changes).toHaveLength(1)
  expect((await request('/api/words/-2') as {knowledge_level: number}).knowledge_level).toBe(4)
})

it('opens the saved copy during a server outage but still rejects an expired session', async () => {
  const {request, offline} = await setup()
  const {ApiError} = await import('@/shared/api/apiError')
  fake.network.mockRejectedValueOnce(new ApiError(503, 'Service unavailable'))
  await expect(request('/auth/session')).resolves.toMatchObject({authenticated: true})
  expect(offline.offlineStatus().offline).toBe(true)
  expect(fake.network.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal)
  fake.network.mockRejectedValueOnce(new ApiError(401, 'Not authenticated'))
  await expect(request('/auth/session')).rejects.toMatchObject({status: 401})
})

it.each([
  {name: 'refreshes failed settings when a manual sync succeeds after a server outage', path: '/account/offline', editing: false},
  {name: 'defers the recovery refresh until the user leaves the word editor', path: '/words/2/edit', editing: true},
])('$name', async ({path, editing}) => {
  const {request, offline} = await setup()
  const {remapId} = await import('../changes')
  remapId(fake.replica!, 'topic', -1, 1)
  remapId(fake.replica!, 'word', -2, 2)
  const {DEFAULT_PREFERENCES, loadPreferences, preferencesSnapshot} = await import('@/features/preferences/api')
  const {PreferencesEffects} = await import('@/features/preferences/PreferencesEffects')
  await request('/api/words/2', {method: 'PUT', body: JSON.stringify({knowledge_level: 4})})

  // A server outage can leave the browser online, so recovery never fires an online event.
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  fake.network.mockRejectedValue(new TypeError('Could not reach Lexora'))
  await request('/auth/session')
  await loadPreferences()
  expect(preferencesSnapshot()).toMatchObject({status: 'error', error: expect.stringContaining('Could not load settings')})
  expect(offline.offlineStatus()).toMatchObject({offline: true, pending: 1})
  const router = createMemoryRouter([{path: '*', element: createElement(PreferencesEffects)}], {initialEntries: [path]})
  render(createElement(QueryClientProvider, {client: new QueryClient()},
    createElement(RouterProvider, {router})))

  fake.network.mockImplementation(async (path: string) => {
    if (path === '/auth/session') return {csrf_token: 'test-only'}
    if (path === '/api/offline/changes') return {entity_id: 2}
    if (path === '/api/offline/snapshot?include_revisions=true&include_cursor=true&cursor_version=2') return {version: 1, words: fake.replica!.words, topics: fake.replica!.topics}
    if (path === '/api/preferences') return {...DEFAULT_PREFERENCES, page_size: 100}
    throw new Error(`Unexpected path: ${path}`)
  })

  await act(() => offline.syncOffline(true))
  expect(offline.offlineStatus()).toMatchObject({offline: false, pending: 0})
  if (editing) {
    expect(preferencesSnapshot()).toMatchObject({status: 'error', values: {page_size: 50}})
    await act(() => router.navigate('/account/offline'))
  }
  await waitFor(() => expect(preferencesSnapshot()).toMatchObject({status: 'saved', error: '', values: {page_size: 100}}))
})

it('keeps local edits responsive during a slow snapshot and never overwrites those edits', async () => {
  const {request, offline} = await setup()
  const {remapId} = await import('../changes')
  remapId(fake.replica!, 'topic', -1, 1)
  remapId(fake.replica!, 'word', -2, 2)
  const server = structuredClone(fake.replica!)
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  let snapshotStarted!: () => void, releaseSnapshot!: () => void
  const started = new Promise<void>(resolve => { snapshotStarted = resolve })
  const slowSnapshot = new Promise<void>(resolve => { releaseSnapshot = resolve })
  let firstSnapshot = true
  fake.network.mockImplementation(async (path: string, init: RequestInit) => {
    if (path === '/auth/session') return {csrf_token: 'test-only'}
    if (path === '/api/offline/snapshot?include_revisions=true&include_cursor=true&cursor_version=2') {
      const copy = structuredClone(server)
      if (firstSnapshot) { firstSnapshot = false; snapshotStarted(); await slowSnapshot }
      return copy
    }
    const edit = JSON.parse(String(init.body))
    Object.assign(server.words[0], edit.data)
    return {entity_id: edit.entity_id}
  })
  const syncing = offline.syncOffline(true)
  await started
  const editing = request('/api/words/2', {method: 'PUT', body: JSON.stringify({knowledge_level: 4})})
  try {
    const result = await Promise.race([editing, new Promise(resolve => setTimeout(() => resolve('blocked'), 40))])
    expect(result).toMatchObject({knowledge_level: 4})
  } finally { releaseSnapshot(); await syncing; await editing }
  await offline.syncOffline(true)
  expect(fake.replica!.words[0].knowledge_level).toBe(4)
  expect(fake.replica!.changes).toHaveLength(0)
})

it('retains a second local edit made while the first change is uploading', async () => {
  const {request, offline} = await setup()
  const {remapId} = await import('../changes')
  remapId(fake.replica!, 'topic', -1, 1)
  remapId(fake.replica!, 'word', -2, 2)
  await request('/api/words/2', {method: 'PUT', body: JSON.stringify({knowledge_level: 4})})
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  let uploadStarted!: () => void, releaseUpload!: () => void
  const started = new Promise<void>(resolve => { uploadStarted = resolve })
  const slowUpload = new Promise<void>(resolve => { releaseUpload = resolve })
  const beforeLevels: number[] = []
  fake.network.mockImplementation(async (path: string, init: RequestInit) => {
    if (path === '/auth/session') return {csrf_token: 'test-only'}
    if (path === '/api/offline/snapshot?include_revisions=true&include_cursor=true&cursor_version=2') return structuredClone(fake.replica)
    const edit = JSON.parse(String(init.body))
    beforeLevels.push(edit.before.knowledge_level)
    if (beforeLevels.length === 1) { uploadStarted(); await slowUpload }
    return {entity_id: edit.entity_id}
  })
  const syncing = offline.syncOffline()
  await started
  const editing = request('/api/words/2', {method: 'PUT', body: JSON.stringify({knowledge_level: 5})})
  try {
    await expect(Promise.race([editing, new Promise(resolve => setTimeout(() => resolve('blocked'), 40))])).resolves.toMatchObject({knowledge_level: 5})
  } finally { releaseUpload(); await syncing; await editing }
  expect(beforeLevels).toEqual([1, 4])
  expect(fake.replica!.words[0].knowledge_level).toBe(5)
  expect(fake.replica!.changes).toHaveLength(0)
})

it('preserves a newly completed practice item while refreshing the saved vocabulary', async () => {
  fake.ios = true
  Object.defineProperty(navigator, 'locks', {configurable: true, value: {}})
  const {request, offline} = await setup()
  const mix = await request('/api/smart-review') as StudyQueue
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  let snapshotStarted!: () => void, releaseSnapshot!: () => void
  const started = new Promise<void>(resolve => { snapshotStarted = resolve })
  const slowSnapshot = new Promise<void>(resolve => { releaseSnapshot = resolve })
  let snapshots = 0
  fake.network.mockImplementation(async (path: string) => {
    if (path === '/auth/session') return {csrf_token: 'test-only'}
    const snapshot = {version: 1, words: structuredClone(fake.replica!.words), topics: structuredClone(fake.replica!.topics)}
    if (++snapshots === 1) { snapshotStarted(); await slowSnapshot }
    return snapshot
  })
  const syncing = offline.syncOffline(true)
  await started
  const completing = request(`/api/smart-review/items/${mix.items[0].id}/complete`, {method: 'POST'})
  try {
    await expect(Promise.race([completing, new Promise(resolve => setTimeout(() => resolve('blocked'), 40))])).resolves.toMatchObject({completed_count: 1})
  } finally { releaseSnapshot(); await syncing; await completing }
  expect(fake.replica!.mixes!.en.completed_count).toBe(1)
  expect(snapshots).toBe(1)
})

it('keeps an edit saved after the removal confirmation', async () => {
  const {request, offline} = await setup()
  let release!: () => void
  fake.lock = new Promise<void>(resolve => { release = resolve })
  const status = offline.offlineStatus()
  const edited = request('/api/words/-2', {method: 'PUT', body: '{"knowledge_level":4}'})
  const removed = offline.removeOffline(status.stagedRecallCount, status.pending, status.revision)
  release()
  await expect(edited).resolves.toMatchObject({knowledge_level: 4})
  await expect(removed).rejects.toThrow('New offline edits were saved')
  expect(fake.replica?.changes).toHaveLength(1)
})

it('resumes an interrupted catalog refresh from the last persisted page', async () => {
  const {offline} = await setup(true)
  const {remapId} = await import('../changes')
  remapId(fake.replica!, 'topic', -1, 1)
  remapId(fake.replica!, 'word', -2, 21)
  const epoch = 'a'.repeat(32)
  const start = {version: 2, epoch, revision: '1', checkpoint: 'b'.repeat(32)} as const
  const page = {...start, revision: '2', after: {kind: 'word', id: 21}} as const
  const final = {...start, revision: '3'}
  fake.replica!.catalogEpoch = epoch
  fake.replica!.cursor = start
  const before = fake.replica!.savedAt
  const words = structuredClone(fake.replica!.words)
  let calls = 0
  fake.network.mockImplementation(async (path: string, init: RequestInit) => {
    if (path === '/auth/session') return {csrf_token: 'test-only'}
    if (path !== '/api/offline/cursor') throw new TypeError('Optional practice endpoint unavailable')
    const request = JSON.parse(String(init.body))
    if (++calls === 1) {
      expect(request.cursor).toEqual(start)
      return {version: 1, words, topics: [], removed_word_ids: [], removed_topic_ids: [], cursor: page, has_more: true}
    }
    expect(request.cursor).toEqual(page)
    if (calls === 2) throw new TypeError('Connection interrupted between pages')
    return {version: 1, words, topics: [], removed_word_ids: [], removed_topic_ids: [], cursor: final, has_more: false}
  })
  await offline.syncOffline(true)
  expect(fake.replica).toMatchObject({cursor: start, refreshDraft: {cursor: page}, savedAt: before, refreshPending: true})
  await offline.syncOffline(true)
  expect(fake.replica!.cursor).toEqual(final)
  expect(fake.replica!.refreshPending).toBeUndefined()
})

it('preserves verified Daily Mix progress when resuming an older backup from the same library', async () => {
  const {offline, request} = await setup()
  const {remapId} = await import('../changes')
  remapId(fake.replica!, 'topic', -1, 1)
  remapId(fake.replica!, 'word', -2, 21)
  const mix = await request('/api/smart-review') as StudyQueue
  await request(`/api/smart-review/items/${mix.items[0].id}/complete`, {method: 'POST'})
  const backup = structuredClone(fake.replica!)
  backup.mixReviewedAt = {21: new Date().toISOString()}
  await offline.restoreOfflineBackup(backup)
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  fake.network.mockResolvedValueOnce({version: 1, words: backup.words, topics: backup.topics})
  await offline.resumeOfflineSync()
  expect(fake.replica!.mixes!.en.completed_count).toBe(1)
  expect(fake.replica!.mixReviewedAt).toEqual(backup.mixReviewedAt)
})

it.each([
  {add_topic_ids: [-1], remove_topic_ids: [-1]},
  {knowledge_level: 3, remove_topic_ids: [999]},
  {add_topic_ids: []},
])('rejects invalid offline bulk actions without persisting any part of %j', async action => {
  const {request} = await setup()
  const before = structuredClone(fake.replica)
  await expect(request('/api/words/batch', {method: 'PATCH', body: JSON.stringify({word_ids: [-2], ...action})}))
    .rejects.toMatchObject({status: expect.any(Number)})
  expect(fake.replica).toEqual(before)
  expect(fake.write).not.toHaveBeenCalled()
})

it('queues a bulk edit once when the selection contains both local and synced IDs', async () => {
  const {request} = await setup()
  fake.replica!.wordAliases = {[-2]: 22}
  fake.replica!.words[0].id = 22
  const result = await request('/api/words/batch', {
    method: 'PATCH', body: JSON.stringify({word_ids: [-2, 22], knowledge_level: 3}),
  })
  expect(result).toEqual({updated: 1})
  expect(fake.replica!.changes).toHaveLength(1)
})

it('keeps the local create queued when a receipt returns a temporary ID', async () => {
  const {request, offline} = await setup()
  await request('/api/topics', {method: 'POST', body: JSON.stringify({name: 'Directions'})})
  const queued = structuredClone(fake.replica!.changes)
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  fake.network.mockResolvedValueOnce({csrf_token: 'test-only'}).mockResolvedValueOnce({entity_id: -9})
  await offline.syncOffline(true)
  expect(offline.offlineStatus().error).toContain('verify the upload receipt')
  expect(fake.replica!.changes).toEqual(queued)
  expect(fake.replica!.topicAliases).toBeUndefined()
})

it('restores a verified mix in another library without leaking or losing progress', async () => {
  const {offline, request} = await setup()
  const {remapId} = await import('../changes')
  remapId(fake.replica!, 'topic', -1, 1)
  remapId(fake.replica!, 'word', -2, 21)
  const en = await request('/api/smart-review') as StudyQueue
  const backup = structuredClone(fake.replica!)
  const spanish = {...backup.words[0], id: 22, language: 'es' as const, term: 'hola', topic_ids: [2]}
  backup.words.push(spanish)
  backup.topics.push({...backup.topics[0], id: 2, language: 'es', name: 'Saludos'})
  backup.mixes!.es = {...en, id: -5, total_count: 2, completed_count: 1, items: [
    {...en.items[0], id: -6, word_id: 22, word: spanish, is_completed: true},
    {...en.items[0], id: -7}, // Inconsistent English reference must be dropped.
  ]}
  await offline.restoreOfflineBackup(backup)
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  fake.network.mockResolvedValueOnce({version: 1, words: backup.words, topics: backup.topics})
  await offline.resumeOfflineSync()
  expect(fake.replica!.mixes!.en.total_count).toBe(1)
  expect(fake.replica!.mixes!.es).toMatchObject({total_count: 1, completed_count: 1,
    items: [{id: -6, word_id: 22, is_completed: true, word: {topic_ids: [2]}}]})
})

it.each(['remove', 'resume', 'replace', 'logout'])('keeps unverified recall when storage fails during %s', async action => {
  const {request, offline} = await setup()
  const history = await import('@/features/stats/model/recallHistory')
  vi.spyOn(history, 'pendingRecallCount').mockRejectedValue(new Error('Cannot read practice history'))
  fake.replica!.restorePaused = true
  const before = structuredClone(fake.replica!)
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  const operation = () => {
    if (action === 'remove') return offline.removeOffline()
    if (action === 'resume') return offline.resumeOfflineSync()
    if (action === 'replace') return offline.restoreOfflineBackup({...before, words: []})
    return request('/auth/logout', {method: 'POST'})
  }
  await expect(operation()).rejects.toThrow('Cannot read practice history')
  expect(fake.write).not.toHaveBeenCalled()
  expect(fake.replica).toEqual(before)
  expect(fake.network).not.toHaveBeenCalled()
})

it('retries on reconnect and focus until the server acknowledges sign-out', async () => {
  const listeners = vi.spyOn(window, 'addEventListener')
  const {offline} = await setup(true)
  const {retryDeferredLogout} = await import('../offlineSession')
  expect(listeners).toHaveBeenCalledWith('online', retryDeferredLogout)
  expect(listeners).toHaveBeenCalledWith('focus', retryDeferredLogout)
  expect(offline.offlineStatus().saved).toBe(true)
  localStorage.setItem('lexora-offline-logout', '1')
  fake.network.mockRejectedValueOnce(new TypeError('Offline')).mockResolvedValue({ok: true})
  retryDeferredLogout()
  await fake.lock
  expect(localStorage.getItem('lexora-offline-logout')).toBe('1')
  retryDeferredLogout()
  retryDeferredLogout()
  await fake.lock
  expect(localStorage.getItem('lexora-offline-logout')).toBeNull()
  expect(fake.network.mock.calls.map(([path]) => path)).toEqual(['/auth/logout', '/auth/logout'])
})

it.each([true, false])('checks a delayed bootstrap against the current login (same session: %s)', async same => {
  const {request} = await setup(true)
  const {CSRF_TOKEN_STORAGE_KEY} = await import('@/shared/auth/storage')
  localStorage.removeItem(CSRF_TOKEN_STORAGE_KEY)
  fake.network.mockResolvedValueOnce({authenticated: true, csrf_token: 'test-a'})
  const pending = request('/auth/session')
  localStorage.setItem(CSRF_TOKEN_STORAGE_KEY, same ? 'test-a' : 'test-b')
  await expect(pending).resolves.toMatchObject({authenticated: same})
  localStorage.removeItem(CSRF_TOKEN_STORAGE_KEY)
})

it('honours a queued sign-out even if the saved library cannot open', async () => {
  fake.read.mockImplementationOnce(() => { throw new Error('Unavailable') })
    .mockImplementationOnce(() => { throw new Error('Still unavailable') })
  const {offline, request, refresh} = await setup(true)
  expect(offline.offlineStatus().error).toMatch(/storage/)
  localStorage.setItem('lexora-offline-logout', '1')
  fake.network.mockResolvedValue({ok: true})
  await expect(request('/auth/session')).resolves.toMatchObject({authenticated: false})
  expect(fake.network.mock.calls.map(([path]) => path)).toEqual(['/auth/logout'])
  expect(localStorage.getItem('lexora-offline-logout')).toBeNull()
  await offline.initializeOffline(refresh)
  expect(offline.offlineStatus().saved).toBe(true)
})

it('does not let a late sync session response renew offline access after sign-out', async () => {
  const {offline, request} = await setup(true)
  const {CSRF_TOKEN_STORAGE_KEY} = await import('@/shared/auth/storage')
  const {hasOfflineAccess} = await import('@/shared/auth/offlineAccess')
  let finish!: () => void
  fake.network.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({csrf_token: 'test-old'})
  })).mockResolvedValue({ok: true})
  const sync = offline.syncOffline(true)
  await waitFor(() => expect(finish).toBeDefined())
  await request('/auth/logout', {method: 'POST'})
  localStorage.removeItem(CSRF_TOKEN_STORAGE_KEY)
  expect(hasOfflineAccess()).toBe(false)
  finish()
  await sync
  expect(hasOfflineAccess()).toBe(false)
  expect(localStorage.getItem(CSRF_TOKEN_STORAGE_KEY)).toBeNull()
})

it('finishes a deferred sign-out before starting a new session', async () => {
  const {request} = await setup(true)
  localStorage.setItem('lexora-offline-logout', '1')
  fake.network.mockResolvedValueOnce({ok: true}).mockResolvedValueOnce({ok: true, csrf_token: 'test-only'})
  await request('/auth/login', {method: 'POST'})
  expect(fake.network.mock.calls.map(([path]) => path)).toEqual(['/auth/logout', '/auth/login'])
  expect(localStorage.getItem('lexora-offline-logout')).toBeNull()
})

it('keeps a failed deferred logout for retry without starting a new session', async () => {
  const {request} = await setup(true)
  localStorage.setItem('lexora-offline-logout', '1')
  fake.network.mockRejectedValueOnce(new TypeError('Disconnected'))
  await expect(request('/auth/login', {method: 'POST'})).rejects.toThrow('Disconnected')
  await expect(request('/api/words')).rejects.toMatchObject({status: 401})
  expect(fake.network.mock.calls.map(([path]) => path)).toEqual(['/auth/logout'])
  expect(localStorage.getItem('lexora-offline-logout')).toBe('1')
})

it.each(['read', 'write'])('rechecks offline access when a %s reaches the front of the storage queue', async action => {
  const {request} = await setup()
  const before = structuredClone(fake.replica)
  let release!: () => void
  fake.lock = new Promise<void>(resolve => { release = resolve })
  const pending = action === 'write'
    ? request('/api/topics', {method: 'POST', body: JSON.stringify({name: 'After sign-out'})})
    : request('/api/words')
  localStorage.removeItem('lexora-offline-access')
  release()
  await expect(pending).rejects.toMatchObject({status: 401})
  expect(fake.replica).toEqual(before)
  expect(fake.network).not.toHaveBeenCalled()
})

it('does not send a queued local edit to the server after the saved copy is removed', async () => {
  const {request} = await setup(true)
  let release!: () => void
  fake.lock = new Promise<void>(resolve => { release = resolve })
  const pending = request('/api/topics', {method: 'POST', body: JSON.stringify({name: 'Removed copy'})})
  fake.replica = undefined
  release()
  await expect(pending).rejects.toMatchObject({status: 409})
  expect(fake.network).not.toHaveBeenCalled()
})

it.each(['expired', 'inactive', 'invalid deadline'])('rejects completion of an %s offline mix and renews on read', async state => {
  const {request} = await setup()
  const mix = await request('/api/smart-review') as StudyQueue
  const saved = fake.replica!.mixes!.en
  if (state === 'inactive') saved.is_active = false
  else saved.expires_at = state === 'expired' ? '2000-01-01T00:00:00Z' : 'not-a-date'
  const before = structuredClone(fake.replica)
  await expect(request(`/api/smart-review/items/${mix.items[0].id}/complete?compact=true`, {method: 'POST'}))
    .rejects.toMatchObject({status: 404})
  expect(fake.replica).toEqual(before)
  const fresh = await request('/api/smart-review') as StudyQueue
  expect(fresh.id).not.toBe(mix.id)
  expect(fresh.completed_count).toBe(0)
})

it('does not save a delayed edit in the wrong translation context', async () => {
  const {request} = await setup()
  const before = structuredClone(fake.replica)
  const pending = request('/api/words/-2', {
    method: 'PUT', headers: {'X-Lexora-Language': 'en', 'X-Lexora-Translation-Language': 'en'},
    body: JSON.stringify({definition: 'New definition', translation_language: 'en'}),
  })
  await expect(pending).rejects.toMatchObject({status: 409})
  expect(fake.replica).toEqual(before)
})

it('does not persist or count a duplicate practice acknowledgement twice', async () => {
  const {request} = await setup()
  const mix = await request('/api/smart-review') as StudyQueue
  const complete = () => request(`/api/smart-review/items/${mix.items[0].id}/complete`, {method: 'POST'})
  const first = await complete()
  fake.write.mockClear()
  expect(await complete()).toEqual(first)
  expect(fake.write).not.toHaveBeenCalled()
})

it('returns a whole offline topic from a single saved snapshot without changing normal pagination', async () => {
  const {request} = await setup()
  const word = fake.replica!.words[0]
  fake.replica!.words = Array.from({length: 412}, (_, id) => ({...word, id: id + 1, term: 'entry ' + id}))
  const url = '/api/words?topic_id=-1&page_size=200'
  const complete = await request(url, {allWordPages: true} as RequestInit) as {words: unknown[]}
  expect(complete.words).toHaveLength(412)
  expect(complete).toMatchObject({total: 412, total_pages: 1})
  expect((await request(url) as {words: unknown[]}).words).toHaveLength(200)
})
