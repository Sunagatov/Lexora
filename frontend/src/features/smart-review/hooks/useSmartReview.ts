import {useState} from 'react'
import {useIsMutating, useMutation, useQuery, useQueryClient} from '@tanstack/react-query'
import {type ReviewCompletion, fetchSmartReview, completeSmartReviewItem, refreshSmartReview} from '@/features/smart-review/api/smartReviewApi'
import {queryKeys} from '@/app/queryKeys'
import type {StudyQueue} from '@/features/smart-review/types/studyQueueTypes'
import {isUncertainWriteError} from '@/shared/api/apiError'

const refreshKey = ['refresh-smart-review']
const completionKey = ['complete-smart-review']

// Both compact server receipts and full saved-library responses acknowledge
// progress only. Never bring back a removed word, cache, or superseded mix.
function mergeCompletion(current: StudyQueue | undefined, result: ReviewCompletion | StudyQueue) {
  const queueId = 'queue_id' in result ? result.queue_id : result.id
  if (!current || current.id !== queueId) return
  if ('queue_id' in result && !current.items.some(item => item.id === result.item_id)) return
  const completed = 'queue_id' in result
    ? new Map([[result.item_id, result.completed_at]])
    : new Map(result.items.filter(item => item.is_completed).map(item => [item.id, item.completed_at]))
  const items = current.items.map(item => {
    const at = completed.get(item.id)
    return at !== undefined && !item.is_completed ? {...item, is_completed: true, completed_at: at} : item
  })
  // A saved-library acknowledgement may still include a card now in Trash.
  const reported = 'items' in result && result.total_count !== current.total_count
    ? items.filter(item => item.is_completed).length
    : result.completed_count
  const count = Math.min(current.total_count, Math.max(current.completed_count, reported))
  return {...current, completed_count: count, items}
}

export function useSmartReview(enabled = true) {
  const queryClient = useQueryClient()
  const [failures, setFailures] = useState<{itemId: number; queueId: number | undefined}[]>([])
  const [failedRefresh, setFailedRefresh] = useState<{queueId?: number} | null>(null)
  const isCompleting = useIsMutating({mutationKey: completionKey}) > 0
  const refreshing = useIsMutating({mutationKey: refreshKey}) > 0

  const query = useQuery({queryKey: queryKeys.smartReview, queryFn: ({signal}) => fetchSmartReview(signal), enabled, staleTime: 60_000,
    refetchOnWindowFocus: false})
  // A lost response is not proof of a lost write: refetch can acknowledge it.
  const refreshFailed = failedRefresh !== null && failedRefresh.queueId === query.data?.id
  const failedItems = failures.filter(failure => failure.queueId === query.data?.id
    && query.data?.items.some(item => item.id === failure.itemId && !item.is_completed))
    .map(failure => failure.itemId)

  const completeMutation = useMutation({
    mutationKey: completionKey,
    mutationFn: completeSmartReviewItem,
    // Completion is idempotent; ratings are not blindly retried.
    retry: (count, error) => count < 2 && isUncertainWriteError(error),
    retryDelay: attempt => 500 * (attempt + 1),
    onMutate: async () => {
      await queryClient.cancelQueries({queryKey: queryKeys.smartReview})
      return {queueId: queryClient.getQueryData<StudyQueue>(queryKeys.smartReview)?.id}
    },
    onSuccess: (result, itemId) => {
      const queueId = 'queue_id' in result ? result.queue_id : result.id
      setFailures(current => current.filter(failure => failure.queueId !== queueId || failure.itemId !== itemId))
      queryClient.setQueryData<StudyQueue>(queryKeys.smartReview, current => mergeCompletion(current, result))
      void queryClient.invalidateQueries({queryKey: queryKeys.stats})
    },
    onError: (_error, itemId, context) => {
      setFailures(current => current.some(failure => failure.itemId === itemId && failure.queueId === context?.queueId)
        ? current : [...current, {itemId, queueId: context?.queueId}])
      void queryClient.invalidateQueries({queryKey: queryKeys.smartReview})
    },
  })

  const refreshMutation = useMutation({
    mutationKey: refreshKey,
    mutationFn: refreshSmartReview,
    onMutate: async () => {
      setFailedRefresh(null)
      const previous = queryClient.getQueryData<StudyQueue>(queryKeys.smartReview)
      await queryClient.cancelQueries({queryKey: queryKeys.smartReview})
      return {queueId: previous?.id}
    },
    onSuccess: (newQueue, _, context) => {
      setFailures([])
      queryClient.setQueryData<StudyQueue>(queryKeys.smartReview, current =>
        current?.id === context.queueId ? newQueue : undefined)
      void queryClient.invalidateQueries({queryKey: queryKeys.stats})
    },
    onError: (_error, _, context) => {
      setFailedRefresh({queueId: context?.queueId})
      void queryClient.invalidateQueries({queryKey: queryKeys.smartReview})
    },
  })

  function refresh() {
    // A second POST would discard the first set. Check synchronously, before
    // React has had a chance to disable the button.
    if (queryClient.isMutating({mutationKey: refreshKey})) return
    if (refreshFailed && (query.isFetching || query.isError)) {
      if (!query.isFetching) void query.refetch()
      return
    }
    refreshMutation.mutate()
  }

  return {
    queue: query.data ?? null,
    isLoading: query.isLoading,
    loadError: query.isError,
    retry: () => { void query.refetch() },
    actionError: failedItems.length
      ? `Your word level was saved, but review progress could not be saved for ${failedItems.length} ${failedItems.length === 1 ? 'word' : 'words'}.`
      : refreshFailed ? 'Could not confirm the new word mix. Please try again.' : null,
    retryAction: () => {
      for (const itemId of failedItems) completeMutation.mutate(itemId)
      if (!failedItems.length && refreshFailed) refresh()
    },
    isCompleting,
    completeItem: completeMutation.mutate,
    completeItemAsync: completeMutation.mutateAsync,
    refresh,
    isRefreshing: refreshing || (refreshFailed && query.isFetching),
  }
}
