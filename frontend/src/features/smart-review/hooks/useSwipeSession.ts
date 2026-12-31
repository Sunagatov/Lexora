import {useEffect, useMemo, useRef, useState} from 'react'
import type {StudyQueue} from '../types/studyQueueTypes'
import {loadSwipeSession, reconcileSwipeSession, saveSwipeSession, type SwipeRating, type SwipeSession} from '../model/swipeSession'
import {useSmartReview} from './useSmartReview'
import {useWordUpdate} from '@/features/words/hooks/useWordUpdate'

export function useSwipeSession(queue: StudyQueue, language: string) {
  const [session, setSession] = useState(() => loadSwipeSession(queue, language))
  const lastWritten = useRef<SwipeSession | null>(null)
  const lock = useRef(false)
  const [busy, setBusy] = useState(false)
  const [failedRating, setFailedRating] = useState<SwipeRating | null>(null)
  const update = useWordUpdate(() => {}, 'smart_review')
  const review = useSmartReview(false)
  const items = useMemo(() => new Map(queue.items.map(item => [item.id, item])), [queue.items])
  const item = items.get(session.order[session.cursor])
  // Saved mixes can lose cards without changing queue ID. A refetch can
  // also confirm a completion whose response was lost while this view stayed open.
  if (!busy && ((session.pending && item?.is_completed) || session.order.some(id => !items.has(id)))) {
    setSession(reconcileSwipeSession(queue, session))
    if (!item || item.is_completed) setFailedRating(null)
  }
  // Preview the next word while saving. Progress only advances durably once
  // both writes succeed, so a failure returns to the word that needs retry.
  const nextItem = busy ? items.get(session.order[session.cursor + 1]) : undefined

  function change(next: SwipeSession) {
    // Write before awaiting completion, even if navigation unmounts this view.
    lastWritten.current = next
    saveSwipeSession(next, language)
    setSession(next)
  }
  useEffect(() => {
    // Initial load and reconciliation can also repair saved navigation.
    if (lastWritten.current !== session) saveSwipeSession(session, language)
  }, [session, language])

  async function rate(level: SwipeRating) {
    if (!item || lock.current) return
    lock.current = true
    setBusy(true)
    setFailedRating(null)
    try {
      // A saved rating with failed queue completion only needs the second request retried.
      const pending = session.pending
      if (!pending || pending.id !== item.id || pending.level !== level) {
        await update.updateLevelAsync(item.word_id, level)
        change({...session, pending: {id: item.id, level}})
      }
      if (!item.is_completed) await review.completeItemAsync(item.id)
      change({...session, pending: null, cursor: session.cursor + 1,
        decisions: {...session.decisions, [item.id]: level}})
    } catch {
      setFailedRating(level)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  function navigate(cursor: number) {
    if (lock.current || session.pending) return
    setFailedRating(null)
    change({...session, cursor: Math.max(0, Math.min(cursor, session.order.length))})
  }
  function skip() {
    if (!item || lock.current || session.pending) return
    setFailedRating(null)
    change({...session, cursor: session.cursor + 1, decisions: {...session.decisions, [item.id]: 'skip'}})
  }
  function revisit(ids: number[]) {
    if (!ids.length || lock.current || session.pending) return
    change({...session, order: ids, cursor: 0})
  }
  const error = !failedRating ? '' : session.pending
    ? 'Your rating is saved. Review progress could not be saved. Retry to continue.'
    : 'Could not save your rating. Your card has not moved. Please retry.'
  return {session, item, nextItem, busy, error, rate, skip, navigate, revisit,
    retry: () => {
      const level = session.pending?.level ?? failedRating
      if (level) void rate(level)
    },
    blocked: busy || !!session.pending,
    hasRecovery: !!session.pending,
  }
}
