import {request} from '@/shared/api/http'
import type {StudyQueue} from '@/features/smart-review/types/studyQueueTypes'

export type ReviewCompletion = {queue_id: number; item_id: number; completed_count: number; completed_at: string | null}

export function fetchSmartReview(signal: AbortSignal) {
  return request<StudyQueue>('/api/smart-review', {signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)])})
}

export function completeSmartReviewItem(itemId: number) {
  return request<ReviewCompletion | StudyQueue>(`/api/smart-review/items/${itemId}/complete?compact=true`, {
    method: 'POST', signal: AbortSignal.timeout(12_000),
  })
}

export function refreshSmartReview() {
  return request<StudyQueue>('/api/smart-review/refresh', {method: 'POST', signal: AbortSignal.timeout(20_000)})
}
