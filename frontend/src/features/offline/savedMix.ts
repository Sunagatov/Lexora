import {ApiError} from '@/shared/api/apiError'
import {languagePreferences} from '@/features/languages/api'
import {preferencesSnapshot} from '@/features/preferences/api'
import {selectWordMix} from '@/features/smart-review/model/selectWordMix'
import type {StudyQueue} from '@/features/smart-review/types/studyQueueTypes'
import {activeTopicIds, inLanguage, visibleWord} from './collections'
import type {Replica} from './types'

function newMix(replica: Replica, previous?: StudyQueue): StudyQueue {
  const library = replica.words.filter(inLanguage)
  const reviewedAt = replica.mixReviewedAt ??= {}
  if (previous) {
    const ids = new Set(library.map(word => word.id))
    for (const item of previous.items) {
      if (!item.is_completed || !item.completed_at || !ids.has(item.word_id)) continue
      const last = reviewedAt[item.word_id]
      if (!last || Date.parse(item.completed_at) > Date.parse(last)) reviewedAt[item.word_id] = item.completed_at
    }
  }
  const words = selectWordMix(library, preferencesSnapshot().values.word_mix, reviewedAt)
  const topicIds = activeTopicIds(replica)
  const now = new Date().toISOString()
  return {id: replica.nextId--, generated_at: now, expires_at: new Date(Date.now() + 86_400_000).toISOString(), is_active: true, total_count: words.length, completed_count: 0,
    items: words.map((word, position) => ({id: replica.nextId--, word_id: word.id, position, word: visibleWord(replica, word, topicIds), is_completed: false, completed_at: null}))}
}

function readMix(replica: Replica, mix: StudyQueue, language: string = languagePreferences().language): StudyQueue {
  const ids = new Set(mix.items.map(item => item.word_id))
  const words = new Map(replica.words
    .filter(word => ids.has(word.id) && !word.deleted_at && word.is_active && (word.language ?? 'en') === language)
    .map(word => [word.id, word]))
  const topicIds = activeTopicIds(replica, language)
  const items = mix.items.flatMap(item => {
    const word = words.get(item.word_id)
    return word ? [{...item, word: visibleWord(replica, word, topicIds)}] : []
  })
  return {...mix, items, total_count: items.length, completed_count: items.filter(item => item.is_completed).length}
}

export function resolveSavedMix(replica: Replica, refresh: boolean, completionId?: number) {
  const language = languagePreferences().language
  const mixes = replica.mixes ??= replica.mix ? {en: replica.mix} : {}
  const current = mixes[language]
  const usable = current?.is_active && Date.parse(current.expires_at) > Date.now()
  if (!usable || refresh) {
    if (completionId !== undefined) throw new ApiError(404, 'Queue not found or inactive')
    const mix = newMix(replica, current)
    mixes[language] = mix
    return {mix, changed: true}
  }

  const mix = readMix(replica, current)
  if (completionId === undefined) return {mix, changed: false}
  const item = mix.items.find(item => item.id === completionId)
  if (!item) throw new ApiError(404, 'Practice item not found')
  if (item.is_completed) return {mix, changed: false}

  // Keep temporarily hidden cards and their history in the stored queue.
  // Only the response and the progress display use the visible subset.
  const completed = {...item, is_completed: true, completed_at: new Date().toISOString()}
  for (const queue of [current, mix]) {
    queue.items = queue.items.map(entry => entry.id === completionId ? completed : entry)
    queue.completed_count++
  }
  return {mix, changed: true}
}

// Older backups have no catalogue identity. Keep progress only for verified
// matches, using the queue's own library even when another one is open.
export function verifiedMixProgress(library: Replica, fresh: Replica) {
  const previous = new Map(library.words.map(word => [word.id, word]))
  const sameWords = new Set(fresh.words.filter(word => {
    const old = previous.get(word.id)
    return old && (old.language ?? 'en') === (word.language ?? 'en') && old.term === word.term &&
      Number.isFinite(Date.parse(word.created_at)) && Date.parse(old.created_at) === Date.parse(word.created_at)
  }).map(word => word.id))
  function restore(mix: StudyQueue, language: string) {
    const items = mix.items.filter(item => sameWords.has(item.word_id))
    return readMix(fresh, {...mix, items}, language)
  }
  const mixes = library.mixes && Object.fromEntries(Object.entries(library.mixes)
    .map(([language, mix]) => [language, restore(mix, language)]))
  const mixReviewedAt = library.mixReviewedAt && Object.fromEntries(Object.entries(library.mixReviewedAt)
    .filter(([id]) => sameWords.has(Number(id))))
  return {mixes, mix: library.mix && restore(library.mix, 'en'), mixReviewedAt}
}
