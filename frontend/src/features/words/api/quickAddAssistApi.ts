import {createTopic, fetchTopics} from '@/features/topics/api/topicsApi'
import type {Topic} from '@/features/topics/types/topicTypes'
import {redirectIfUnauthorized} from '@/features/auth/lib/redirectIfUnauthorized'
import {ApiError} from '@/shared/api/apiError'

const INBOX_NAMES = ['Inbox', 'Quick Add Inbox']

function normalizeTopicName(name: string): string {
  return name.trim().toLocaleLowerCase()
}

export async function ensureInboxTopic(
  topics: Topic[],
  onCreated: (id: number) => void,
): Promise<number | null> {
  try {
    let available = topics
    for (const name of INBOX_NAMES) {
      const existing = findInboxTopic(available)
      if (existing) return existing.id
      try {
        const created = await createTopic(name)
        onCreated(created.id)
        return created.id
      } catch (error) {
        if (!isTopicConflict(error)) throw error
        // A concurrent create can leave this list stale. A trashed Inbox can still hold its address.
        available = await fetchTopics()
      }
    }
    return findInboxTopic(available)?.id ?? null
  } catch (error) {
    redirectIfUnauthorized(error)
    return null
  }
}

function isTopicConflict(error: unknown) {
  if (!(error instanceof ApiError)) return false
  return (error.status === 400 && /^A topic with this (?:name|address) already exists\.$/.test(error.message))
    || (error.status === 409 && /^(?:Topic slug|Active topic name) '/.test(error.message))
}

export function findInboxTopic(topics: Topic[]): Topic | undefined {
  for (const name of INBOX_NAMES) {
    const topic = findTopicByName(topics, name)
    if (topic) return topic
  }
  return undefined
}

export function findTopicByName(topics: Topic[], name: string): Topic | undefined {
  const normalizedName = normalizeTopicName(name)
  return topics.find((topic) => normalizeTopicName(topic.name) === normalizedName)
}
