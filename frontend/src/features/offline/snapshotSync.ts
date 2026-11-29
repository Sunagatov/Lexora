import {replaceEqualDeep} from '@tanstack/react-query'
import {ApiError} from '@/shared/api/apiError'
import {networkRequest} from '@/shared/api/http'
import type {Change, Replica, Snapshot, SnapshotDelta} from './types'

export function fetchCatalogEpoch() {
  return networkRequest<{epoch: string | null}>('/api/offline/identity', {signal: AbortSignal.timeout(15_000)})
}

export function fetchSnapshot() {
  return networkRequest<Snapshot>('/api/offline/snapshot?include_revisions=true&include_cursor=true&cursor_version=2', {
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
  const cursor = replica.refreshDraft?.cursor ?? replica.cursor
  if (cursor) {
    const paged = cursor.version === 2
    const words = replica.forceWordIds ?? []
    const topics = replica.forceTopicIds ?? []
    const forceWords = paged ? words.slice(0, 500) : replica.forceWordIds
    const forceTopics = paged ? topics.slice(0, 500 - (forceWords?.length ?? 0)) : replica.forceTopicIds
    try {
      const update = await networkRequest<SnapshotDelta>(paged ? '/api/offline/cursor' : '/api/offline/cursor?cursor_version=2', {
        method: 'POST',
        body: JSON.stringify({cursor, force_word_ids: forceWords, force_topic_ids: forceTopics}),
        signal: AbortSignal.timeout(30_000),
      })
      if (update.version === 1 && update.cursor?.version === cursor.version) {
        if (paged) update.remainingForces = {words: words.slice(forceWords?.length), topics: topics.slice(forceTopics?.length)}
        return update
      }
    } catch (error) {
      if (!(error instanceof ApiError && [404, 405, 409, 413, 422].includes(error.status))) throw error
    }
    return fetchSnapshot()
  }
  if (replica.revisions?.version === 1) {
    try {
      const update = await networkRequest<SnapshotDelta>('/api/offline/delta?include_cursor=true&cursor_version=2', {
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

export function collectSnapshotPages(previous: SnapshotDelta | undefined, next: Snapshot | SnapshotDelta): Snapshot | SnapshotDelta {
  if (!previous || !('removed_word_ids' in next)) return next
  const removed = (prior: number[], ids: number[], rows: {id: number}[]) => {
    const result = new Set([...prior, ...ids])
    for (const row of rows) result.delete(row.id)
    return [...result]
  }
  return {...next,
    words: applyDelta(previous.words, next.words, next.removed_word_ids),
    topics: applyDelta(previous.topics, next.topics, next.removed_topic_ids),
    removed_word_ids: removed(previous.removed_word_ids, next.removed_word_ids, next.words),
    removed_topic_ids: removed(previous.removed_topic_ids, next.removed_topic_ids, next.topics),
  }
}

export function hasMoreSnapshotRows(update: Snapshot | SnapshotDelta) {
  return 'removed_word_ids' in update &&
    Boolean(update.has_more || update.remainingForces?.words.length || update.remainingForces?.topics.length)
}

export function snapshotChangesWordPages(previous: Replica, next: Replica): boolean {
  if (previous.catalogEpoch && previous.catalogEpoch !== next.catalogEpoch) return true
  if (replaceEqualDeep(previous.topics, next.topics) !== previous.topics) return true
  if (previous.words === next.words) return false
  if (previous.words.length !== next.words.length) return true

  const previousById = new Map(previous.words.map(word => [word.id, word]))
  return next.words.some(word => {
    const before = previousById.get(word.id)
    if (!before) return true
    if (before === word) return false
    // The rating is already visible in place. The server timestamp and the
    // local progress source are bookkeeping for that edit.
    const comparison = {...word, updated_at: before.updated_at}
    if ('progress_source' in before) Object.assign(comparison, {progress_source: before.progress_source})
    return replaceEqualDeep(before, comparison) !== before
  })
}

export function applySnapshotUpdate(replica: Replica, update: Snapshot | SnapshotDelta): Replica {
  if (update.version !== 1) throw new Error('Update Lexora before syncing the saved library.')
  const epoch = replica.catalogEpoch ?? replica.cursor?.epoch
  const newEpoch = update.cursor?.epoch
  if (replica.changes.length && epoch && newEpoch && epoch !== newEpoch) {
    throw new Error('The server library changed. Export your saved edits before replacing this copy.')
  }
  const delta = 'removed_word_ids' in update
  const more = hasMoreSnapshotRows(update)
  const savedAt = more ? replica.savedAt : new Date().toISOString()
  const syncState = {cursor: update.cursor, backupCursor: undefined, refreshDraft: undefined, catalogEpoch: newEpoch ?? epoch,
    forceWordIds: more && delta ? update.remainingForces?.words : undefined,
    forceTopicIds: more && delta ? update.remainingForces?.topics : undefined, savedAt}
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
      wordAliases: undefined, wordAliasCreatedAt: undefined, topicAliases: undefined, mix: undefined, mixes: undefined, mixReviewedAt: undefined}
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
  if (more) return pendingState
  for (const change of replica.changes) refreshAcceptedEdit(pendingState, change, change.entity_id)
  if (pendingState.cursor) {
    pendingState.forceTopicIds = [...new Set([...(pendingState.forceTopicIds ?? []), ...[...protectedTopics].filter(id => id > 0)])]
  } else if (revisions) {
    for (const id of protectedTopics) if (id > 0) revisions.topic_hashes[id] = ''
  }
  return pendingState
}
