import {displayTranslations, languagePreferences} from '@/features/languages/api'
import {filterAndSort, filterWords} from '@/features/words/model/wordDomain'
import type {Word} from '@/features/words/types/wordTypes'
import type {FilterOptions} from '@/features/words/model/wordDomain'
import type {Replica} from './types'

export function inLanguage(item: {language?: string}) { return (item.language ?? 'en') === languagePreferences().language }
export function scopedReplica(replica: Replica): Replica {
  return {...replica, words: replica.words.filter(inLanguage), topics: replica.topics.filter(inLanguage)}
}

// Traverse overlapping subtrees once, including any partially synced parent links.
function descendants(parents: Map<number, number | null>, roots: number[]) {
  const children = new Map<number, number[]>()
  for (const [id, parent] of parents) {
    if (parent == null) continue
    if (!children.has(parent)) children.set(parent, [])
    children.get(parent)!.push(id)
  }
  const ids = new Set<number>()
  const pending = [...roots]
  while (pending.length) {
    const id = pending.pop()!
    if (ids.has(id) || !parents.has(id)) continue
    ids.add(id)
    for (const child of children.get(id) ?? []) pending.push(child)
  }
  return ids
}

function activeParents(replica: Replica, language: string = languagePreferences().language) {
  return new Map(replica.topics.filter(t => !t.deleted_at && (t.language ?? 'en') === language).map(t => [t.id, t.parent_topic_id ?? null]))
}

export function activeTopicIds(replica: Replica, language?: string) {
  return new Set(activeParents(replica, language).keys())
}

export function visibleWord(replica: Replica, word: Word, topicIds = activeTopicIds(replica)): Word {
  return {...word, topic_ids: word.topic_ids.filter(id => topicIds.has(id))}
}

function matchingWords(replica: Replica, params: URLSearchParams, select = filterAndSort) {
  const parents = activeParents(replica)
  const visible = new Set(parents.keys())
  const root = Number(params.get('topic_id'))
  const scope = root ? descendants(parents, [root]) : null
  const selected = params.getAll('topic_ids').map(Number)
  const topicIds = selected.length ? [...descendants(parents, selected)] : []
  if (selected.length && !topicIds.length) return []
  const favorites = params.get('favorites_only') === 'true'
  const words = replica.words
    .filter(w => !w.deleted_at && inLanguage(w) && (!favorites || w.is_favorite)
      && (!scope || w.topic_ids.some(id => scope.has(id))))
    .map(w => displayTranslations(visibleWord(replica, w, visible)) as Word)
  const sort = params.get('sort') ?? 'term-asc'
  const options = {
    search: params.get('search') ?? '',
    levelFilter: [...params.getAll('levels'), ...params.getAll('level')].map(Number),
    posFilter: [...params.getAll('positions'), ...params.getAll('pos')],
    cefrFilter: [...params.getAll('cefr_levels'), ...params.getAll('cefr')],
    completeness: params.get('completeness') ?? 'all',
    sortBy: sort,
    ...(params.has('then_sort') ? {thenSortBy: params.get('then_sort') === 'none' ? null : params.get('then_sort')} : {}),
    topicIds, frozenIds: null,
  } as FilterOptions
  return select(words, options)
}

export function wordSummary(replica: Replica, params: URLSearchParams) {
  const words = matchingWords(replica, params, filterWords)
  const level_counts: Record<number, number> = {}
  words.forEach(word => {
    const level = word.knowledge_level ?? 0
    level_counts[level] = (level_counts[level] ?? 0) + 1
  })
  return {total: words.length, scope_total: words.length, level_counts}
}

export function listWords(replica: Replica, params: URLSearchParams, allPages = false) {
  const words = matchingWords(replica, params)
  if (allPages) return {words, total: words.length, page: 1, page_size: words.length, total_pages: words.length ? 1 : 0}
  const page = Math.max(1, Number(params.get('page')) || 1)
  const pageSize = Math.min(200, Math.max(1, Number(params.get('page_size')) || 50))
  return {words: words.slice((page - 1) * pageSize, page * pageSize), total: words.length, page, page_size: pageSize,
    total_pages: Math.ceil(words.length / pageSize), ordered_ids: params.get('include_sequence') === 'true' ? words.map(word => word.id) : null}
}

export function sidebarStats(replica: Replica) {
  const parents = activeParents(replica)
  const topic_counts: Record<number, number> = {}, topic_progress: Record<number, number> = {}
  const learning = new Map<number, {points: number; count: number}>()
  for (const id of parents.keys()) topic_counts[id] = 0
  let total_words = 0
  for (const word of replica.words) {
    if (word.deleted_at || !inLanguage(word)) continue
    total_words++
    // A shared word contributes once to each ancestor, even in a cyclic offline copy.
    const seen = new Set<number>()
    for (const topicId of word.topic_ids) {
      let id: number | null = topicId
      while (id !== null && parents.has(id) && !seen.has(id)) {
        seen.add(id)
        topic_counts[id]++
        const level = word.knowledge_level
        if (level === 1 || level === 3 || level === 4) {
          const score = learning.get(id) ?? {points: 0, count: 0}
          score.points += level - 1
          score.count++
          learning.set(id, score)
        }
        id = parents.get(id) ?? null
      }
    }
  }
  for (const [id, score] of learning) {
    const percent = score.points * 100 / (3 * score.count)
    // Python rounds exact ties to the nearest even percentage.
    topic_progress[id] = percent % 2 === 0.5 ? Math.floor(percent) : Math.round(percent)
  }
  return {total_words, topic_counts, topic_progress}
}
