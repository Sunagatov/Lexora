import {act, renderHook, waitFor} from '@testing-library/react'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import type {ReactNode} from 'react'
import {useSmartReview} from '@/features/smart-review/hooks/useSmartReview'
import {queryKeys} from '@/app/queryKeys'
import * as smartReviewApi from '@/features/smart-review/api/smartReviewApi'
import type {StudyQueue} from '@/features/smart-review/types/studyQueueTypes'
import {ApiError} from '@/shared/api/apiError'

vi.mock('@/features/smart-review/api/smartReviewApi')

function wrapper(queryClient: QueryClient) {
  return function Wrapper({children}: {children: ReactNode}) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  }
}

describe('useSmartReview cache recovery', () => {
  it('clears a lost-response warning when a refetch confirms the item is completed', async () => {
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}})
    const queue = {id: 1, total_count: 1, completed_count: 0,
      items: [{id: 101, is_completed: false}]} as StudyQueue
    client.setQueryData(queryKeys.smartReview, queue)
    vi.mocked(smartReviewApi.completeSmartReviewItem).mockRejectedValueOnce(new Error('response lost'))
    const {result} = renderHook(() => useSmartReview(false), {wrapper: wrapper(client)})
    act(() => result.current.completeItem(101))
    await waitFor(() => expect(result.current.actionError).toContain('1 word'))
    act(() => client.setQueryData(queryKeys.smartReview, {...queue, completed_count: 1,
      items: [{id: 101, is_completed: true}]}))
    await waitFor(() => expect(result.current.actionError).toBeNull())
    act(() => result.current.retryAction())
    expect(smartReviewApi.completeSmartReviewItem).toHaveBeenCalledOnce()
  })

  it('does not attach a late failure from an old mix to the new mix', async () => {
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}})
    client.setQueryData(queryKeys.smartReview, {id: 1, items: []})
    let reject!: (error: Error) => void
    vi.mocked(smartReviewApi.completeSmartReviewItem).mockImplementationOnce(() => new Promise((_resolve, fail) => {reject = fail}))
    const {result} = renderHook(() => useSmartReview(false), {wrapper: wrapper(client)})
    act(() => result.current.completeItem(101))
    await waitFor(() => expect(reject).toBeDefined())
    act(() => client.setQueryData(queryKeys.smartReview, {id: 2, items: []}))
    await act(async () => reject(new Error('old mix no longer active')))
    expect(result.current.actionError).toBeNull()
    act(() => result.current.retryAction())
    expect(smartReviewApi.completeSmartReviewItem).toHaveBeenCalledOnce()
  })

  it('merges compact acknowledgements without losing newer edits or progress', async () => {
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}})
    const queue = {id: 1, total_count: 2, completed_count: 1,
      items: [{id: 101, is_completed: false, word: {id: 1, knowledge_level: 4, is_favorite: true}},
        {id: 102, is_completed: true, word: {id: 2}}]} as StudyQueue
    client.setQueryData(queryKeys.smartReview, queue)
    vi.mocked(smartReviewApi.completeSmartReviewItem).mockResolvedValueOnce({queue_id: 1, item_id: 101,
      completed_count: 1, completed_at: '2026-11-11T20:00:00Z'})
    const {result} = renderHook(() => useSmartReview(false), {wrapper: wrapper(client)})
    await act(async () => {await result.current.completeItemAsync(101)})
    expect(result.current.queue?.completed_count).toBe(1)
    expect(result.current.queue?.items[0]).toMatchObject({is_completed: true,
      word: {knowledge_level: 4, is_favorite: true}})
  })

  it('retries idempotent completion after transient server failure', async () => {
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}})
    client.setQueryData(queryKeys.smartReview, {id: 1, items: [], completed_count: 0})
    vi.mocked(smartReviewApi.completeSmartReviewItem).mockRejectedValueOnce(new ApiError(502, 'gateway'))
      .mockResolvedValueOnce({queue_id: 1, item_id: 101, completed_count: 1, completed_at: null})
    const {result} = renderHook(() => useSmartReview(false), {wrapper: wrapper(client)})
    await act(async () => {await result.current.completeItemAsync(101)})
    expect(smartReviewApi.completeSmartReviewItem).toHaveBeenCalledTimes(2)
    expect(result.current.actionError).toBeNull()
  })

  it('retains failed completions while another word succeeds and retries every remaining item', async () => {
    const client = new QueryClient({defaultOptions: {queries: {retry: false}, mutations: {retry: false}}})
    const q = {id: 1, generated_at: '', expires_at: '', is_active: true, total_count: 2, completed_count: 0,
      items: [{id: 101, is_completed: false}, {id: 102, is_completed: false}]} as StudyQueue
    client.setQueryData(queryKeys.smartReview, q)
    vi.mocked(smartReviewApi.completeSmartReviewItem)
      .mockRejectedValueOnce(new Error('completion A failed'))
      .mockResolvedValueOnce({...q, completed_count: 1})
      .mockResolvedValueOnce({...q, completed_count: 2})
    const {result} = renderHook(() => useSmartReview(false), {wrapper: wrapper(client)})
    await act(async () => {result.current.completeItem(101)})
    await waitFor(() => expect(result.current.actionError).toContain('1 word'))
    await act(async () => {result.current.completeItem(102)})
    await waitFor(() => expect(smartReviewApi.completeSmartReviewItem).toHaveBeenCalledTimes(2))
    expect(result.current.actionError).toContain('1 word')
    await act(async () => {result.current.retryAction()})
    await waitFor(() => {
      const calls = vi.mocked(smartReviewApi.completeSmartReviewItem).mock.calls
      expect(calls[calls.length - 1]?.[0]).toBe(101)
    })
    await waitFor(() => expect(result.current.actionError).toBeNull())
  })
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(smartReviewApi.fetchSmartReview).mockResolvedValue({
      id: 1,
      generated_at: '2024-01-01T00:00:00Z',
      expires_at: '2024-01-02T00:00:00Z',
      is_active: true,
      total_count: 1,
      completed_count: 0,
      items: [101, 102].map(id => ({id, word_id: id - 100, position: id - 101,
        is_completed: false, completed_at: null, word: {id: id - 100} as StudyQueue['items'][number]['word']})),
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('does not let an old completion response replace a newly generated set', async () => {
    const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}})
    const oldQueue: StudyQueue = {id: 1, generated_at: '', expires_at: '', is_active: true, total_count: 2, completed_count: 0, items: []}
    const newQueue = {...oldQueue, id: 2}
    queryClient.setQueryData(queryKeys.smartReview, oldQueue)
    let finishComplete!: (queue: StudyQueue) => void
    vi.mocked(smartReviewApi.completeSmartReviewItem).mockImplementationOnce(() => new Promise(resolve => { finishComplete = resolve }))
    vi.mocked(smartReviewApi.refreshSmartReview).mockResolvedValueOnce(newQueue)
    const {result} = renderHook(() => useSmartReview(false), {wrapper: wrapper(queryClient)})
    act(() => result.current.completeItem(101))
    await waitFor(() => expect(finishComplete).toBeDefined())
    act(() => result.current.refresh())
    await waitFor(() => expect(result.current.queue?.id).toBe(2))
    await act(async () => { finishComplete({...oldQueue, completed_count: 1}) })
    expect(queryClient.getQueryData(queryKeys.smartReview)).toEqual(newQueue)
  })

  it('does not reduce progress when completion responses arrive out of order', async () => {
    const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}})
    const queue: StudyQueue = {id: 1, generated_at: '', expires_at: '', is_active: true, total_count: 2, completed_count: 0, items: []}
    queryClient.setQueryData(queryKeys.smartReview, queue)
    let finishFirst!: (queue: StudyQueue) => void
    let finishSecond!: (queue: StudyQueue) => void
    vi.mocked(smartReviewApi.completeSmartReviewItem)
      .mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve }))
      .mockImplementationOnce(() => new Promise(resolve => { finishSecond = resolve }))
    const {result} = renderHook(() => useSmartReview(false), {wrapper: wrapper(queryClient)})
    act(() => result.current.completeItem(101))
    await waitFor(() => expect(finishFirst).toBeDefined())
    act(() => result.current.completeItem(102))
    await waitFor(() => expect(finishSecond).toBeDefined())
    await act(async () => { finishSecond({...queue, completed_count: 2}) })
    await act(async () => { finishFirst({...queue, completed_count: 1}) })
    expect(queryClient.getQueryData<StudyQueue>(queryKeys.smartReview)?.completed_count).toBe(2)
  })

  it('refetches the queue when completing an item fails', async () => {
    const queryClient = new QueryClient({
      defaultOptions: {queries: {retry: false}, mutations: {retry: false}},
    })
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')
    vi.mocked(smartReviewApi.completeSmartReviewItem).mockRejectedValueOnce(new Error('stale queue'))

    const {result} = renderHook(() => useSmartReview(), {wrapper: wrapper(queryClient)})

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    act(() => {
      result.current.completeItem(101)
    })

    await waitFor(() => {
      expect(vi.mocked(smartReviewApi.completeSmartReviewItem).mock.calls[0]?.[0]).toBe(101)
    })
    expect(invalidateSpy).toHaveBeenCalledWith({queryKey: queryKeys.smartReview})
    expect(result.current.actionError).toContain('review progress')
    vi.mocked(smartReviewApi.completeSmartReviewItem).mockResolvedValueOnce(result.current.queue!)
    act(() => result.current.retryAction())
    await waitFor(() => expect(smartReviewApi.completeSmartReviewItem).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(result.current.actionError).toBeNull())
  })

  it('accepts a replacement set after a lost refresh response and does not discard it on Retry', async () => {
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}})
    const queue = {id: 10, items: [], completed_count: 0} as unknown as StudyQueue
    client.setQueryData(queryKeys.smartReview, queue)
    vi.mocked(smartReviewApi.refreshSmartReview).mockRejectedValueOnce(new TypeError('response lost'))
    vi.mocked(smartReviewApi.fetchSmartReview).mockResolvedValueOnce({...queue, id: 11})
    const {result} = renderHook(() => useSmartReview(), {wrapper: wrapper(client)})
    act(() => result.current.refresh())
    await waitFor(() => expect(result.current.queue?.id).toBe(11))
    expect(result.current.actionError).toBeNull()
    await act(async () => result.current.retryAction())
    expect(smartReviewApi.refreshSmartReview).toHaveBeenCalledOnce()
  })

  it('retries the read when the server may have created a set but verification failed', async () => {
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}})
    const queue = {id: 10, items: [], completed_count: 0} as unknown as StudyQueue
    client.setQueryData(queryKeys.smartReview, queue)
    vi.mocked(smartReviewApi.refreshSmartReview).mockRejectedValueOnce(new TypeError('lost response'))
    vi.mocked(smartReviewApi.fetchSmartReview).mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce({...queue, id: 12})
    const {result} = renderHook(() => useSmartReview(), {wrapper: wrapper(client)})
    act(() => result.current.refresh())
    await waitFor(() => expect(result.current.loadError).toBe(true))
    act(() => result.current.retryAction())
    await waitFor(() => expect(result.current.queue?.id).toBe(12))
    expect(result.current.actionError).toBeNull()
    expect(smartReviewApi.refreshSmartReview).toHaveBeenCalledOnce()
  })

  it('does not count a removed item when a full acknowledgement arrives late', async () => {
    const client = new QueryClient()
    const queue = {id: 1, total_count: 1, completed_count: 0, items: [{id: 102, is_completed: false}]} as StudyQueue
    client.setQueryData(queryKeys.smartReview, queue)
    vi.mocked(smartReviewApi.completeSmartReviewItem).mockResolvedValueOnce({...queue, total_count: 2, completed_count: 1,
      items: [...queue.items, {id: 101, is_completed: true, completed_at: '2026-11-11T20:00:00Z'}]} as StudyQueue)
    const {result} = renderHook(() => useSmartReview(false), {wrapper: wrapper(client)})
    await act(async () => {await result.current.completeItemAsync(101)})
    expect(client.getQueryData(queryKeys.smartReview)).toEqual(queue)
  })

  it('allows just one New set request at a time, including rapid repeated clicks', async () => {
    const client = new QueryClient()
    const queue = {id: 10, items: [], completed_count: 0} as unknown as StudyQueue
    client.setQueryData(queryKeys.smartReview, queue)
    vi.mocked(smartReviewApi.refreshSmartReview).mockResolvedValue({...queue, id: 11})
    const {result} = renderHook(() => useSmartReview(false), {wrapper: wrapper(client)})
    act(() => { result.current.refresh(); result.current.refresh() })
    await waitFor(() => expect(result.current.queue?.id).toBe(11))
    expect(smartReviewApi.refreshSmartReview).toHaveBeenCalledOnce()
  })

  it('does not repopulate a cleared cache with a late full completion', async () => {
    const client = new QueryClient()
    const queue = {id: 10, items: [], completed_count: 0} as unknown as StudyQueue
    client.setQueryData(queryKeys.smartReview, queue)
    vi.mocked(smartReviewApi.completeSmartReviewItem).mockImplementationOnce(async () => {
      client.clear()
      return queue
    })
    const {result} = renderHook(() => useSmartReview(false), {wrapper: wrapper(client)})
    await act(async () => {await result.current.completeItemAsync(101)})
    expect(client.getQueryData(queryKeys.smartReview)).toBeUndefined()
  })

  it('refetches the queue when refreshing fails', async () => {
    const queryClient = new QueryClient({
      defaultOptions: {queries: {retry: false}, mutations: {retry: false}},
    })
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')
    vi.mocked(smartReviewApi.refreshSmartReview).mockRejectedValueOnce(new Error('backend unavailable'))

    const {result} = renderHook(() => useSmartReview(), {wrapper: wrapper(queryClient)})

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    act(() => {
      result.current.refresh()
    })

    await waitFor(() => {
      expect(smartReviewApi.refreshSmartReview).toHaveBeenCalledTimes(1)
    })
    expect(invalidateSpy).toHaveBeenCalledWith({queryKey: queryKeys.smartReview})
    expect(result.current.actionError).toContain('new word mix')
    vi.mocked(smartReviewApi.refreshSmartReview).mockResolvedValueOnce(result.current.queue!)
    act(() => result.current.retryAction())
    await waitFor(() => expect(smartReviewApi.refreshSmartReview).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(result.current.actionError).toBeNull())
  })
})
