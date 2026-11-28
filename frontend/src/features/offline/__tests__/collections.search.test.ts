import {listWords, wordSummary} from '../collections'
import {changeItem} from '../changes'
import type {Replica} from '../types'

it('only matches a phrase within one translation or example', () => {
  const replica: Replica = {version: 1, words: [], topics: [], changes: [], nextId: -1, savedAt: new Date().toISOString()}
  changeItem(replica, 'topic', 'create', -1, {name: 'Search examples'})
  changeItem(replica, 'word', 'create', -1, {term: 'single entry', topic_ids: [-1],
    translation_entries: ['a shared phrase and the rest'], example_entries: ['an example phrase in one sentence']})
  changeItem(replica, 'word', 'create', -1, {term: 'separate entries', topic_ids: [-1],
    translation_entries: ['a shared', 'phrase and the rest'], example_entries: ['an example', 'phrase in another sentence']})
  for (const search of ['shared phrase', 'example phrase']) {
    const params = new URLSearchParams({search})
    expect(listWords(replica, params).words.map(word => word.term)).toEqual(['single entry'])
    expect(wordSummary(replica, params).total).toBe(1)
  }
})
