import {useEffect} from 'react'
import {useLocation, useNavigate} from 'react-router-dom'
import type {Word} from '@/features/words/types/wordTypes'

/** Shared by both All Words entry points; other collections opt out. */
export function useWordListDisclosure(words: Word[], loading: boolean, enabled = true) {
  const location = useLocation()
  const navigate = useNavigate()
  const expandedWordId = (location.state as {wordListExpandedId?: number | null} | null)?.wordListExpandedId ?? null
  function toggleExpanded(wordId: number) {
    navigate({pathname: location.pathname, search: location.search}, {
      replace: true, preventScrollReset: true,
      state: {...location.state, wordListExpandedId: expandedWordId === wordId ? null : wordId,
        wordListScrollTop: undefined},
    })
  }
  useEffect(() => {
    if (enabled && !loading && expandedWordId !== null && !words.some(word => word.id === expandedWordId)) {
      navigate({pathname: location.pathname, search: location.search}, {
        replace: true, preventScrollReset: true,
        state: {...location.state, wordListExpandedId: null, wordListScrollTop: undefined},
      })
    }
  }, [enabled, loading, words, expandedWordId, location, navigate])
  return {expandedWordId, toggleExpanded}
}
