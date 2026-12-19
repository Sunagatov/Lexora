import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {
  clearRecallHistory,
  discardFailedRecallAttempt,
  exportPendingRecallAttempts,
  failedRecallAttempts,
  loadDueRecallWords,
  loadRecallHistory,
  pendingRecallCount,
  readRecallHistory,
  refreshOfflinePractice,
  refreshRecallSyncStatus,
  recallSyncStatus,
  saveRecallAttempt,
  subscribeRecallSync,
  summarizeRecallHistory,
  syncRecallAttempts,
  type RecallAttempt,
} from '@/features/stats/model/recallHistory'
import {ApiError, networkRequest} from '@/shared/api/http'
import {CSRF_TOKEN_STORAGE_KEY} from '@/shared/auth/storage'
import {mergeRestoredRecall, readReplica} from '@/features/offline/storage'
import type {Replica} from '@/features/offline/types'

const store = vi.hoisted(() => ({attempts: [] as RecallAttempt[], paused: false, catalogEpoch: undefined as string | undefined}))
vi.mock('@/features/offline/storage', async importOriginal => ({
  ...await importOriginal<typeof import('@/features/offline/storage')>(),
  appendRecallOutcome: async (row: RecallAttempt, exists: (item: RecallAttempt) => boolean) => {
    if (store.paused) throw new Error('Resume the restored library before recording recall.')
    if (!store.attempts.some(exists)) store.attempts = [...store.attempts, row]
  },
  readOfflineValue: async () => store.attempts,
  readRecallUploadState: async () => ({attempts: store.attempts, paused: store.paused, hasReplica: true, catalogEpoch: store.catalogEpoch}),
  mutateOfflineValue: async (_: string, update: (rows: RecallAttempt[]) => RecallAttempt[]) => {
    store.attempts = update(store.attempts)
  },
  mutateRecallHistoryForCatalog: async (expected: string | undefined, update: (rows: RecallAttempt[]) => RecallAttempt[]) => {
    if (store.paused || store.catalogEpoch !== expected) return false
    store.attempts = update(store.attempts)
    return true
  },
  deleteOfflineValue: async () => { store.attempts = [] },
  readReplica: vi.fn(),
}))
vi.mock('@/shared/api/http', async importOriginal => ({
  ...await importOriginal<typeof import('@/shared/api/http')>(), networkRequest: vi.fn(),
}))

function attempt(number: number, fields: Partial<RecallAttempt> = {}): RecallAttempt {
  return {
    id: `95c75fa6-bb71-4aea-8b8c-${String(number).padStart(12, '0')}`,
    wordId: number, recalled: true, occurredAt: '2025-11-28T17:00:00Z', language: 'en', translationLanguage: 'ru',
    ...fields,
  }
}

function sentIds(init?: RequestInit): string[] {
  return (JSON.parse(String(init?.body)).attempts as Array<{id: string}>).map(item => item.id)
}

async function mergePendingRecallAttempts(rows: RecallAttempt[]) {
  store.attempts = mergeRestoredRecall(store.attempts, rows)
  await refreshRecallSyncStatus()
}

beforeEach(async () => {
  store.paused = false
  store.catalogEpoch = undefined
  vi.stubGlobal('indexedDB', {})
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  localStorage.setItem(CSRF_TOKEN_STORAGE_KEY, 'test')
  vi.mocked(networkRequest).mockReset()
  vi.mocked(readReplica).mockReset()
  await clearRecallHistory()
})

it('keeps restored recall attempts local even on manual retry until the backup is resumed', async () => {
  await mergePendingRecallAttempts([attempt(1)])
  store.paused = true
  await syncRecallAttempts(true)
  expect(recallSyncStatus().pending).toBe(1)
  expect(networkRequest).not.toHaveBeenCalled()
  store.paused = false
  vi.mocked(networkRequest).mockResolvedValueOnce({accepted_ids: [attempt(1).id], discarded_ids: []})
  await syncRecallAttempts()
  expect(recallSyncStatus().pending).toBe(0)
})

it('blocks recording recall for a restored library pending verification', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  const existing = attempt(1), next = attempt(2)
  store.attempts = [existing]
  store.paused = true

  await expect(saveRecallAttempt(next)).rejects.toThrow('Resume the restored library before recording recall')
  expect(await readRecallHistory()).toEqual([existing])

  store.paused = false
  await saveRecallAttempt(next)
  expect(await readRecallHistory()).toEqual([existing, next])
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.removeItem(CSRF_TOKEN_STORAGE_KEY)
})

it('surfaces temporary sync errors and clears queued outcomes only after acknowledgments', async () => {
  const changed = vi.fn()
  const unsubscribe = subscribeRecallSync(changed)
  const kept = attempt(1), purged = attempt(2)
  await mergePendingRecallAttempts([kept, purged])
  vi.mocked(networkRequest).mockRejectedValueOnce(new TypeError('Failed to fetch'))

  await syncRecallAttempts()
  expect(recallSyncStatus()).toMatchObject({pending: 2, failed: 0, busy: false, error: expect.any(String)})
  expect(await pendingRecallCount()).toBe(2)
  expect(changed).toHaveBeenCalled()

  vi.mocked(networkRequest).mockResolvedValueOnce({accepted_ids: [kept.id], discarded_ids: [purged.id]})
  await syncRecallAttempts(true)
  expect(recallSyncStatus()).toEqual({pending: 0, failed: 0, busy: false, error: undefined})
  expect(await readRecallHistory()).toEqual([{...kept, uploaded: true}])
  unsubscribe()
})

it('isolates permanent validation failures and retries quarantined outcomes only on request', async () => {
  const conflict = attempt(1), valid = attempt(2), rejected = attempt(3), other = attempt(4)
  await mergePendingRecallAttempts([conflict, valid, rejected, other])
  let reject = true
  vi.mocked(networkRequest).mockImplementation(async <T>(_path: string, init?: RequestInit) => {
    const ids = sentIds(init)
    if (reject && ids.includes(conflict.id!)) throw new ApiError(409, 'A recall attempt ID was reused')
    if (reject && ids.includes(rejected.id!)) {
      throw new ApiError(422, 'Invalid attempt', {code: 'recall_timestamp_ahead'})
    }
    return {accepted_ids: ids, discarded_ids: []} as T
  })

  await syncRecallAttempts()
  expect(recallSyncStatus()).toMatchObject({pending: 0, failed: 2, busy: false, error: expect.any(String)})
  expect(await pendingRecallCount()).toBe(2)
  expect((await exportPendingRecallAttempts()).map(row => row.id)).toEqual([conflict.id, rejected.id])
  expect((await exportPendingRecallAttempts()).map(row => row.syncError)).toEqual([
    'A recall attempt conflicts with one on the server.',
    'The recall attempt was more than five minutes ahead of the server.',
  ])
  const calls = vi.mocked(networkRequest).mock.calls.length
  await syncRecallAttempts()
  expect(vi.mocked(networkRequest)).toHaveBeenCalledTimes(calls)

  reject = false
  await syncRecallAttempts(true)
  expect(await pendingRecallCount()).toBe(0)
  expect(recallSyncStatus()).toEqual({pending: 0, failed: 0, busy: false, error: undefined})
})

it('quarantines a whole mismatched catalog cohort and uploads bound and legacy cohorts separately', async () => {
  const first = attempt(1, {catalogEpoch: 'old'}), second = attempt(2, {catalogEpoch: 'old'})
  const current = attempt(3, {catalogEpoch: 'current'}), legacy = attempt(4)
  await mergePendingRecallAttempts([first, current, second, legacy])
  const sent: Array<[string | null, string[]]> = []
  vi.mocked(networkRequest).mockImplementation(async <T>(_path: string, init?: RequestInit) => {
    const catalog = new Headers(init?.headers).get('X-Lexora-Catalog-Epoch')
    const ids = sentIds(init)
    sent.push([catalog, ids])
    if (catalog === 'old') throw new ApiError(409, 'Catalog changed', {code: 'offline_catalog_mismatch'})
    return {accepted_ids: ids, discarded_ids: []} as T
  })

  await syncRecallAttempts()
  expect(sent).toEqual([['old', [first.id, second.id]], ['current', [current.id]], [null, [legacy.id]]])
  expect(await exportPendingRecallAttempts()).toEqual([
    {...first, syncError: expect.stringMatching(/different Lexora library/)},
    {...second, syncError: expect.stringMatching(/different Lexora library/)},
  ])
  expect(await readRecallHistory()).toContainEqual({...current, uploaded: true})
  expect(recallSyncStatus()).toMatchObject({pending: 0, failed: 2, busy: false})
  await syncRecallAttempts()
  expect(sent).toHaveLength(3)
})

it('preserves genuine history alongside a conflicting local outcome until the failed attempt is discarded', async () => {
  const kept = attempt(1, {syncError: 'Recall ID conflict'}), acknowledged = attempt(2, {uploaded: true})
  const legacy = attempt(3, {id: undefined})
  await mergePendingRecallAttempts([kept, acknowledged, legacy, kept])
  const copied = await exportPendingRecallAttempts()
  expect(copied.map(row => row.wordId)).toEqual([1, 3])
  expect(copied[0].id).toBe(kept.id)
  expect(copied[1].id).toEqual(expect.any(String))
  expect(await exportPendingRecallAttempts()).toEqual(copied)

  vi.mocked(networkRequest).mockResolvedValueOnce({attempts: [{
    id: kept.id, word_id: kept.wordId, recalled: false, occurred_at: kept.occurredAt,
    language: kept.language, translation_language: kept.translationLanguage,
  }]})
  const history = await loadRecallHistory('en', 'ru')
  expect(history).toContainEqual({...kept, recalled: false, uploaded: true, syncError: undefined})
  expect(summarizeRecallHistory(history, 'en', 'ru')).toMatchObject({attempts: 2, recalled: 1})
  expect(await exportPendingRecallAttempts()).toEqual(copied)
  expect(recallSyncStatus()).toMatchObject({pending: 1, failed: 1, busy: false})
  expect(await failedRecallAttempts()).toEqual([kept])

  await discardFailedRecallAttempt(copied[1].id!)
  expect(await exportPendingRecallAttempts()).toEqual(copied)
  await discardFailedRecallAttempt(kept.id!)
  expect(await failedRecallAttempts()).toEqual([])
  expect(await exportPendingRecallAttempts()).toEqual([copied[1]])
  expect(await readRecallHistory()).toContainEqual({...kept, recalled: false, uploaded: true, syncError: undefined})
})

it('clears a temporary failure if history confirms that the server accepted the same outcome', async () => {
  const pending = attempt(1)
  await mergePendingRecallAttempts([pending])
  vi.mocked(networkRequest).mockRejectedValueOnce(new TypeError('Lost response'))
  await syncRecallAttempts()
  expect(recallSyncStatus().error).toBeTruthy()

  vi.mocked(networkRequest).mockResolvedValueOnce({attempts: [{
    id: pending.id, word_id: pending.wordId, recalled: pending.recalled, occurred_at: '2025-11-28T20:00:00+03:00',
    language: pending.language, translation_language: pending.translationLanguage,
  }]})
  await loadRecallHistory('en', 'ru')
  expect(await pendingRecallCount()).toBe(0)
  expect(recallSyncStatus()).toEqual({pending: 0, failed: 0, busy: false, error: undefined})
})

it('keeps an old-catalog attempt pending on an identical server outcome and preserves current epoch metadata', async () => {
  const stale = attempt(1, {catalogEpoch: 'old'}), current = attempt(2, {catalogEpoch: 'current'})
  store.attempts = [stale, current]
  store.catalogEpoch = 'current'
  vi.mocked(networkRequest).mockResolvedValueOnce({epoch: 'current', attempts: [stale, current].map(row => ({
    id: row.id, word_id: row.wordId, recalled: row.recalled, occurred_at: row.occurredAt,
    language: row.language, translation_language: row.translationLanguage,
  }))})

  const history = await loadRecallHistory('en', 'ru')
  expect(await exportPendingRecallAttempts()).toEqual([stale])
  expect(history).toContainEqual({...current, uploaded: true})
  expect(history).not.toContainEqual(stale)
  expect(summarizeRecallHistory(history, 'en', 'ru')).toMatchObject({attempts: 2, recalled: 2})
})

it('never treats a catalog-rejected outcome as accepted by unbound history', async () => {
  const rejected = attempt(1, {catalogEpoch: 'old', syncError: 'This recall attempt belongs to a different Lexora library.'})
  store.attempts = [rejected]
  vi.mocked(networkRequest).mockResolvedValueOnce({attempts: [{
    id: rejected.id, word_id: rejected.wordId, recalled: rejected.recalled, occurred_at: rejected.occurredAt,
    language: rejected.language, translation_language: rejected.translationLanguage,
  }]})

  const history = await loadRecallHistory('en', 'ru')
  expect(await failedRecallAttempts()).toEqual([rejected])
  expect(summarizeRecallHistory(history, 'en', 'ru')).toMatchObject({attempts: 1, recalled: 1})
})

it('ignores rejected and future attempts for recall metrics and offline due practice', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  const recent = new Date(Date.now() - 1_000).toISOString()
  const future = new Date(Date.now() + 60_000).toISOString()
  const rejected = attempt(1, {syncError: 'Rejected', occurredAt: recent})
  const valid = attempt(2, {occurredAt: recent})
  const ahead = attempt(3, {occurredAt: future, uploaded: true})
  const stale = attempt(4, {catalogEpoch: 'old', occurredAt: recent})
  store.attempts = [rejected, valid, ahead, stale]
  store.catalogEpoch = 'current'
  vi.mocked(readReplica).mockResolvedValue({
    catalogEpoch: 'current',
    words: [1, 2, 3, 4].map(id => ({id, term: `Word ${id}`, knowledge_level: 1, is_active: true,
      translation_entries: ['перевод'], language: 'en'})),
  } as Replica)

  const history = await loadRecallHistory('en', 'ru')
  expect(summarizeRecallHistory(history, 'en', 'ru')).toMatchObject({attempts: 1, recalled: 1})
  const words = await loadDueRecallWords('en', 'ru', new AbortController().signal)
  expect(words.map(word => word.id)).toEqual([1, 3, 4])
})

it('removes scoped purges but preserves pending, other-language, and concurrently confirmed attempts', async () => {
  const purged = attempt(1, {uploaded: true}), posting = attempt(2)
  const otherTarget = attempt(3, {translationLanguage: 'en', uploaded: true})
  const quarantined = attempt(4, {syncError: 'Rejected'})
  store.attempts = [purged, posting, otherTarget, quarantined]
  let finishGet!: (value: {attempts: never[]}) => void
  const response = new Promise<{attempts: never[]}>(resolve => { finishGet = resolve })
  vi.mocked(networkRequest).mockImplementation(async <T>(_path: string, init?: RequestInit) => {
    if (init?.method === 'POST') return {accepted_ids: sentIds(init), discarded_ids: []} as T
    return await response as T
  })

  const reading = loadRecallHistory('en', 'ru')
  await vi.waitFor(() => expect(networkRequest).toHaveBeenCalledOnce())
  await syncRecallAttempts()
  finishGet({attempts: []})
  expect(await reading).toEqual([{...posting, uploaded: true}, otherTarget, quarantined])
})

it('does not let an older overlapping history request restore a newly reconciled purge', async () => {
  const removed = attempt(1, {uploaded: true})
  store.attempts = [removed]
  let finishFirst!: (value: unknown) => void
  const firstResponse = new Promise(resolve => { finishFirst = resolve })
  vi.mocked(networkRequest).mockImplementationOnce(async () => await firstResponse as never)
    .mockResolvedValueOnce({attempts: []})

  const reading = loadRecallHistory('en', 'ru')
  await vi.waitFor(() => expect(networkRequest).toHaveBeenCalledOnce())
  await loadRecallHistory('en', 'ru')
  finishFirst({attempts: [{
    id: removed.id, word_id: removed.wordId, recalled: removed.recalled, occurred_at: removed.occurredAt,
    language: removed.language, translation_language: removed.translationLanguage,
  }]})
  expect(await reading).toEqual([])
})

const recallWord = (id: number, fields = {}) => ({id, term: `Word ${id}`, knowledge_level: 1, is_active: true,
  language: 'en', translation_entries: ['перевод'], ...fields})

it('attaches the published catalog watermark to a card served offline', async () => {
  const epoch = 'a'.repeat(32)
  const readThrough = {revision: '43', checkpoint: 'b'.repeat(32)}
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  vi.mocked(readReplica).mockResolvedValue({catalogEpoch: epoch, words: [recallWord(1)], cursor: {
    version: 2, epoch, revision: '42', checkpoint: 'c'.repeat(32), read_through: readThrough,
  }} as Replica)

  const due = await loadDueRecallWords('en', 'ru', new AbortController().signal)
  expect(due).toMatchObject([{id: 1, recallCatalogEpoch: epoch, recallCheckpoint: {epoch, ...readThrough}}])
})

it('uses saved vocabulary and pending answers when the server is reachable', async () => {
  store.attempts = [attempt(1, {occurredAt: new Date().toISOString()})]
  vi.mocked(readReplica).mockResolvedValue({words: [recallWord(1), recallWord(2, {deleted_at: new Date().toISOString()}),
    recallWord(3)]} as Replica)
  vi.mocked(networkRequest).mockImplementation(async <T>(path: string, init?: RequestInit) => {
    if (init?.method === 'POST') throw new TypeError('Cannot upload')
    return (path.endsWith('/due') ? [recallWord(1), recallWord(2), recallWord(3)] : {attempts: []}) as T
  })
  const due = await loadDueRecallWords('en', 'ru', new AbortController().signal)
  expect(due.map(word => word.id)).toEqual([3])
})

it('offers temporary words for recall and waits for their permanent IDs before uploading', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  vi.mocked(readReplica).mockResolvedValue({words: [recallWord(-1)]} as Replica)
  const due = await loadDueRecallWords('en', 'ru', new AbortController().signal)
  expect(due.map(word => word.id)).toEqual([-1])
  const answer = attempt(1, {wordId: -1, occurredAt: new Date().toISOString()})
  await saveRecallAttempt(answer)
  expect(await pendingRecallCount()).toBe(1)
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  await syncRecallAttempts()
  expect(networkRequest).not.toHaveBeenCalled()
  store.attempts = [{...answer, wordId: 7}]
  vi.mocked(networkRequest).mockResolvedValue({accepted_ids: [answer.id], discarded_ids: []})
  await syncRecallAttempts()
  expect(JSON.parse(String(vi.mocked(networkRequest).mock.calls[0][1]?.body)).attempts[0].word_id).toBe(7)
  expect(await pendingRecallCount()).toBe(0)
})

it('tags imported recall history with the server catalog before a replica can change', async () => {
  const firstCatalog = 'a'.repeat(32), nextCatalog = 'b'.repeat(32)
  store.catalogEpoch = firstCatalog
  const oldAnswer = attempt(21, {occurredAt: new Date().toISOString()})
  vi.mocked(networkRequest).mockResolvedValueOnce({epoch: firstCatalog, attempts: [{id: oldAnswer.id,
    word_id: 21, language: 'en', translation_language: 'ru', occurred_at: oldAnswer.occurredAt, recalled: true}]})
  const history = await loadRecallHistory('en', 'ru')
  expect(history[0].catalogEpoch).toBe(firstCatalog)

  store.catalogEpoch = nextCatalog
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  vi.mocked(readReplica).mockResolvedValue({catalogEpoch: nextCatalog, words: [recallWord(21)]} as Replica)
  const due = await loadDueRecallWords('en', 'ru', new AbortController().signal)
  expect(due.map(word => word.id)).toEqual([21])
})

it('downloads practice across languages and tracks new outcomes by the identified catalog', async () => {
  const catalog = 'a'.repeat(32)
  store.catalogEpoch = catalog
  const enrolled = [attempt(21), attempt(22, {language: 'de', translationLanguage: 'en'})]
  vi.mocked(networkRequest).mockResolvedValueOnce({epoch: catalog, mix_reviewed_at: {21: enrolled[0].occurredAt},
    attempts: enrolled.map(row => ({id: row.id, word_id: row.wordId, language: row.language,
      translation_language: row.translationLanguage, occurred_at: row.occurredAt, recalled: row.recalled}))})
  await expect(refreshOfflinePractice(undefined, catalog)).resolves.toEqual({epoch: catalog, mixReviewedAt: {21: enrolled[0].occurredAt}})
  expect(store.attempts).toEqual(enrolled.map(row => ({...row, catalogEpoch: catalog, uploaded: true})))
})

it('rejects a practice response if a restored catalog replaced the one that requested it', async () => {
  const original = 'a'.repeat(32), replacement = 'b'.repeat(32)
  store.catalogEpoch = original
  let release!: (response: unknown) => void
  vi.mocked(networkRequest).mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
  const refreshing = refreshOfflinePractice(undefined, original)
  await vi.waitFor(() => expect(networkRequest).toHaveBeenCalledOnce())
  store.catalogEpoch = replacement
  store.attempts = [attempt(1, {catalogEpoch: replacement})]
  release({epoch: original, attempts: [], mix_reviewed_at: {21: '2026-11-27T12:00:00Z'}})
  await expect(refreshing).resolves.toBeUndefined()
  expect(store.attempts).toEqual([attempt(1, {catalogEpoch: replacement})])
})

it('keeps a newer scoped history refresh while still merging other scopes from the practice download', async () => {
  const catalog = 'a'.repeat(32)
  store.catalogEpoch = catalog
  const purged = attempt(1, {catalogEpoch: catalog, uploaded: true})
  const german = attempt(2, {language: 'de'})
  store.attempts = [purged]
  let release!: (response: unknown) => void
  vi.mocked(networkRequest).mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    .mockResolvedValueOnce({epoch: catalog, attempts: []})
  const all = refreshOfflinePractice(undefined, catalog)
  await vi.waitFor(() => expect(networkRequest).toHaveBeenCalledOnce())
  await expect(loadRecallHistory('en', 'ru')).resolves.toEqual([])
  release({epoch: catalog, mix_reviewed_at: {}, attempts: [purged, german].map(row => ({id: row.id,
    word_id: row.wordId, language: row.language, translation_language: row.translationLanguage,
    occurred_at: row.occurredAt, recalled: row.recalled}))})
  await all
  expect(store.attempts).toEqual([{...german, catalogEpoch: catalog, uploaded: true}])
})

it('keeps legacy answers the server cannot verify and syncs a current checkpoint in the same library', async () => {
  const epoch = 'a'.repeat(32)
  const stalePoint = {epoch, revision: '41', checkpoint: 'b'.repeat(32)}
  const currentPoint = {epoch, revision: '41', checkpoint: 'c'.repeat(32)}
  const legacy = attempt(1, {catalogEpoch: epoch})
  const stale = attempt(2, {catalogEpoch: epoch, catalogCheckpoint: stalePoint, wordCreatedAt: '2025-01-01T00:00:00Z'})
  const current = attempt(3, {catalogEpoch: epoch, catalogCheckpoint: currentPoint, wordCreatedAt: '2025-02-01T00:00:00Z'})
  store.attempts = [legacy, stale, current]
  vi.mocked(networkRequest)
    .mockResolvedValueOnce({accepted_ids: [], discarded_ids: [], unverified_ids: [legacy.id]})
    .mockRejectedValueOnce(new ApiError(409, 'Catalog mismatch', {code: 'offline_catalog_mismatch'}))
    .mockResolvedValueOnce({accepted_ids: [current.id], discarded_ids: []})

  await syncRecallAttempts()

  expect(recallSyncStatus()).toMatchObject({pending: 0, failed: 2})
  expect(await exportPendingRecallAttempts()).toEqual([
    expect.objectContaining({id: legacy.id, syncError: expect.stringContaining('could not be verified')}),
    expect.objectContaining({id: stale.id, catalogCheckpoint: stalePoint, syncError: expect.any(String)}),
  ])
  const requests = vi.mocked(networkRequest).mock.calls
  expect(requests.map(([, init]) => sentIds(init))).toEqual([[legacy.id], [stale.id], [current.id]])
  expect(requests[2][1]?.headers).toMatchObject({
    'X-Lexora-Catalog-Epoch': epoch, 'X-Lexora-Catalog-Revision': '41', 'X-Lexora-Catalog-Checkpoint': currentPoint.checkpoint,
  })
  expect(JSON.parse(String(requests[2][1]?.body)).attempts[0].word_created_at).toEqual(current.wordCreatedAt)
})

it('distinguishes an unavailable offline library from a real empty practice queue', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  vi.mocked(readReplica).mockResolvedValueOnce(undefined).mockResolvedValueOnce({words: []} as unknown as Replica)
  await expect(loadDueRecallWords('en', 'ru', new AbortController().signal)).rejects.toThrow(/library/i)
  await expect(loadDueRecallWords('en', 'ru', new AbortController().signal)).resolves.toEqual([])
  expect(networkRequest).not.toHaveBeenCalled()
})

it('does not present a recently answered word again when uploading fails without a saved library', async () => {
  vi.mocked(readReplica).mockResolvedValue(undefined)
  store.attempts = [attempt(1, {occurredAt: new Date().toISOString()})]
  vi.mocked(networkRequest).mockImplementation(async <T>(path: string, init?: RequestInit) => {
    if (init?.method === 'POST') throw new TypeError('Cannot upload')
    return (path.endsWith('/due') ? [recallWord(1), recallWord(2)] : {attempts: []}) as T
  })
  const due = await loadDueRecallWords('en', 'ru', new AbortController().signal)
  expect(due.map(word => word.id)).toEqual([2])
  expect(await pendingRecallCount()).toBe(1)
})

it('uses only readable translations from the requested language in offline practice', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  vi.mocked(readReplica).mockResolvedValue({words: [
    recallWord(1, {translation_groups: {en: ['  ']}}),
    recallWord(2, {translation_groups: {en: ['word', '  ']}}),
    recallWord(3, {translation_language: 'en', translation_entries: ['another']}),
    recallWord(4),
  ]} as Replica)
  const cards = await loadDueRecallWords('en', 'en', new AbortController().signal)
  expect(cards.map(word => word.translation_entries)).toEqual([['word'], ['another']])
})
