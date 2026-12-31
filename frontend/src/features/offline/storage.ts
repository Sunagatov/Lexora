import {ORPHAN_RECALL_ERROR} from './types'
import type {OfflineWord, RemappedWords, Replica} from './types'
import type {RecallAttempt} from '@/features/stats/model/recallHistory'

const DATABASE = 'lexora-offline-v1'
const MIX_PROGRESS = 'mix-progress'
export const RECALL_HISTORY_KEY = 'recall-history-v1'
const RECALL_RESTORE_PAUSED = 'recall-restore-paused'
const CATALOG_EPOCH = 'catalog-epoch'
const WORD_UPDATES = 'word-updates'
const WORD_ALIASES = 'word-aliases'
const WORD_ALIAS_CREATED_AT = 'word-alias-created-at'
type MixProgress = {completed: number; total: number}
type MixProgressByLanguage = Record<string, MixProgress>
let database: Promise<IDBDatabase> | undefined

function open() {
  if (database) return database
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1)
    request.onupgradeneeded = () => request.result.createObjectStore('data')
    request.onsuccess = () => {
      const db = request.result
      const forget = () => { if (database === opening) database = undefined }
      db.onclose = forget
      db.onversionchange = () => { forget(); db.close() }
      resolve(db)
    }
    request.onerror = () => reject(request.error)
  })
  database = opening
  void opening.catch(() => { if (database === opening) database = undefined })
  return opening
}

export async function readReplica(): Promise<Replica | undefined> {
  const db = await open()
  return new Promise((resolve, reject) => {
    const tx = db.transaction('data', 'readonly')
    const store = tx.objectStore('data')
    const replica = store.get('replica')
    const mix = store.get('mix-state')
    const sync = store.get('sync-state')
    const updates = store.get(WORD_UPDATES)
    tx.oncomplete = () => {
      const saved: Replica | undefined = replica.result
      if (!saved) { resolve(undefined); return }
      const words = updates.result ? saved.words.map(word => updates.result[word.id] ?? word) : saved.words
      resolve({...saved, ...sync.result, ...mix.result, words})
    }
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error ?? new Error('Could not read offline data'))
  })
}

async function updateData(write: (store: IDBObjectStore) => void): Promise<void> {
  const db = await open()
  return new Promise((resolve, reject) => {
    const tx = db.transaction('data', 'readwrite')
    try {
      write(tx.objectStore('data'))
    } catch (error) {
      // A synchronous failure can leave earlier writes queued for auto-commit.
      tx.abort()
      reject(error)
      return
    }
    // Success only after the transaction is durable, not on request.onsuccess.
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error ?? new Error('Could not save offline data'))
  })
}

function mixProgress(replica: Replica): MixProgressByLanguage {
  const mixes = {...(replica.mix ? {en: replica.mix} : {}), ...replica.mixes}
  if (!Object.keys(mixes).length) return {}
  const active = new Map<number, string>()
  for (const word of replica.words) {
    if (word.is_active && !word.deleted_at) active.set(word.id, word.language ?? 'en')
  }
  return Object.fromEntries(Object.entries(mixes).map(([language, mix]) => {
    const items = mix.items.filter(item => active.get(item.word_id) === language)
    return [language, {completed: items.filter(item => item.is_completed).length, total: items.length}]
  }))
}

export async function readMixProgress(language: string): Promise<MixProgress | null> {
  const stored = await readOfflineValue<MixProgressByLanguage>(MIX_PROGRESS)
  return stored?.[language] ?? null
}

export function initializeMixProgress(replica: Replica) {
  return updateData(store => {
    const entry = store.get(MIX_PROGRESS)
    entry.onsuccess = () => {
      if (entry.result === undefined) store.put(mixProgress(replica), MIX_PROGRESS)
    }
    if (replica.wordAliases) store.put(replica.wordAliases, WORD_ALIASES)
    if (replica.wordAliasCreatedAt) store.put(replica.wordAliasCreatedAt, WORD_ALIAS_CREATED_AT)
    const epoch = replica.catalogEpoch ?? replica.cursor?.epoch
    if (epoch) {
      const existing = store.get(CATALOG_EPOCH)
      existing.onsuccess = () => { if (existing.result === undefined) store.put(epoch, CATALOG_EPOCH) }
    }
  })
}

export function mergeRestoredRecall(rows: RecallAttempt[], attempts: RecallAttempt[]) {
  const ids = new Set(rows.map(row => row.id).filter(Boolean))
  const merged = [...rows]
  for (const attempt of attempts) {
    if (attempt.uploaded || (attempt.id && ids.has(attempt.id))) continue
    const id = attempt.id ?? crypto.randomUUID()
    ids.add(id)
    merged.push({...attempt, id})
  }
  return merged.length > rows.length ? merged : rows
}

export function writeReplica(replica?: Replica, restoredRecall?: RecallAttempt[], remappedWords?: RemappedWords, discardedWordId?: number): Promise<void> {
  return updateData(store => {
    if (replica) {
      store.put(replica, 'replica')
      store.put(mixProgress(replica), MIX_PROGRESS)
    } else {
      store.delete('replica')
      store.delete(MIX_PROGRESS)
    }
    store.delete('mix-state')
    store.delete('sync-state')
    store.delete(WORD_UPDATES)
    if (replica?.wordAliases) store.put(replica.wordAliases, WORD_ALIASES)
    else store.delete(WORD_ALIASES)
    if (replica?.wordAliasCreatedAt) store.put(replica.wordAliasCreatedAt, WORD_ALIAS_CREATED_AT)
    else store.delete(WORD_ALIAS_CREATED_AT)
    const epoch = replica?.catalogEpoch ?? replica?.cursor?.epoch
    if (epoch) store.put(epoch, CATALOG_EPOCH)
    else store.delete(CATALOG_EPOCH)
    if (replica?.restorePaused) store.put(true, RECALL_RESTORE_PAUSED)
    else store.delete(RECALL_RESTORE_PAUSED)
    if (restoredRecall?.length || remappedWords?.size || discardedWordId || !replica) {
      const request = store.get(RECALL_HISTORY_KEY)
      request.onsuccess = () => {
        const existing: RecallAttempt[] = request.result ?? []
        const rows = existing.map(attempt => {
          if (attempt.wordId < 0 && (!replica || attempt.wordId === discardedWordId)) {
            return {...attempt, syncError: ORPHAN_RECALL_ERROR}
          }
          const origin = remappedWords?.get(attempt.wordId)
          if (!origin || (attempt.catalogEpoch && attempt.catalogEpoch !== epoch)) return attempt
          return {...attempt, wordId: origin.id, wordCreatedAt: origin.createdAt, catalogEpoch: attempt.catalogEpoch ?? epoch}
        })
        store.put(mergeRestoredRecall(rows, (restoredRecall ?? []).map(attempt =>
          ({...attempt, catalogEpoch: attempt.catalogEpoch ?? epoch}))), RECALL_HISTORY_KEY)
      }
    }
  })
}

function putSyncState(store: IDBObjectStore, replica: Replica) {
  const {changes, cursor, backupCursor, refreshDraft, catalogEpoch, forceWordIds, forceTopicIds, revisions, revision, savedAt, public_config, blockedChanges, refreshPending} = replica
  store.put({changes, cursor, backupCursor, refreshDraft, catalogEpoch, forceWordIds, forceTopicIds, revisions, revision,
    savedAt, public_config, blockedChanges, refreshPending}, 'sync-state')
  const epoch = catalogEpoch ?? cursor?.epoch
  if (epoch) store.put(epoch, CATALOG_EPOCH)
  else store.delete(CATALOG_EPOCH)
}

export function writeSyncState(replica: Replica): Promise<void> {
  return updateData(store => putSyncState(store, replica))
}

// A rating or favorite changes a single cached word and its upload journal.
export function writeWordState(replica: Replica, word: OfflineWord): Promise<void> {
  return updateData(store => {
    const entry = store.get(WORD_UPDATES)
    entry.onsuccess = () => store.put({...entry.result, [word.id]: word}, WORD_UPDATES)
    putSyncState(store, replica)
  })
}

// Review-only writes leave the library and its sync revision intact.
export function writeMixState(replica: Replica): Promise<void> {
  const {mixes, mixReviewedAt, nextId} = replica
  return updateData(store => {
    store.put({mixes, mixReviewedAt, nextId}, 'mix-state')
    store.put(mixProgress(replica), MIX_PROGRESS)
  })
}

export async function readOfflineValue<T>(key: string): Promise<T | undefined> {
  const db = await open()
  return new Promise((resolve, reject) => {
    const tx = db.transaction('data', 'readonly')
    const request = tx.objectStore('data').get(key)
    tx.oncomplete = () => resolve(request.result)
    tx.onabort = () => reject(tx.error ?? new Error('Could not read offline data'))
  })
}

export async function appendRecallOutcome(value: RecallAttempt, exists: (item: RecallAttempt) => boolean) {
  let paused = false
  await updateData(store => {
    const hold = store.get(RECALL_RESTORE_PAUSED)
    hold.onsuccess = () => {
      paused = hold.result === true
      if (paused) return
      const epoch = store.get(CATALOG_EPOCH)
      const aliases = store.get(WORD_ALIASES)
      const aliasCreatedAt = store.get(WORD_ALIAS_CREATED_AT)
      const request = store.get(RECALL_HISTORY_KEY)
      request.onsuccess = () => {
        const attempts: RecallAttempt[] = request.result ?? []
        const catalogEpoch = value.catalogEpoch ?? epoch.result
        const mappedId = value.wordId < 0 && catalogEpoch === epoch.result ? aliases.result?.[value.wordId] : undefined
        const wordId = mappedId ?? value.wordId
        const wordCreatedAt = mappedId ? aliasCreatedAt.result?.[value.wordId] : value.wordCreatedAt
        const alreadySaved = attempts.some(row => row.wordId === wordId && exists({...row, wordId: value.wordId}))
        if (!alreadySaved) store.put([...attempts, {...value, wordId, catalogEpoch, wordCreatedAt}], RECALL_HISTORY_KEY)
      }
    }
  })
  if (paused) throw new Error('Resume the restored library before recording recall.')
}

export function mutateOfflineValue<T>(key: string, update: (items: T[]) => T[]) {
  return updateData(store => {
    const entry = store.get(key)
    entry.onsuccess = () => {
      const items: T[] = entry.result ?? []
      const updated = update(items)
      if (updated !== items) store.put(updated, key)
    }
  })
}

export async function mutateRecallHistoryForCatalog(expectedCatalogEpoch: string | undefined,
  update: (rows: RecallAttempt[]) => RecallAttempt[]): Promise<boolean> {
  let accepted = false
  await updateData(store => {
    const epoch = store.get(CATALOG_EPOCH)
    const paused = store.get(RECALL_RESTORE_PAUSED)
    const request = store.get(RECALL_HISTORY_KEY)
    request.onsuccess = () => {
      if (epoch.result !== expectedCatalogEpoch || paused.result === true) return
      accepted = true
      const rows: RecallAttempt[] = request.result ?? []
      const changed = update(rows)
      if (changed !== rows) store.put(changed, RECALL_HISTORY_KEY)
    }
  })
  return accepted
}

export function deleteOfflineValue(key: string) {
  return updateData(store => {
    store.delete(key)
    if (key === RECALL_HISTORY_KEY) store.delete(RECALL_RESTORE_PAUSED)
  })
}

export async function readRecallUploadState() {
  const db = await open()
  return new Promise<{attempts: RecallAttempt[]; paused: boolean; hasReplica: boolean; catalogEpoch?: string}>((resolve, reject) => {
    const tx = db.transaction('data', 'readonly')
    const store = tx.objectStore('data')
    const attempts = store.get(RECALL_HISTORY_KEY)
    const paused = store.get(RECALL_RESTORE_PAUSED)
    const replica = store.getKey('replica')
    const epoch = store.get(CATALOG_EPOCH)
    tx.oncomplete = () => resolve({attempts: attempts.result ?? [], paused: paused.result === true,
      hasReplica: !!replica.result, catalogEpoch: epoch.result})
    tx.onabort = () => reject(tx.error ?? new Error('Could not read recall sync state.'))
  })
}

// One writer across tabs prevents an old tab overwriting newer queued edits.
export async function withOfflineLock<T>(work: () => Promise<T>, name = 'lexora-offline'): Promise<T> {
  if (!navigator.locks) return Promise.reject(new Error('Offline saving needs a current browser with Web Locks support.'))
  return await navigator.locks.request(name, work)
}
