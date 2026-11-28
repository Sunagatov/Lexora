import {ApiError} from '@/shared/api/apiError'
import {networkRequest} from '@/shared/api/http'
import type {Change, Replica, Snapshot, SnapshotDelta} from './types'

export function fetchCatalogEpoch() {
  return networkRequest<{epoch: string | null}>('/api/offline/identity', {signal: AbortSignal.timeout(15_000)})
}

export function fetchSnapshot() {
  return networkRequest<Snapshot>('/api/offline/snapshot?include_revisions=true&include_cursor=true', {
    headers: {'X-Lexora-All-Languages': 'true'},
    signal: AbortSignal.timeout(60_000),
  })
}

/** Force a canonical copy after an accepted edit, including canonical no-op edits. */
export function refreshAcceptedEdit(replica: Replica, change: Change, id: number) {
  if (id <= 0) return
  const words = new Set(replica.forceWordIds), topics = new Set(replica.forceTopicIds)
  const revisions = replica.revisions
  if (replica.cursor) (change.entity === 'word' ? words : topics).add(id)
  if (revisions) (change.entity === 'word' ? revisions.word_hashes : revisions.topic_hashes)[id] = ''
  for (const word of change.affected_words) {
    const serverId = replica.wordAliases?.[word.id] ?? word.id
    if (serverId <= 0) continue
    if (replica.cursor) words.add(serverId)
    if (revisions) revisions.word_hashes[serverId] = ''
  }
  if (replica.cursor) {
    replica.forceWordIds = [...words]
    replica.forceTopicIds = [...topics]
  }
}

function applyDelta<T extends {id: number}>(current: T[], changed: T[], removed: number[]) {
  if (!changed.length && !removed.length) return current
  const items = new Map(current.map(item => [item.id, item]))
  for (const id of removed) items.delete(id)
  for (const item of changed) items.set(item.id, item)
  return [...items.values()].sort((a, b) => a.id - b.id)
}

export async function fetchSnapshotUpdate(replica: Replica): Promise<Snapshot | SnapshotDelta> {
  if (replica.cursor?.version === 1) {
    try {
      const update = await networkRequest<SnapshotDelta>('/api/offline/cursor', {
        method: 'POST',
        body: JSON.stringify({cursor: replica.cursor, force_word_ids: replica.forceWordIds, force_topic_ids: replica.forceTopicIds}),
        signal: AbortSignal.timeout(30_000),
      })
      if (update.version === 1 && update.cursor?.version === 1) return update
    } catch (error) {
      if (!(error instanceof ApiError && [404, 405, 409, 413, 422].includes(error.status))) throw error
    }
    return fetchSnapshot()
  }
  if (replica.revisions?.version === 1) {
    try {
      const update = await networkRequest<SnapshotDelta>('/api/offline/delta?include_cursor=true', {
        method: 'POST',
        headers: {'X-Lexora-All-Languages': 'true'},
        body: JSON.stringify(replica.revisions),
        signal: AbortSignal.timeout(60_000),
      })
      if (update.version === 1 && update.revisions?.version === 1) return update
    } catch (error) {
      // A rolled-back server or unsupported inventory can still send a full snapshot.
      if (!(error instanceof ApiError && [404, 405, 413, 422].includes(error.status))) throw error
    }
  }
  return fetchSnapshot()
}

export function applySnapshotUpdate(replica: Replica, update: Snapshot | SnapshotDelta): Replica {
  if (update.version !== 1) throw new Error('Update Lexora before syncing the saved library.')
  const epoch = replica.catalogEpoch ?? replica.cursor?.epoch
  const newEpoch = update.cursor?.epoch
  if (replica.changes.length && epoch && newEpoch && epoch !== newEpoch) {
    throw new Error('The server library changed. Export your saved edits before replacing this copy.')
  }
  const savedAt = new Date().toISOString()
  const syncState = {cursor: update.cursor, catalogEpoch: newEpoch ?? epoch, forceWordIds: undefined, forceTopicIds: undefined, savedAt}
  const delta = 'removed_word_ids' in update
  const words = delta ? applyDelta(replica.words, update.words, update.removed_word_ids) : update.words
  const topics = delta ? applyDelta(replica.topics, update.topics, update.removed_topic_ids) : update.topics
  let revisions: Replica['revisions']
  if (!delta) revisions = update.revisions
  else if (!update.cursor && replica.revisions && update.revisions) {
    const wordHashes = {...replica.revisions.word_hashes, ...update.revisions.word_hashes}
    const topicHashes = {...replica.revisions.topic_hashes, ...update.revisions.topic_hashes}
    for (const id of update.removed_word_ids) delete wordHashes[id]
    for (const id of update.removed_topic_ids) delete topicHashes[id]
    revisions = {version: 1, word_hashes: wordHashes, topic_hashes: topicHashes}
  }
  if (epoch && newEpoch && epoch !== newEpoch) {
    return {...replica, words, topics, ...syncState, public_config: update.public_config, revisions,
      wordAliases: undefined, topicAliases: undefined, mix: undefined, mixes: undefined, mixReviewedAt: undefined}
  }
  if (!replica.changes.length) return {...replica, words, topics, ...syncState, public_config: update.public_config, revisions}

  const protectedWords = new Set<number>(), protectedTopics = new Set<number>()
  for (const change of replica.changes) {
    (change.entity === 'word' ? protectedWords : protectedTopics).add(change.entity_id)
    change.affected_words.forEach(word => protectedWords.add(word.id))
  }
  // Preserve local relationships of outstanding edits when a parent is absent remotely.
  const availableTopics = new Set(topics.map(topic => topic.id))
  const localWords = replica.words.filter(word => protectedWords.has(word.id))
  for (const word of localWords) for (const id of word.topic_ids) {
    if (!availableTopics.has(id)) protectedTopics.add(id)
  }
  const localTopicsById = new Map(replica.topics.map(topic => [topic.id, topic]))
  for (const id of protectedTopics) {
    const parent = localTopicsById.get(id)?.parent_topic_id
    if (parent != null && !availableTopics.has(parent)) protectedTopics.add(parent)
  }
  const localTopics = replica.topics.filter(topic => protectedTopics.has(topic.id))
  const mergedWords = words === replica.words ? words : applyDelta(words, localWords, [])
  const mergedTopics = topics === replica.topics ? topics : applyDelta(topics, localTopics, [])
  const pendingState: Replica = {...replica, words: mergedWords, topics: mergedTopics, ...syncState, public_config: update.public_config, revisions}
  for (const change of replica.changes) refreshAcceptedEdit(pendingState, change, change.entity_id)
  if (pendingState.cursor) {
    pendingState.forceTopicIds = [...new Set([...(pendingState.forceTopicIds ?? []), ...[...protectedTopics].filter(id => id > 0)])]
  } else if (revisions) {
    for (const id of protectedTopics) if (id > 0) revisions.topic_hashes[id] = ''
  }
  return pendingState
}
