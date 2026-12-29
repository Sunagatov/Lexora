import {useLayoutEffect, useRef} from 'react'
import type {MouseEvent} from 'react'
import {useLocation, useNavigate} from 'react-router-dom'
import {routes} from '@/app/routes'
import type {WordListParams} from '@/features/words/api/wordsApi'

export type WordListContext = {
  ids: number[]
  offset: number
  total: number
  query?: WordListParams
}

export type WordLocationState = {
  fromTopicSlug?: string
  returnTo?: {pathname: string; search: string; scrollTop?: number; expandedWordId?: number}
  wordList?: WordListContext
}

function listScrollElement() {
  return document.querySelector('.word-collection-scroll, .all-words-page') ?? document.scrollingElement
}

export function useWordListNavigation(fromTopicSlug?: string, wordList?: WordListContext) {
  const location = useLocation()
  const navigate = useNavigate()
  const expandedWordId = (location.state as {wordListExpandedId?: number} | null)?.wordListExpandedId
  const returnTo = {pathname: location.pathname, search: location.search,
    ...(typeof expandedWordId === 'number' ? {expandedWordId} : {})}
  const state: WordLocationState = {
    fromTopicSlug,
    returnTo,
    wordList,
  }

  function openWord(event: MouseEvent<HTMLElement>, wordId: number, editing = false) {
    // Preserve normal open-in-new-tab and modified-link behavior.
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    const scrollTop = listScrollElement()?.scrollTop ?? 0
    // Save this entry as well as the detail's return context: browser Back and
    // the word page's Back control must both restore the same disclosure.
    if (returnTo.expandedWordId !== undefined) {
      navigate({pathname: location.pathname, search: location.search}, {
        replace: true, preventScrollReset: true,
        state: {...location.state, wordListScrollTop: scrollTop},
      })
    }
    navigate(editing ? routes.editWord(wordId) : routes.word(wordId), {
      state: {...state, returnTo: {...returnTo, scrollTop}},
    })
  }

  return {state, openWord}
}

export function wordListReturnState(returnTo: WordLocationState['returnTo']) {
  return {wordListScrollTop: returnTo?.scrollTop,
    ...(returnTo?.expandedWordId !== undefined ? {wordListExpandedId: returnTo.expandedWordId} : {})}
}

export function useWordListScroll(viewKey: string, isLoading: boolean) {
  const location = useLocation()
  const container = useRef<HTMLDivElement>(null)
  const previousView = useRef(viewKey)
  const restoredKey = useRef<string | null>(null)
  const scrollTop = (location.state as {wordListScrollTop?: number} | null)?.wordListScrollTop
  useLayoutEffect(() => {
    // Wait for real rows. Placeholder content and scroll anchoring can undo
    // a reset performed when the user clicks Next.
    const element = container.current
    if (!element || isLoading) return
    if (scrollTop !== undefined && restoredKey.current !== location.key) {
      element.scrollTop = scrollTop
      restoredKey.current = location.key
    } else if (previousView.current !== viewKey) {
      element.scrollTop = 0
    }
    previousView.current = viewKey
  }, [isLoading, location.key, scrollTop, viewKey])
  return container
}
