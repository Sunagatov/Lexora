import { useSyncExternalStore } from 'react'
import { networkRequest } from '@/shared/api/http'
import { redirectIfUnauthorized } from '@/features/auth/lib/redirectIfUnauthorized'
import {
  languagePreferences,
  setLanguagePreferences,
  type LearningLanguage,
} from '@/features/languages/api'
import {
  pronunciationPreferences,
  setPronunciationPreferences,
  type PronunciationPreferences,
} from '@/features/languages/pronunciationPreferences'
import type { CefrLevel, SortOption } from '@/features/words/model/wordDomain'

export type WordMixPreferences = {
  size: number
  levels: (1 | 3 | 4 | 5)[]
  cefr_levels: CefrLevel[]
  cooldown_days: number
  balance_topics: boolean
}

export type Preferences = {
  language: LearningLanguage
  translation_language: 'ru' | 'en'
  page_size: 50 | 100 | 200
  sort: SortOption
  theme: 'dark' | 'light' | 'system'
  swipes: boolean
  pronunciation: boolean
  translations: boolean
  summary: boolean
  badges: boolean
  colours: boolean
  animations: boolean
  pronunciation_modes: PronunciationPreferences
  word_mix: WordMixPreferences
}
export const DEFAULT_PREFERENCES: Preferences = {
  language: 'en',
  translation_language: 'ru',
  page_size: 50,
  sort: 'level-asc',
  theme: 'dark',
  swipes: true,
  pronunciation: true,
  translations: true,
  summary: true,
  badges: true,
  colours: true,
  animations: true,
  pronunciation_modes: {},
  word_mix: {size: 200, levels: [1], cefr_levels: [], cooldown_days: 1, balance_topics: true},
}
const key = 'lexora-owner-preferences-v1'
const editPrefix = `${key}:edit:`
const reconnectMessage = 'Settings are saved on this device. Reconnect to sync.'
type PreferencesPatch = Omit<Partial<Preferences>, 'word_mix'> & {word_mix?: Partial<WordMixPreferences>}
type Snapshot = { values: Preferences; status: 'saved' | 'saving' | 'error'; error: string }
type PreferenceCache = {values?: Preferences; pending?: PreferencesPatch; revision?: string}
type PreferenceEdit = {id: string; order: number; patch: PreferencesPatch}
const memoryEdits = new Map<string, PreferenceEdit>()
const acknowledgedEdits = new Set<string>()
let editOrder = 0

function readCache(): PreferenceCache {
  try {
    return JSON.parse(localStorage.getItem(key) ?? '{}') ?? {}
  } catch {
    return {}
  }
}

function readEdits() {
  const edits = [...memoryEdits.values()]
  try {
    const legacy = readCache().pending
    if (legacy && Object.keys(legacy).length) edits.push({id: key, order: 0, patch: legacy})
    for (const id of Object.keys(localStorage)) {
      if (!id.startsWith(editPrefix)) continue
      const payload = localStorage.getItem(id)
      if (payload === null) continue
      try {
        const entry = JSON.parse(payload) as Omit<PreferenceEdit, 'id'> | null
        if (entry?.patch && Number.isFinite(entry.order)) edits.push({id, ...entry})
      } catch { /* An unreadable record does not block other settings. */ }
    }
  } catch { /* Continue with this tab's in-memory edits. */ }
  return edits.filter(edit => !acknowledgedEdits.has(edit.id)).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
}

function pendingPatch(edits: PreferenceEdit[]) {
  return edits.reduce((patch, edit) => mergePatches(patch, edit.patch), {} as PreferencesPatch)
}

function storageRevision() {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), part => part.toString(36)).join('-')
}

function appendEdit(patch: PreferencesPatch) {
  const edits = readEdits()
  editOrder = Math.max(Date.now(), editOrder + 1, (edits[edits.length - 1]?.order ?? 0) + 1)
  const id = `${editPrefix}${storageRevision()}`
  try {
    // A dedicated key makes appending independent of every other tab's pending edits.
    localStorage.setItem(id, JSON.stringify({order: editOrder, patch}))
  } catch {
    memoryEdits.set(id, {id, order: editOrder, patch})
  }
}

function applyPatch(values: Preferences, patch: PreferencesPatch): Preferences {
  return {...values, ...patch, word_mix: {...values.word_mix, ...patch.word_mix},
    pronunciation_modes: {...values.pronunciation_modes, ...patch.pronunciation_modes}}
}

function rememberConfirmed(values: Preferences, edits: PreferenceEdit[] = []) {
  confirmed = values
  const clearedLegacy = edits.some(edit => edit.id === key)
  try {
    localStorage.setItem(key, JSON.stringify({values, revision: storageRevision(),
      pending: clearedLegacy ? undefined : readCache().pending}))
    for (const edit of edits) { if (edit.id !== key) localStorage.removeItem(edit.id) }
  } catch {
    // Keep recovery records if storage is unavailable and avoid re-uploading in this session.
    for (const edit of edits) acknowledgedEdits.add(edit.id)
  }
  for (const edit of edits) memoryEdits.delete(edit.id)
}

const cached = readCache()
const localLanguages = languagePreferences()
let confirmed: Preferences = {
  ...DEFAULT_PREFERENCES,
  language: localLanguages.language,
  translation_language: localLanguages.translationLanguage,
  pronunciation_modes: pronunciationPreferences(),
  ...cached.values,
  word_mix: cached.values?.word_mix ?? DEFAULT_PREFERENCES.word_mix,
}
const startupEdits = readEdits()
let snapshot: Snapshot = {
  values: applyPatch(confirmed, pendingPatch(startupEdits)),
  status: startupEdits.length ? (navigator.onLine ? 'saving' : 'error') : 'saved',
  error: startupEdits.length && !navigator.onLine ? reconnectMessage : '',
}
let saving = false
let editVersion = 0
let readVersion = 0
const listeners = new Set<() => void>()
export const preferencesSnapshot = () => snapshot
export function subscribePreferences(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export function usePreferences() {
  return useSyncExternalStore(subscribePreferences, preferencesSnapshot).values
}

let languageChangeBlocked = () => false
export function guardLanguageChanges(blocked: () => boolean) {
  languageChangeBlocked = blocked
  return () => { languageChangeBlocked = () => false }
}

function publishSynced(values: Preferences, status: 'saved' | 'saving') {
  // A GET or PATCH may have started before the editor opened. Keep the receipt
  // but leave this view in its current languages until the next safe refresh.
  if (languageChangeBlocked()) {
    const current = languagePreferences()
    values = {...values, language: current.language, translation_language: current.translationLanguage}
  }
  publish(values, status)
}

function publish(values: Preferences, status: Snapshot['status'], error = '') {
  snapshot = { values, status, error }
  const current = languagePreferences()
  if (
    current.language !== values.language ||
    current.translationLanguage !== values.translation_language
  ) {
    setLanguagePreferences({
      language: values.language,
      translationLanguage: values.translation_language,
    })
  }
  setPronunciationPreferences(values.pronunciation_modes)
  listeners.forEach((listener) => listener())
}

function mergePatches(earlier: PreferencesPatch, later: PreferencesPatch): PreferencesPatch {
  return {
    ...earlier,
    ...later,
    ...(earlier.word_mix || later.word_mix
      ? {word_mix: {...earlier.word_mix, ...later.word_mix}} : {}),
    ...(earlier.pronunciation_modes || later.pronunciation_modes
      ? {pronunciation_modes: {...earlier.pronunciation_modes, ...later.pronunciation_modes}} : {}),
  }
}

export async function loadPreferences() {
  if (saving || !navigator.onLine) return
  if (readEdits().length) {
    await flushPreferences()
    return
  }
  const version = editVersion
  const read = ++readVersion
  const revision = readCache().revision
  const stillCurrent = () => read === readVersion && version === editVersion && !saving && !readEdits().length
    && revision === readCache().revision
  try {
    const values = await networkRequest<Preferences>('/api/preferences', {
      signal: AbortSignal.timeout(10_000),
    })
    // Ignore older refreshes and any read overtaken by a local edit.
    if (stillCurrent()) {
      rememberConfirmed(values)
      publishSynced(values, 'saved')
    }
  } catch (error) {
    if (stillCurrent()) {
      publish(snapshot.values, 'error', 'Could not load settings. Your device settings are still available. Try again.')
      redirectIfUnauthorized(error)
    }
  }
}

export function updatePreferences(patch: PreferencesPatch) {
  if (!Object.keys(patch).length) return
  editVersion += 1
  appendEdit(patch)
  const pending = pendingPatch(readEdits())
  publish(applyPatch(readCache().values ?? confirmed, pending), navigator.onLine ? 'saving' : 'error',
    navigator.onLine ? '' : reconnectMessage)
  if (navigator.onLine) void flushPreferences()
}

export async function flushPreferences() {
  if (saving || !navigator.onLine || !readEdits().length) return
  saving = true
  const flush = async () => {
    let edits = readEdits()
    if (!edits.length) publishSynced(readCache().values ?? confirmed, 'saved')
    while (edits.length) {
      try {
        const values = await networkRequest<Preferences>('/api/preferences', {
          method: 'PATCH',
          body: JSON.stringify(pendingPatch(edits)),
          signal: AbortSignal.timeout(10_000),
        })
        rememberConfirmed(values, edits)
        edits = readEdits()
        publishSynced(applyPatch(values, pendingPatch(edits)), edits.length ? 'saving' : 'saved')
      } catch (error) {
        publish(
          snapshot.values,
          'error',
          error instanceof Error ? error.message : 'Could not sync settings.',
        )
        redirectIfUnauthorized(error)
        break
      }
    }
  }
  try {
    // Re-read after acquiring the shared lock so another tab's receipt is respected.
    if (typeof navigator.locks?.request === 'function') await navigator.locks.request(key, flush)
    else await flush()
  } finally {
    saving = false
  }
}
