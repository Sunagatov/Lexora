import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {ApiError} from '@/shared/api/apiError'
import {ensureInboxTopic, findTopicByName} from '@/features/words/api/quickAddAssistApi'
import * as topicsApi from '@/features/topics/api/topicsApi'

vi.mock('@/features/topics/api/topicsApi', () => ({
  createTopic: vi.fn(),
  fetchTopics: vi.fn(),
}))

vi.mock('@/features/auth/lib/redirectIfUnauthorized', () => ({
  redirectIfUnauthorized: vi.fn(),
}))

import {redirectIfUnauthorized} from '@/features/auth/lib/redirectIfUnauthorized'

describe('quickAddAssistApi auth handling', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('redirects unauthorized inbox creation failures and returns null', async () => {
    vi.mocked(topicsApi.createTopic).mockRejectedValue(new ApiError(401, 'Not authenticated'))

    await expect(ensureInboxTopic([], vi.fn())).resolves.toBeNull()
    expect(redirectIfUnauthorized).toHaveBeenCalledWith(expect.objectContaining({status: 401}))
  })

  it('reuses an existing inbox topic regardless of casing', async () => {
    const onCreated = vi.fn()

    await expect(
      ensureInboxTopic([{id: 7, name: 'inbox', slug: 'inbox', description: null, is_active: true, created_at: '', updated_at: ''}], onCreated),
    ).resolves.toBe(7)

    expect(topicsApi.createTopic).not.toHaveBeenCalled()
    expect(onCreated).not.toHaveBeenCalled()
  })

  it.each([
    new ApiError(400, 'A topic with this address already exists.'),
    new ApiError(409, "Topic slug 'inbox' is used by a deleted topic — restore or permanently delete it first"),
  ])('creates a replacement when the original Inbox address is reserved', async conflict => {
    const replacement = {id: -9, name: 'Quick Add Inbox', slug: 'quick-add-inbox',
      description: null, is_active: true, created_at: '', updated_at: ''}
    vi.mocked(topicsApi.createTopic).mockRejectedValueOnce(conflict).mockResolvedValueOnce(replacement)
    vi.mocked(topicsApi.fetchTopics).mockResolvedValueOnce([])
    const onCreated = vi.fn()

    await expect(ensureInboxTopic([], onCreated)).resolves.toBe(-9)
    expect(vi.mocked(topicsApi.createTopic).mock.calls).toEqual([['Inbox'], ['Quick Add Inbox']])
    expect(onCreated).toHaveBeenCalledExactlyOnceWith(-9)
  })

  it('reuses the current Inbox when the cached topics were stale', async () => {
    vi.mocked(topicsApi.createTopic).mockRejectedValueOnce(new ApiError(400, 'A topic with this name already exists.'))
    vi.mocked(topicsApi.fetchTopics).mockResolvedValueOnce([{id: 7, name: 'Inbox', slug: 'inbox',
      description: null, is_active: true, created_at: '', updated_at: ''}])
    const onCreated = vi.fn()

    await expect(ensureInboxTopic([], onCreated)).resolves.toBe(7)
    expect(topicsApi.createTopic).toHaveBeenCalledExactlyOnceWith('Inbox')
    expect(onCreated).not.toHaveBeenCalled()
  })

  it('finds topics by name regardless of casing', () => {
    const topics = [
      {id: 3, name: 'Phrasal Verbs', slug: 'phrasal-verbs', description: null, is_active: true, created_at: '', updated_at: ''},
    ]

    expect(findTopicByName(topics, 'phrasal verbs')?.id).toBe(3)
  })
})
