import {PRACTICE_SIZE, review} from './scheduling'
import {appendRecallOutcome, deleteOfflineValue, mutateOfflineValue, mutateRecallHistoryForCatalog, readOfflineValue, readRecallUploadState, readReplica, RECALL_HISTORY_KEY} from '@/features/offline/storage'
import {networkRequest} from '@/shared/api/http'
import {ApiError} from '@/shared/api/apiError'
import {CSRF_TOKEN_STORAGE_KEY} from '@/shared/auth/storage'
import type {Word} from '@/features/words/types/wordTypes'

const DAY_MS = 24 * 60 * 60 * 1000
const ENDPOINT = '/api/stats/learning/recall'
const PRACTICE_ENDPOINT = '/api/stats/learning/offline-practice'
const RECALL_ID_CONFLICT = 'A recall attempt conflicts with one on the server.'
export const RECALL_ORIGIN_UNVERIFIED = 'The original word could not be verified. This recall answer is still saved on this device.'
const RECALL_CATALOG_MISMATCH = 'This recall attempt belongs to a different Lexora library.'
type RecallSyncState = {pending: number; failed: number; busy: boolean; error?: string}
const syncListeners = new Set<() => void>()
const historyRequests = new Map<string, number>()
let historyRequestSequence = 0
let allHistoryRequest = 0
let status: RecallSyncState = {pending: 0, failed: 0, busy: false}
let temporaryError: string | undefined
let flushing: {epoch: number; promise: Promise<void>} | undefined
let historyEpoch = 0
let statusRead = 0
export type RecallCatalogCheckpoint = {epoch: string; revision: string; checkpoint: string}
export type RecallCard = Word & {recallCatalogEpoch?: string; recallCheckpoint?: RecallCatalogCheckpoint}

export type RecallAttempt = {
  wordId: number
  recalled: boolean
  occurredAt: string
  language: string
  translationLanguage: string
  catalogEpoch?: string
  catalogCheckpoint?: RecallCatalogCheckpoint
  wordCreatedAt?: string
  id?: string
  uploaded?: boolean
  syncError?: string
}
type WireAttempt = {id: string; word_id: number; recalled: boolean; occurred_at: string; language: string; translation_language: string}
type HistoryResponse = {attempts: WireAttempt[]; epoch?: string | null}
type OfflinePracticeResponse = HistoryResponse & {mix_reviewed_at: Record<number, string>}
type RecallScope = (language: string, translation: string) => boolean
type PendingAttempt = RecallAttempt & {id: string}
type RecallAcknowledgments = {accepted_ids: string[]; discarded_ids: string[]; unverified_ids?: string[]}

export function recallSyncStatus() { return status }

export function subscribeRecallSync(listener: () => void) {
  syncListeners.add(listener)
  return () => { syncListeners.delete(listener) }
}

function publishStatus(patch: Partial<RecallSyncState>) {
  const next = {...status, ...patch}
  if (next.pending === status.pending && next.failed === status.failed &&
    next.busy === status.busy && next.error === status.error) return
  status = next
  for (const listener of syncListeners) listener()
}

export async function refreshRecallSyncStatus() {
  if (!('indexedDB' in window)) return
  const revision = ++statusRead
  const epoch = historyEpoch
  try {
    const pending = (await readRecallHistory()).filter(row => !row.uploaded)
    if (epoch !== historyEpoch || revision !== statusRead) return
    if (!pending.length) temporaryError = undefined
    const failed = pending.filter(row => row.syncError)
    publishStatus({pending: pending.length - failed.length, failed: failed.length,
      error: temporaryError ?? failed[0]?.syncError})
  } catch {
    if (epoch === historyEpoch && revision === statusRead) publishStatus({error: 'Could not read saved recall attempts.'})
  }
}

function updateAttempts(epoch: number, update: (rows: RecallAttempt[]) => RecallAttempt[]) {
  return mutateOfflineValue<RecallAttempt>(RECALL_HISTORY_KEY, rows => epoch === historyEpoch ? update(rows) : rows)
}

function assignMissingIds(epoch: number) {
  return updateAttempts(epoch, rows => rows.some(row => !row.id && !row.uploaded)
    ? rows.map(row => row.id || row.uploaded ? row : {...row, id: crypto.randomUUID()})
    : rows)
}

function sameOutcome(left: RecallAttempt, right: RecallAttempt) {
  return left.wordId === right.wordId && left.language === right.language &&
    left.translationLanguage === right.translationLanguage && left.recalled === right.recalled &&
    Date.parse(left.occurredAt) === Date.parse(right.occurredAt) &&
    subMillisecondDigits(left.occurredAt) === subMillisecondDigits(right.occurredAt)
}

function matchesCatalog(attempt: RecallAttempt, catalogEpoch?: string) {
  // Legacy pending writes remain recoverable. Old unbound server cache must
  // never contribute to a different identified library's practice schedule.
  return !catalogEpoch || attempt.catalogEpoch === catalogEpoch || (!attempt.uploaded && !attempt.catalogEpoch)
}

function subMillisecondDigits(value: string) {
  // Date.parse keeps only milliseconds. The server retains microseconds.
  const fraction = /:\d{2}\.(\d+)/.exec(value)?.[1] ?? ''
  return fraction.padEnd(6, '0').slice(3, 6)
}

export async function readRecallHistory() {
  return await readOfflineValue<RecallAttempt[]>(RECALL_HISTORY_KEY) ?? []
}

export async function saveRecallAttempt(event: RecallAttempt) {
  await appendRecallOutcome({...event, id: event.id ?? crypto.randomUUID()}, (attempt: RecallAttempt) =>
    attempt.wordId === event.wordId && attempt.occurredAt === event.occurredAt
    && attempt.language === event.language && attempt.translationLanguage === event.translationLanguage)
  await refreshRecallSyncStatus()
  void syncRecallAttempts()
}

export async function clearRecallHistory() {
  const epoch = ++historyEpoch
  await deleteOfflineValue(RECALL_HISTORY_KEY)
  if (historyEpoch !== epoch) return
  temporaryError = undefined
  publishStatus({pending: 0, failed: 0, busy: false, error: undefined})
}

export async function pendingRecallCount() {
  return (await readRecallHistory()).filter(attempt => !attempt.uploaded).length
}

export async function failedRecallAttempts(): Promise<RecallAttempt[]> {
  return (await readRecallHistory()).filter(attempt => !attempt.uploaded && attempt.syncError)
}

export async function discardFailedRecallAttempt(id: string): Promise<void> {
  await updateAttempts(historyEpoch, rows => rows.filter(row => row.id !== id || row.uploaded || !row.syncError))
  await refreshRecallSyncStatus()
}

export async function exportPendingRecallAttempts(): Promise<RecallAttempt[]> {
  const epoch = historyEpoch
  await assignMissingIds(epoch)
  const rows = await readRecallHistory()
  return epoch === historyEpoch ? rows.filter(row => !row.uploaded) : []
}

function checkpointGroup(attempt: RecallAttempt) {
  const point = attempt.catalogCheckpoint
  return JSON.stringify([attempt.catalogEpoch, point?.revision, point?.checkpoint])
}

async function uploadAttempts(pending: PendingAttempt[], epoch: number, rejectedCatalogs: Set<string>): Promise<void> {
  const {catalogEpoch, catalogCheckpoint} = pending[0]
  const group = checkpointGroup(pending[0])
  if (epoch !== historyEpoch || rejectedCatalogs.has(group)) return
  let acknowledgments: RecallAcknowledgments
  try {
    const attempts = pending.map(attempt => ({
      id: attempt.id, word_id: attempt.wordId, recalled: attempt.recalled, occurred_at: attempt.occurredAt,
      language: attempt.language, translation_language: attempt.translationLanguage,
      ...(attempt.wordCreatedAt && {word_created_at: attempt.wordCreatedAt}),
    }))
    acknowledgments = await networkRequest<RecallAcknowledgments>(ENDPOINT, {
      method: 'POST', headers: {
        ...(catalogEpoch && {'X-Lexora-Catalog-Epoch': catalogEpoch}),
        ...(catalogCheckpoint && {
          'X-Lexora-Catalog-Revision': catalogCheckpoint.revision,
          'X-Lexora-Catalog-Checkpoint': catalogCheckpoint.checkpoint,
        }),
      },
      body: JSON.stringify({attempts}), signal: AbortSignal.timeout(12_000),
    })
  } catch (error) {
    if (!(error instanceof ApiError) || (error.status !== 409 && error.status !== 422)) throw error
    if (epoch !== historyEpoch) return
    const detail = error.detail
    const code = typeof detail === 'object' && detail !== null && 'code' in detail ? detail.code : undefined
    if (error.status === 409 && code === 'offline_catalog_mismatch') {
      rejectedCatalogs.add(group)
      await updateAttempts(epoch, rows => rows.map(row => !row.uploaded && row.wordId > 0 && checkpointGroup(row) === group
        ? {...row, syncError: RECALL_CATALOG_MISMATCH} : row))
      return
    }
    if (pending.length > 1) {
      const middle = Math.floor(pending.length / 2)
      await uploadAttempts(pending.slice(0, middle), epoch, rejectedCatalogs)
      await uploadAttempts(pending.slice(middle), epoch, rejectedCatalogs)
      return
    }
    let syncError = 'A recall attempt was rejected by the server.'
    if (error.status === 409) syncError = RECALL_ID_CONFLICT
    else if (code === 'recall_timestamp_ahead') syncError = 'The recall attempt was more than five minutes ahead of the server.'
    await updateAttempts(epoch, rows => rows.map(row => row.id === pending[0].id && !row.uploaded &&
      checkpointGroup(row) === group ? {...row, syncError} : row))
    return
  }
  if (epoch !== historyEpoch) return
  const accepted = new Set(acknowledgments.accepted_ids)
  const discarded = new Set(acknowledgments.discarded_ids)
  const unverified = new Set(acknowledgments.unverified_ids ?? [])
  const acknowledged = new Map(pending.flatMap(({id}) => {
    const outcomes = Number(accepted.has(id)) + Number(discarded.has(id)) + Number(unverified.has(id))
    if (outcomes !== 1) return []
    return [[id, accepted.has(id) ? 'accepted' : discarded.has(id) ? 'discarded' : 'unverified'] as const]
  }))
  await updateAttempts(epoch, rows => {
    const locallyAccepted = new Set(rows.filter(row => row.id && !row.uploaded && checkpointGroup(row) === group &&
      acknowledged.get(row.id) === 'accepted').map(row => row.id))
    return rows.flatMap(row => {
      if (!row.id) return [row]
      const outcome = acknowledged.get(row.id)
      if (!outcome || (!row.uploaded && checkpointGroup(row) !== group)) return [row]
      if (row.uploaded) return locallyAccepted.has(row.id) ? [] : [row]
      if (outcome === 'discarded') return []
      if (outcome === 'unverified') return [{...row, syncError: RECALL_ORIGIN_UNVERIFIED}]
      const uploaded = {...row, uploaded: true}
      delete uploaded.syncError
      return [uploaded]
    })
  })
  if (acknowledged.size !== pending.length) throw new Error('The server did not acknowledge every recall attempt.')
}

export function syncRecallAttempts(forceRetry = false): Promise<void> {
  if (!('indexedDB' in window) || !navigator.onLine || !localStorage.getItem(CSRF_TOKEN_STORAGE_KEY)) {
    return refreshRecallSyncStatus()
  }
  const epoch = historyEpoch
  if (flushing?.epoch === epoch) {
    return forceRetry ? flushing.promise.then(() => {
      if (epoch === historyEpoch) return syncRecallAttempts(true)
    }) : flushing.promise
  }
  temporaryError = undefined
  const promise = (async () => {
    // Commit identifiers for legacy attempts before uploading any of them.
    await assignMissingIds(epoch)
    const retried = new Set<string>()
    const rejectedCatalogs = new Set<string>()
    while (navigator.onLine && epoch === historyEpoch) {
      const {attempts, paused, hasReplica} = await readRecallUploadState()
      if (paused && (hasReplica || !forceRetry)) return
      const ready = attempts.filter((attempt): attempt is PendingAttempt => !!attempt.id && attempt.wordId > 0 && !attempt.uploaded &&
        !rejectedCatalogs.has(checkpointGroup(attempt)) && (!attempt.syncError || (forceRetry && !retried.has(attempt.id))))
      if (!ready.length) return
      const pending = ready.filter(attempt => checkpointGroup(attempt) === checkpointGroup(ready[0])).slice(0, 100)
      for (const {id} of pending) retried.add(id)
      await uploadAttempts(pending, epoch, rejectedCatalogs)
      if (epoch === historyEpoch) await refreshRecallSyncStatus()
    }
  })().catch(error => {
    if (epoch !== historyEpoch) return
    temporaryError = error instanceof ApiError && (error.status === 401 || error.status === 403)
      ? 'Sign in again to sync saved recall attempts.'
      : 'Could not sync recall attempts. They are saved on this device.'
  }).finally(async () => {
    if (epoch !== historyEpoch) return
    await refreshRecallSyncStatus()
    if (epoch !== historyEpoch) return
    flushing = undefined
    publishStatus({busy: false})
  })
  flushing = {epoch, promise}
  publishStatus({busy: true})
  return promise
}

export const recallHistoryQueryKey = ['recall-history'] as const

function reconcileHistory(rows: RecallAttempt[], baseline: Map<string, RecallAttempt>, remote: WireAttempt[],
  inScope: RecallScope, catalogEpoch?: string) {
  const incoming = new Map<string, RecallAttempt>(remote.map(attempt => [attempt.id, {
    id: attempt.id, wordId: attempt.word_id, recalled: attempt.recalled, occurredAt: attempt.occurred_at,
    language: attempt.language, translationLanguage: attempt.translation_language, uploaded: true,
    ...(catalogEpoch ? {catalogEpoch} : {}),
  }]))
  const reconciled = new Set<string>()
  for (const row of rows) {
    if (!row.id || !row.uploaded || !inScope(row.language, row.translationLanguage)) continue
    const before = baseline.get(row.id)
    if (before && before.catalogEpoch === row.catalogEpoch && sameOutcome(before, row)) {
      reconciled.add(row.id)
    } else if (matchesCatalog(row, catalogEpoch)) {
      incoming.delete(row.id) // An acknowledgment newer than this request.
    }
  }
  return [...rows.flatMap(row => {
    if (!row.id || !inScope(row.language, row.translationLanguage)) return [row]
    if (row.uploaded) return reconciled.has(row.id) ? [] : [row]
    const server = incoming.get(row.id)
    if (!server || !matchesCatalog(row, catalogEpoch) || row.syncError === RECALL_CATALOG_MISMATCH) return [row]
    if (sameOutcome(row, server)) {
      return []
    }
    return [{...row, syncError: row.syncError ?? RECALL_ID_CONFLICT}]
  }), ...incoming.values()]
}

function scopeName(language: string, translation: string) { return `${language}:${translation}` }

function withDeadline(milliseconds: number, signal?: AbortSignal) {
  const deadline = AbortSignal.timeout(milliseconds)
  return signal ? AbortSignal.any([signal, deadline]) : deadline
}

async function fetchAndMergeHistory<T extends HistoryResponse>(load: () => Promise<T>, language?: string, translation?: string,
  expectedEpoch?: string): Promise<T | undefined> {
  const epoch = historyEpoch
  const scope = language && translation ? scopeName(language, translation) : undefined
  const id = ++historyRequestSequence
  if (scope) historyRequests.set(scope, id)
  else allHistoryRequest = id
  const requestedScope: RecallScope = (l, t) => scope === undefined || scopeName(l, t) === scope
  const currentScope: RecallScope = (l, t) => requestedScope(l, t) && allHistoryRequest <= id
    && (historyRequests.get(scopeName(l, t)) ?? 0) <= id
  const obsolete = () => epoch !== historyEpoch || allHistoryRequest > id || (scope && historyRequests.get(scope) !== id)

  const local = await readRecallUploadState()
  if (obsolete() || local.paused || (expectedEpoch && expectedEpoch !== local.catalogEpoch)) return
  const response = await load()
  const serverEpoch = response.epoch ?? undefined
  if (obsolete() || (local.hasReplica && local.catalogEpoch !== serverEpoch) ||
    (expectedEpoch && expectedEpoch !== serverEpoch) ||
    !response.attempts.every(attempt => requestedScope(attempt.language, attempt.translation_language))) return
  const baseline = new Map(local.attempts.flatMap(row => row.id && row.uploaded && requestedScope(row.language, row.translationLanguage)
    ? [[row.id, row] as const] : []))
  const merged = await mutateRecallHistoryForCatalog(local.catalogEpoch, rows => {
    if (obsolete()) return rows
    return reconcileHistory(rows, baseline, response.attempts.filter(row => currentScope(row.language, row.translation_language)),
      currentScope, serverEpoch)
  })
  if (!merged || obsolete()) return
  await refreshRecallSyncStatus()
  return response
}

export async function refreshOfflinePractice(signal?: AbortSignal, expectedEpoch?: string) {
  const response = await fetchAndMergeHistory(() => networkRequest<OfflinePracticeResponse>(PRACTICE_ENDPOINT, {
    signal: withDeadline(20_000, signal),
  }), undefined, undefined, expectedEpoch)
  return response && {mixReviewedAt: response.mix_reviewed_at, epoch: response.epoch ?? undefined}
}

export async function loadRecallHistory(language: string, translationLanguage: string, signal?: AbortSignal) {
  const epoch = historyEpoch
  let serverEpoch: string | undefined
  if (navigator.onLine) {
    try {
      const response = await fetchAndMergeHistory(() => networkRequest<HistoryResponse>(ENDPOINT, {
        headers: {'X-Lexora-Language': language, 'X-Lexora-Translation-Language': translationLanguage},
        signal: withDeadline(12_000, signal),
      }), language, translationLanguage)
      serverEpoch = response?.epoch ?? undefined
    } catch (error) {
      if (signal?.aborted) throw error
    }
  }
  const {attempts, catalogEpoch} = await readRecallUploadState()
  return epoch === historyEpoch ? attempts.filter(row => matchesCatalog(row, catalogEpoch ?? serverEpoch)) : []
}

function schedule(history: RecallAttempt[], language: string, translationLanguage: string, through = Date.now()) {
  const attempts = history.filter(item => item.language === language && item.translationLanguage === translationLanguage
    && !item.syncError && Date.parse(item.occurredAt) <= through)
    .sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt) || subMillisecondDigits(a.occurredAt).localeCompare(subMillisecondDigits(b.occurredAt)) || (a.id ?? '').localeCompare(b.id ?? ''))
  const words = new Map<number, ReturnType<typeof review>>()
  let recalled = 0, delayed = 0, delayedRecalled = 0, scheduled = 0, scheduledRecalled = 0
  for (const attempt of attempts) {
    const now = Date.parse(attempt.occurredAt)
    const previous = words.get(attempt.wordId)
    if (previous && now - previous.lastAt >= DAY_MS) {
      delayed++
      delayedRecalled += Number(attempt.recalled)
    }
    if (previous && now >= previous.dueAt) {
      scheduled++
      scheduledRecalled += Number(attempt.recalled)
    }
    recalled += Number(attempt.recalled)
    words.set(attempt.wordId, review(previous, now, attempt.recalled))
  }
  return {words, attempts: attempts.length, recalled, delayed, delayedRecalled, scheduled, scheduledRecalled}
}

export function summarizeRecallHistory(history: RecallAttempt[], language: string, translationLanguage: string) {
  const {attempts, recalled, delayed, delayedRecalled, scheduled, scheduledRecalled} = schedule(history, language, translationLanguage)
  return {attempts, recalled, delayed, delayedRecalled, scheduled, scheduledRecalled}
}

function practiceTranslations(word: Word, target: 'en' | 'ru') {
  const original = word.translation_language ?? 'ru'
  const entries = word.translation_groups?.[target] ?? (target === original ? word.translation_entries : [])
  return entries.filter(entry => entry.trim())
}

async function loadOnlineDeck(language: string, target: 'en' | 'ru', signal: AbortSignal): Promise<RecallCard[]> {
  await syncRecallAttempts()
  signal.throwIfAborted()
  const [words, history] = await Promise.all([
    networkRequest<Word[]>(`${ENDPOINT}/due`, {
      headers: {'X-Lexora-Language': language, 'X-Lexora-Translation-Language': target},
      signal: withDeadline(12_000, signal),
    }),
    loadRecallHistory(language, target, signal),
  ])
  signal.throwIfAborted()
  // Recompute only cards whose local answers have not reached the server yet.
  const pending = new Set(history.filter(row => !row.uploaded && !row.syncError &&
    row.language === language && row.translationLanguage === target).map(row => row.wordId))
  const now = Date.now()
  const affected = pending.size ? history.filter(row => pending.has(row.wordId)) : []
  const {words: dates} = schedule(affected, language, target, now)
  return words.filter(word => (dates.get(word.id)?.dueAt ?? 0) <= now)
    .map(word => ({...word, translation_language: target, translation_entries: practiceTranslations(word, target)}))
    .filter(word => word.translation_entries.length > 0)
}

export async function loadDueRecallWords(language: string, translationLanguage: 'en' | 'ru', signal: AbortSignal): Promise<RecallCard[]> {
  // With a saved library, use the same view of pending vocabulary and answers
  // whether or not the server can accept the waiting writes right now.
  const online = navigator.onLine
  const saved = await readReplica().catch(() => undefined)
  signal.throwIfAborted()
  if (online && !saved) return loadOnlineDeck(language, translationLanguage, signal)
  if (online) {
    void syncRecallAttempts()
    await loadRecallHistory(language, translationLanguage, signal)
  }
  const [replica, history] = await Promise.all([online ? readReplica() : Promise.resolve(saved), readRecallHistory()])
  signal.throwIfAborted()
  if (!replica) throw new Error('No saved library is available for offline practice.')
  const now = Date.now()
  const catalogEpoch = replica.catalogEpoch ?? replica.cursor?.epoch
  const currentHistory = history.filter(attempt => matchesCatalog(attempt, catalogEpoch))
  const {words: dates} = schedule(currentHistory, language, translationLanguage, now)
  const candidates = replica.words.filter(word => (word.language ?? 'en') === language &&
    !word.deleted_at && word.is_active && word.knowledge_level !== 5).map(word => ({
    word, dueAt: dates.get(word.id)?.dueAt, missed: dates.get(word.id)?.missed ?? false,
    translation: practiceTranslations(word, translationLanguage),
  })).filter(({word, dueAt, translation}) => translation.length > 0 &&
    (dueAt !== undefined ? dueAt <= now : word.knowledge_level === null || word.knowledge_level === 1))
  candidates.sort((a, b) => Number(b.missed) - Number(a.missed) || (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity) ||
    (a.dueAt === undefined ? a.word.term.localeCompare(b.word.term) : 0) || a.word.id - b.word.id)
  const cursor = replica.cursor
  const point = cursor?.version === 2 ? cursor.read_through ?? cursor : undefined
  const recallCheckpoint = point && cursor && cursor.epoch === catalogEpoch
    ? {epoch: cursor.epoch, revision: point.revision, checkpoint: point.checkpoint} : undefined
  return candidates.slice(0, PRACTICE_SIZE).map(({word, translation}) =>
    ({...word, translation_language: translationLanguage, translation_entries: translation,
      ...(catalogEpoch && {recallCatalogEpoch: catalogEpoch}), ...(recallCheckpoint && {recallCheckpoint})}))
}
