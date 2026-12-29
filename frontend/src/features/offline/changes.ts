import {languagePreferences} from '@/features/languages/api'
import {activeTopicIds, inLanguage} from './collections'
import {applyTopicDelta} from './queuedChanges'
import {ApiError} from '@/shared/api/apiError'
import type {Change, OfflineTopic, OfflineWord, Replica} from './types'

const fail = (message: string): never => { throw new ApiError(400, message) }
const slugify = (name: string) => name.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 200)
const normalized = (term: string) => term.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()

function validateTopics(replica: Replica, ids: number[]) {
  if (!ids.length || ids.some(id => !replica.topics.some(t => t.id === id && !t.deleted_at && inLanguage(t)))) fail('Select at least one available topic.')
}

function checkWord(replica: Replica, word: OfflineWord, original?: OfflineWord) {
  if (!word.term?.trim() || word.term.length > 255) fail('Enter a word (up to 255 characters).')
  if (!word.topic_ids.some(id => replica.topics.some(t => t.id === id && !t.deleted_at && inLanguage(t)))) fail('Select at least one available topic.')
  if (word.knowledge_level !== null && ![1, 3, 4, 5].includes(word.knowledge_level)) fail('Choose a valid knowledge level.')
  if (word.frequency_rank !== null && (!Number.isSafeInteger(word.frequency_rank) || word.frequency_rank < 1)) fail('Frequency rank must be a positive whole number.')
  // Match the server's library-wide identity rules, including entries in Trash.
  // Content/rating edits must still work for existing entries with the same spelling.
  const identityChanged = !original || word.term !== original.term || word.language !== original.language
    || word.part_of_speech !== original.part_of_speech
  if (identityChanged) {
    const duplicate = replica.words.find(w => w.id !== word.id && w.language === word.language && normalized(w.term) === normalized(word.term)
      && ((!original && !word.part_of_speech) || w.part_of_speech === word.part_of_speech))
    if (duplicate) fail(duplicate.deleted_at ? 'This word is in Trash. Restore it instead.' : 'This word already exists in your library. Add it to the topic instead.')
  }
}

function batchIds(raw: unknown, aliases?: Record<number, number>) {
  if (!Array.isArray(raw) || raw.some(id => !Number.isSafeInteger(id) || id === 0)) {
    throw new ApiError(422, 'Invalid selection. Refresh the list and try again.')
  }
  return [...new Set<number>(raw.map(id => aliases?.[id] ?? id))]
}

// The caller persists the working copy only after every selected word passes validation.
export function changeWordBatch(replica: Replica, body: Record<string, unknown>) {
  const ids = batchIds(body.word_ids, replica.wordAliases)
  const add = batchIds(body.add_topic_ids ?? [], replica.topicAliases)
  const remove = batchIds(body.remove_topic_ids ?? [], replica.topicAliases)
  const level = body.knowledge_level
  const topicsChanged = add.length + remove.length > 0
  if (!ids.length || (level == null && !topicsChanged)) throw new ApiError(422, 'Select words and a change to apply.')
  if (add.some(id => remove.includes(id))) throw new ApiError(422, 'Cannot both add and remove the same topic.')
  if (topicsChanged) validateTopics(replica, [...add, ...remove])

  const active = new Set(replica.words.filter(word => !word.deleted_at && inLanguage(word)).map(word => word.id))
  const data = level == null ? {} : {knowledge_level: level}
  const topicDelta = topicsChanged ? {add, remove} : undefined
  let updated = 0
  for (const id of ids) {
    if (!active.has(id)) continue
    changeItem(replica, 'word', 'update', id, data, {topicDelta})
    updated++
  }
  return {updated, topicsChanged}
}

function applyTopicLifecycle(replica: Replica, topic: OfflineTopic, change: Change, now: string) {
  const {id} = topic
  const linked = replica.words.filter(word => inLanguage(word) && word.topic_ids.includes(id))
  change.affected_words = structuredClone(linked)
  if (change.action === 'delete') {
    if (replica.topics.some(t => t.parent_topic_id === id && !t.deleted_at && inLanguage(t))) fail('Move or delete subtopics first.')
    topic.deleted_at = now
    const remaining = activeTopicIds(replica)
    for (const word of linked) {
      if (word.deleted_at || (!change.data.delete_words && word.topic_ids.some(topicId => remaining.has(topicId)))) continue
      word.deleted_at = now
      word.deleted_via_topic_id = id
    }
    return
  }

  topic.deleted_at = null
  if (!change.data.restore_words) return
  for (const word of linked) {
    if (!word.deleted_at || word.deleted_via_topic_id !== id) continue
    checkWord(replica, word)
    word.deleted_at = null
    word.deleted_via_topic_id = null
  }
}

export function changeItem(replica: Replica, entity: Change['entity'], action: Change['action'], id: number,
  data: Record<string, unknown> = {}, options: {baseline?: Record<string, unknown>; topicDelta?: Change['topicDelta']} = {}): unknown {
  data = structuredClone(data)
  if (Array.isArray(data.topic_ids)) data.topic_ids = data.topic_ids.map(id => replica.topicAliases?.[Number(id)] ?? Number(id))
  if (typeof data.parent_topic_id === 'number') data.parent_topic_id = replica.topicAliases?.[data.parent_topic_id] ?? data.parent_topic_id
  for (const field of ['translation_entries', 'example_entries', 'synonym_entries', 'antonym_entries', 'collocation_entries']) {
    if (Array.isArray(data[field])) {
      const seen = new Set<string>()
      data[field] = (data[field] as string[]).map(value => value.trim()).filter(value => {
        const key = value.toLowerCase()
        if (!value || seen.has(key)) return false
        seen.add(key); return true
      })
    }
  }
  const now = new Date().toISOString()
  const collection = entity === 'word' ? replica.words : replica.topics
  if (action === 'create') id = replica.nextId
  const aliases = entity === 'word' ? replica.wordAliases : replica.topicAliases
  id = aliases?.[id] ?? id
  const current = collection.find(item => item.id === id && inLanguage(item))
  if (action === 'create') data.language = languagePreferences().language
  if (data.language && data.language !== languagePreferences().language) fail('Language must match the current library.')
  if (action !== 'create' && !current) throw new ApiError(404, 'Item not found in the offline copy.')
  if (current) {
    if (action === 'restore' && !current.deleted_at) fail('This item is already restored.')
    if (action !== 'restore' && current.deleted_at) fail('This item is in Trash. Restore it before making changes.')
    if (entity === 'word') (current as OfflineWord).transliteration ??= null
  }
  const before = structuredClone(current ?? {}) as Record<string, unknown>
  const wordBeingEdited = entity === 'word' && action === 'update' ? current as OfflineWord : undefined
  let topicDelta = options.topicDelta
  const baseline = options.baseline
  if (wordBeingEdited && baseline && Array.isArray(baseline.topic_ids) && Array.isArray(data.topic_ids)) {
    const previous = baseline.topic_ids.map(id => replica.topicAliases?.[Number(id)] ?? Number(id))
    const requested = data.topic_ids as number[]
    topicDelta = {add: requested.filter(id => !previous.includes(id)), remove: previous.filter(id => !requested.includes(id))}
  }
  if (wordBeingEdited && topicDelta) {
    if (topicDelta.add.length) validateTopics(replica, topicDelta.add)
    data.topic_ids = applyTopicDelta(wordBeingEdited.topic_ids, topicDelta)
  }
  if (wordBeingEdited && baseline) {
    for (const key of [...Object.keys(data), 'translation_groups', 'explanation_groups']) {
      if (key in baseline && key !== 'translation_language' && !(key === 'topic_ids' && topicDelta)) {
        before[key] = structuredClone(baseline[key])
      }
    }
  }
  const change: Change = {id: crypto.randomUUID(), entity, action, entity_id: id,
    data: structuredClone(data), before, affected_words: [], ...(topicDelta && {topicDelta})}
  if (entity === 'word' && action === 'delete') change.unsentDelete = true

  if (entity === 'word') {
    let word = current as OfflineWord | undefined
    const currentExplanation = word && {definition: word.definition, notes: word.notes}
    const currentTranslations = word?.translation_entries ?? []
    if (action === 'create') {
      id = replica.nextId--
      word = {
        id, term: '', topic_ids: [], language: languagePreferences().language, definition: null, pronunciation_ipa: null, transliteration: null,
        pronunciation_audio_url: null, image_url: null, part_of_speech: null, cefr_level: null,
        register: null, countability: null, frequency_rank: null, knowledge_level: null, pattern: null,
        notes: null, is_active: true, is_favorite: false, verb_form: null, translation_entries: [], example_entries: [],
        synonym_entries: [], antonym_entries: [], collocation_entries: [], confusable_entries: [],
        example_count: 0, example_target_count: 3, example_status: 'missing', needs_example_enrichment: true,
        created_at: now, updated_at: now, deleted_at: null,
        ...data,
      } as OfflineWord
      validateTopics(replica, word.topic_ids)
      checkWord(replica, word)
      replica.words.push(word)
      change.entity_id = id
    } else if (word) {
      if (action === 'update') {
        if (typeof data.knowledge_level === 'number') {
          change.occurred_at = now
        }
        if (Array.isArray(data.topic_ids) && !topicDelta) validateTopics(replica, data.topic_ids as number[])
        const updated = {...word, ...data, updated_at: now} as OfflineWord
        if (updated.term !== word.term) {
          for (const field of ['pronunciation_ipa', 'pronunciation_audio_url', 'transliteration'] as const) {
            if (!(field in data) || data[field] === word[field]) updated[field] = null
          }
          updated.pronunciation_easy = null
          updated.pronunciation_note_ru = null
        }
        checkWord(replica, updated, word)
        Object.assign(word, updated)
      } else if (action === 'delete') {
        word.deleted_at = now
        word.deleted_via_topic_id = null
      } else {
        if (!word.topic_ids.some(topicId => replica.topics.some(t => t.id === topicId && !t.deleted_at && inLanguage(t)))) fail('Restore a topic before restoring this word.')
        checkWord(replica, word)
        const deleteIndex = replica.changes.reduce((last, edit, index) =>
          edit.entity === 'word' && edit.entity_id === id ? index : last, -1)
        const deletion = replica.changes[deleteIndex]
        if (deletion?.action === 'delete' && deletion.unsentDelete && !replica.changes.slice(deleteIndex + 1)
          .some(edit => edit.affected_words.some(item => item.id === id))) {
          replica.changes.splice(deleteIndex, 1)
          word.deleted_at = deletion.before.deleted_at as string | null
          word.deleted_via_topic_id = deletion.before.deleted_via_topic_id as number | null | undefined
          return word
        }
        word.deleted_at = null
        word.deleted_via_topic_id = null
      }
    }
    if (!word) throw new Error('Word not found')
    if (data.translation_language === 'en' && ('definition' in data || 'notes' in data)) {
      const previous = currentExplanation ?? {definition: null, notes: null}
      word.explanation_groups = {...(word.explanation_groups ?? {ru: previous}),
        en: {...word.explanation_groups?.en, ...Object.fromEntries(['definition', 'notes'].filter(key => key in data).map(key => [key, data[key]]))}}
      word.definition = previous.definition
      word.notes = previous.notes
    }
    if ((data.translation_language ?? 'ru') === 'ru' && ('definition' in data || 'notes' in data) && word.explanation_groups) {
      word.explanation_groups.ru = {definition: word.definition, notes: word.notes}
    }
    if (Array.isArray(data.translation_entries)) {
      const target = String(data.translation_language ?? 'ru')
      word.translation_groups = {...(word.translation_groups ?? {ru: currentTranslations}), [target]: data.translation_entries as string[]}
      word.translation_entries = word.translation_groups.ru ?? []
    }
    word.example_count = word.example_entries.filter(value => value.trim()).length
    word.example_status = word.example_count >= 3 ? 'complete' : word.example_count ? 'partial' : 'missing'
    word.needs_example_enrichment = word.example_count < 3
  } else {
    let topic = replica.topics.find(t => t.id === id)
    if (action === 'create' || action === 'update' || action === 'restore') {
      const name = String(data.name ?? topic?.name ?? '').trim()
      const parentId = (data.parent_topic_id === undefined ? topic?.parent_topic_id : data.parent_topic_id) as number | null
      if (!name || name.length > 200 || !slugify(name)) fail('Enter a valid topic name (up to 200 characters).')
      if (replica.topics.some(t => t.id !== id && !t.deleted_at && inLanguage(t) && normalized(t.name) === normalized(name))) fail('A topic with this name already exists.')
      const slug = data.slug ? slugify(String(data.slug)) : name !== topic?.name || !topic ? slugify(name) : topic.slug
      if (replica.topics.some(t => t.id !== id && inLanguage(t) && t.slug === slug)) fail('A topic with this address already exists.')
      const visited = new Set([id])
      let ancestor = parentId
      while (ancestor) {
        if (visited.has(ancestor)) fail('A topic cannot be its own ancestor.')
        visited.add(ancestor)
        const parent = replica.topics.find(t => t.id === ancestor && !t.deleted_at && inLanguage(t))
        if (!parent) fail('Select an available parent topic.')
        ancestor = parent!.parent_topic_id ?? null
      }
      if (action === 'create') {
        id = replica.nextId--
        topic = {id, name, slug, language: languagePreferences().language, description: null, parent_topic_id: parentId ?? null, is_active: true, deleted_at: null, created_at: now, updated_at: now, ...data}
        replica.topics.push(topic)
        change.entity_id = id
      } else if (topic && action === 'update') Object.assign(topic, data, {name, slug, updated_at: now})
    }
    if (!topic) throw new Error('Topic not found')
    if (action === 'delete' || action === 'restore') {
      applyTopicLifecycle(replica, topic, change, now)
    }
  }
  replica.changes.push(change)
  return action === 'delete' ? undefined : collection.find(item => item.id === id)
}

export function remapId(replica: Replica, entity: Change['entity'], temporary: number, actual: number, createdAt?: string) {
  if (temporary === actual) return
  const remap = (id: number) => id === temporary ? actual : id
  const remapWord = (word: OfflineWord) => {
    if (entity === 'word') {
      if (word.id === temporary && createdAt) word.created_at = createdAt
      word.id = remap(word.id)
    }
    else {
      word.topic_ids = word.topic_ids.map(remap)
      if (word.deleted_via_topic_id) word.deleted_via_topic_id = remap(word.deleted_via_topic_id)
    }
  }
  replica.words.forEach(remapWord)
  if (entity === 'word' && replica.mixReviewedAt?.[temporary]) {
    const reviewedAt = replica.mixReviewedAt
    if (!reviewedAt[actual] || Date.parse(reviewedAt[temporary]) > Date.parse(reviewedAt[actual])) reviewedAt[actual] = reviewedAt[temporary]
    delete reviewedAt[temporary]
  }
  const mixes = new Set([replica.mix, ...Object.values(replica.mixes ?? {})].filter(mix => !!mix))
  mixes.forEach(mix => mix.items.forEach(item => {
    if (entity === 'word') item.word_id = remap(item.word_id)
    remapWord(item.word)
  }))
  replica.topics.forEach(topic => {
    if (entity === 'topic') {
      if (topic.id === temporary && createdAt) topic.created_at = createdAt
      topic.id = remap(topic.id)
      if (topic.parent_topic_id) topic.parent_topic_id = remap(topic.parent_topic_id)
    }
  })
  replica.changes.forEach(change => {
    if (change.entity === entity) {
      if (change.entity_id === temporary && createdAt) change.before.created_at = createdAt
      change.entity_id = remap(change.entity_id)
      if (typeof change.before.id === 'number') change.before.id = remap(change.before.id)
    }
    if (entity === 'topic') for (const value of [change.data, change.before]) {
      if (Array.isArray(value.topic_ids)) value.topic_ids = value.topic_ids.map(id => remap(Number(id)))
      if (typeof value.parent_topic_id === 'number') value.parent_topic_id = remap(value.parent_topic_id)
    }
    if (entity === 'topic' && change.topicDelta) {
      change.topicDelta = {add: change.topicDelta.add.map(remap), remove: change.topicDelta.remove.map(remap)}
    }
    change.affected_words.forEach(remapWord)
  })
  const key = entity === 'word' ? 'wordAliases' : 'topicAliases'
  replica[key] = {...replica[key], [temporary]: actual}
  if (entity === 'word' && createdAt) {
    replica.wordAliasCreatedAt = {...replica.wordAliasCreatedAt, [temporary]: createdAt}
  }
}
