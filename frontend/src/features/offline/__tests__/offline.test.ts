import {changeItem, remapId} from '../changes'
import {listWords, sidebarStats} from '../collections'
import type {Replica} from '../types'

function fixture(): Replica {
  return {version: 1, savedAt: '2026-10-17', nextId: -1, changes: [], words: [], topics: []}
}
function setup() {
  const replica = fixture()
  changeItem(replica, 'topic', 'create', -1, {name: 'People'})
  changeItem(replica, 'word', 'create', -1, {term: 'patient', topic_ids: [-1], knowledge_level: 1, part_of_speech: 'adjective', cefr_level: 'A1', translation_entries: ['терпеливый', 'выдержанный']})
  return replica
}

it('retains the false Favorites default in queued edits after creating a word offline', () => {
  const replica = setup()
  expect(replica.words[0].is_favorite).toBe(false)
  changeItem(replica, 'word', 'update', -2, {is_favorite: true})
  expect(replica.changes[replica.changes.length - 1].before.is_favorite).toBe(false)
  expect(replica.words[0].is_favorite).toBe(true)
})

it.each([1.5, 0, -1])('rejects invalid frequency rank %s before changing the word or queue', rank => {
  const replica = setup()
  const count = replica.changes.length
  expect(() => changeItem(replica, 'word', 'update', -2, {frequency_rank: rank})).toThrow('positive whole number')
  expect(replica.words[0].frequency_rank).toBeNull()
  expect(replica.changes).toHaveLength(count)
  changeItem(replica, 'word', 'update', -2, {notes: 'A valid next edit'})
  expect(replica.changes).toHaveLength(count + 1)
})

it('returns no words for unavailable topic filters and keeps valid OR alternatives', () => {
  const replica = setup()
  expect(listWords(replica, new URLSearchParams('topic_ids=999')).total).toBe(0)
  expect(listWords(replica, new URLSearchParams('topic_ids=999&topic_ids=-1')).total).toBe(1)
  changeItem(replica, 'topic', 'delete', -1)
  expect(listWords(replica, new URLSearchParams('topic_ids=-1')).total).toBe(0)
})

it('creates a topic and word offline, then remaps dependent queued edits after sync', () => {
  const replica = setup()
  changeItem(replica, 'word', 'update', -2, {knowledge_level: 4})
  replica.changes.shift()
  remapId(replica, 'topic', -1, 100)
  expect(replica.words[0].topic_ids).toEqual([100])
  expect(replica.changes[0].data.topic_ids).toEqual([100])
  replica.changes.shift()
  remapId(replica, 'word', -2, 200)
  expect(replica.changes[0].entity_id).toBe(200)
  expect(replica.changes[0].before.id).toBe(200)
  expect(replica.wordAliases?.[-2]).toBe(200)
  // A form opened before syncing can still submit its temporary IDs.
  changeItem(replica, 'word', 'update', -2, {topic_ids: [-1], notes: 'saved'})
  expect(replica.words[0].notes).toBe('saved')
})

it('stores previous values independently from later edits for conflict detection', () => {
  const replica = setup()
  changeItem(replica, 'word', 'update', -2, {knowledge_level: 4})
  changeItem(replica, 'word', 'update', -2, {knowledge_level: 5})
  expect(replica.changes[2].before.knowledge_level).toBe(1)
  expect(replica.changes[3].before.knowledge_level).toBe(4)
  expect(replica.words[0].knowledge_level).toBe(5)
})

it('rejects duplicates in another topic or Trash before adding a sync operation', () => {
  const replica = setup()
  changeItem(replica, 'topic', 'create', -1, {name: 'Other'})
  const pending = replica.changes.length
  expect(() => changeItem(replica, 'word', 'create', -1, {term: ' PATIENT ', topic_ids: [-3], part_of_speech: 'adjective'})).toThrow('already exists in your library')
  expect(replica.changes).toHaveLength(pending)
  changeItem(replica, 'word', 'delete', -2)
  expect(() => changeItem(replica, 'word', 'create', -1, {term: 'patient', topic_ids: [-3], part_of_speech: 'adjective'})).toThrow('Trash')
  expect(replica.words).toHaveLength(1)
})

it('keeps different parts of speech separate and protects edits that would collide', () => {
  const replica = setup()
  changeItem(replica, 'word', 'create', -1, {term: 'patient', topic_ids: [-1], part_of_speech: 'noun'})
  expect(replica.words).toHaveLength(2)
  const noun = replica.words[1]
  expect(() => changeItem(replica, 'word', 'update', noun.id, {part_of_speech: 'adjective'})).toThrow('already exists')
  changeItem(replica, 'word', 'update', noun.id, {knowledge_level: 4, notes: 'Updated'})
  expect(noun.knowledge_level).toBe(4)
  expect(noun.notes).toBe('Updated')
})

it('allows rating existing same-spelling entries without revalidating their identities', () => {
  const replica = setup()
  replica.words.push({...structuredClone(replica.words[0]), id: 100})
  changeItem(replica, 'word', 'update', -2, {knowledge_level: 4})
  expect(replica.words[0].knowledge_level).toBe(4)
})

it('deletes/restores topics and exclusive words while retaining relationships and translations', () => {
  const replica = setup()
  changeItem(replica, 'topic', 'delete', -1, {})
  expect(replica.words[0].deleted_at).toBeTruthy()
  expect(replica.words[0].topic_ids).toEqual([-1])
  expect(replica.changes[2].affected_words[0].deleted_at).toBeNull()
  changeItem(replica, 'topic', 'restore', -1, {restore_words: true})
  expect(replica.words[0].deleted_at).toBeNull()
  expect(replica.words[0].translation_entries).toHaveLength(2)
})

it('rejects deleting parents, circular hierarchy and duplicate words without losing saved content', () => {
  const replica = setup()
  changeItem(replica, 'topic', 'create', -1, {name: 'Traits', parent_topic_id: -1})
  expect(() => changeItem(replica, 'topic', 'delete', -1)).toThrow('subtopics')
  expect(() => changeItem(replica, 'topic', 'update', -1, {parent_topic_id: -3})).toThrow('ancestor')
  expect(() => changeItem(replica, 'word', 'create', -1, {term: 'PATIENT', topic_ids: [-1]})).toThrow('already exists')
  expect(replica.words).toHaveLength(1)
})

it('combines knowledge, CEFR, POS, subtree and search filters and paginates offline', () => {
  const replica = setup()
  changeItem(replica, 'topic', 'create', -1, {name: 'Traits', parent_topic_id: -1})
  changeItem(replica, 'word', 'create', -1, {term: 'calm', topic_ids: [-3], knowledge_level: 1, part_of_speech: 'adjective', cefr_level: 'A1'})
  changeItem(replica, 'word', 'create', -1, {term: 'happy', topic_ids: [-1], knowledge_level: 4, part_of_speech: 'adjective', cefr_level: 'A1'})
  const params = new URLSearchParams('topic_id=-1&levels=1&cefr_levels=A1&positions=adjective&sort=level-asc&then_sort=cefr-asc&page_size=1')
  expect(listWords(replica, params).words[0].term).toBe('calm')
  expect(listWords(replica, params).total_pages).toBe(2)
  params.set('page', '2')
  expect(listWords(replica, params).words[0].term).toBe('patient')
  params.set('page', '1'); params.set('search', 'выдержанный')
  expect(listWords(replica, params).total).toBe(1)
})

it('uses the same topic progress formula and excludes parked words from that formula', () => {
  const replica = setup()
  changeItem(replica, 'word', 'update', -2, {knowledge_level: 3})
  changeItem(replica, 'word', 'create', -1, {term: 'parked', topic_ids: [-1], knowledge_level: 5})
  expect(sidebarStats(replica)).toMatchObject({total_words: 2, topic_counts: {'-1': 2}, topic_progress: {'-1': 67}})
})

it('keeps existing trashed memberships when a relative edit adds an active topic', () => {
  const replica = setup()
  changeItem(replica, 'topic', 'create', -1, {name: 'Hidden'})
  changeItem(replica, 'topic', 'create', -1, {name: 'New'})
  replica.words[0].topic_ids.push(-3)
  replica.topics[1].deleted_at = new Date().toISOString()
  changeItem(replica, 'word', 'update', -2, {}, {topicDelta: {add: [-4], remove: []}})
  expect(replica.words[0].topic_ids).toEqual([-1, -3, -4])
  expect(replica.changes[replica.changes.length - 1]?.data.topic_ids).toEqual([-1, -3, -4])
})

it('queues the form baseline when the saved word changed while the editor was open', () => {
  const replica = setup()
  const word = replica.words[0]
  const baseline = {...structuredClone(word), notes: 'Previously shown'}
  word.notes = 'Changed elsewhere'
  changeItem(replica, 'word', 'update', word.id, {notes: 'New draft'}, {baseline})
  expect(replica.changes[replica.changes.length - 1]?.before.notes).toBe('Previously shown')
  expect(replica.words[0].notes).toBe('New draft')
})

it('keeps the original time of manual ratings', () => {
  const replica = setup()
  changeItem(replica, 'word', 'update', -2, {knowledge_level: 4})
  expect(replica.changes[replica.changes.length - 1]?.occurred_at).toEqual(replica.words[0].updated_at)
})

it('carries the server-assigned creation time into later queued edits for an offline word', () => {
  const replica = setup()
  changeItem(replica, 'word', 'update', -2, {notes: 'Second edit'})
  const created = '2026-11-28T12:32:00.000Z'
  remapId(replica, 'word', -2, 21, created)
  expect(replica.words[0]).toMatchObject({id: 21, created_at: created})
  expect(replica.changes[replica.changes.length - 1]).toMatchObject({before: {id: 21, created_at: created}})
})

it('keeps each word once per ancestor, stops at cycles and hides other languages', () => {
  const replica = setup()
  changeItem(replica, 'topic', 'create', -1, {name: 'Traits', parent_topic_id: -1})
  changeItem(replica, 'topic', 'create', -1, {name: 'Empty'})
  changeItem(replica, 'word', 'create', -1, {term: 'calm', topic_ids: [-3], knowledge_level: 4, is_favorite: true})
  replica.topics.push({...replica.topics[0], id: 20, language: 'de', parent_topic_id: -1})
  replica.words[0].topic_ids.push(-3, 20)
  replica.topics[0].parent_topic_id = -3
  const page = listWords(replica, new URLSearchParams('topic_id=-1&topic_ids=-3&topic_ids=-1'))
  expect(page.total).toBe(2)
  expect(page.words.find(word => word.id === -2)?.topic_ids).toEqual([-1, -3])
  expect(listWords(replica, new URLSearchParams('topic_id=-1&favorites_only=true')).total).toBe(1)
  expect(sidebarStats(replica)).toEqual({
    total_words: 2, topic_counts: {'-1': 2, '-3': 2, '-4': 0}, topic_progress: {'-1': 50, '-3': 50},
  })
})

it.each([{definition: '  '}, {translation_entries: ['\n']}, {example_entries: ['\t']}])(
  'excludes blank content from complete words %o', blank => {
    const replica = setup()
    Object.assign(replica.words[0], {definition: 'Able to wait', example_entries: ['Be patient.']}, blank)
    replica.words[0].translation_groups = {ru: replica.words[0].translation_entries}
    expect(listWords(replica, new URLSearchParams('completeness=complete')).total).toBe(0)
    expect(listWords(replica, new URLSearchParams('completeness=incomplete')).total).toBe(1)
  })

it('uses the POS filter for grammatical labels without matching them in free text', () => {
  const replica = setup()
  expect(listWords(replica, new URLSearchParams('search=adjective')).total).toBe(0)
  expect(listWords(replica, new URLSearchParams('pos=adjective')).total).toBe(1)
})

it('rounds half-percentage ties consistently with the server', () => {
  const replica = setup()
  for (let id = 1; id < 8; id++) {
    replica.words.push({...replica.words[0], id, knowledge_level: id === 1 ? 4 : 1})
  }
  expect(sidebarStats(replica).topic_progress[-1]).toBe(12)
})

it('allows a topic-only move of an existing homograph without creating a new identity', () => {
  const replica = setup()
  replica.words.push({...replica.words[0], id: 42})
  changeItem(replica, 'topic', 'create', -1, {name: 'Work'})
  changeItem(replica, 'word', 'update', -2, {topic_ids: [-3]})
  expect(replica.words[0].topic_ids).toEqual([-3])
  expect(replica.words[1].topic_ids).toEqual([-1])
})

it.each(['topic', 'word'] as const)('rejects stale %s actions without extending or undoing a deletion', entity => {
  const replica = setup()
  const id = entity === 'word' ? -2 : -1
  expect(() => changeItem(replica, entity, 'restore', id)).toThrow(/already restored/i)
  changeItem(replica, entity, 'delete', id)
  const before = structuredClone(replica)
  expect(() => changeItem(replica, entity, 'delete', id)).toThrow(/in Trash/i)
  expect(() => changeItem(replica, entity, 'update', id, {is_active: true})).toThrow(/in Trash/i)
  expect(replica).toEqual(before)
})

it('keeps stale cross-library links out of topic changes and their sync payload', () => {
  const replica = setup()
  const foreign = {...replica.words[0], language: 'es' as const, id: 5, term: 'paciente'}
  replica.words.push(foreign)
  changeItem(replica, 'topic', 'delete', -1, {delete_words: true})
  expect(foreign.deleted_at).toBeNull()
  expect(replica.changes[replica.changes.length - 1].affected_words.map(w => w.id)).toEqual([-2])
  foreign.deleted_at = '2026-01-01T00:00:00Z'
  foreign.deleted_via_topic_id = -1
  changeItem(replica, 'topic', 'restore', -1, {restore_words: true})
  expect(foreign.deleted_at).toBeTruthy()
  expect(replica.words[0].deleted_at).toBeNull()
})

it('keeps a hidden card’s completion if another card is rated before the first is restored', async () => {
  const {resolveSavedMix} = await import('../savedMix')
  const replica = setup()
  changeItem(replica, 'word', 'create', -1, {term: 'calm', topic_ids: [-1], knowledge_level: 1})
  const [first, second] = resolveSavedMix(replica, false).mix.items
  resolveSavedMix(replica, false, first.id)
  changeItem(replica, 'word', 'delete', first.word_id)
  expect(resolveSavedMix(replica, false, second.id).mix).toMatchObject({total_count: 1, completed_count: 1})
  changeItem(replica, 'word', 'restore', first.word_id)
  expect(resolveSavedMix(replica, false).mix).toMatchObject({total_count: 2, completed_count: 2})
})

it('does not let a stale foreign queue entry put this library’s word on cooldown', async () => {
  const {resolveSavedMix} = await import('../savedMix')
  const replica = setup()
  const {mix} = resolveSavedMix(replica, false)
  replica.mixes = {es: {...mix, completed_count: 1, items: [
    {...mix.items[0], is_completed: true, completed_at: new Date().toISOString()},
  ]}}
  expect(resolveSavedMix(replica, true).mix.items).toHaveLength(1)
})
