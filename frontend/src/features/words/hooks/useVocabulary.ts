import {useEffect, useState} from 'react'
import {keepPreviousData, useQuery} from '@tanstack/react-query'
import {queryKeys} from '@/app/queryKeys'
import {fetchWordList, fetchWordKnowledgeSummary, type WordSummaryParams} from '@/features/words/api/wordsApi'
import {useWordFilterControls} from '@/features/words/hooks/useWordFilterControls'

export function useVocabulary(favoritesOnly = false) {
  const [lastTotalPages, setLastTotalPages] = useState(1)
  const controls = useWordFilterControls()
  const {wordSearch, levelFilter, posFilter, cefrFilter, topicFilter, sortBy, thenSortBy, completeness, page, pageSize, setPage} = controls
  const listParams = {
    favoritesOnly,
    search: wordSearch || undefined, level: levelFilter === 'all' ? undefined : levelFilter,
    pos: posFilter ?? undefined, cefr: cefrFilter ?? undefined, topicIds: topicFilter.length ? topicFilter : undefined,
    completeness: completeness === 'all' ? undefined : completeness,
    sort: sortBy, thenSort: thenSortBy, page, pageSize,
    includeSequence: true,
  }
  const wordsQuery = useQuery({
    queryKey: [...queryKeys.wordList, listParams], queryFn: ({signal}) => fetchWordList(listParams, {signal}),
    placeholderData: keepPreviousData,
    // Keep the current review page stable when returning from a word or another tab.
    // New controls/pages use a new key and fetch the current server ordering.
    refetchOnMount: favoritesOnly ? 'always' : false, refetchOnWindowFocus: false, refetchOnReconnect: false,
  })
  const summaryParams: WordSummaryParams = {
    favoritesOnly,
    search: listParams.search,
    level: listParams.level,
    pos: listParams.pos,
    cefr: listParams.cefr,
    topicIds: listParams.topicIds,
    completeness: listParams.completeness,
  }
  const summaryQuery = useQuery({queryKey: [...queryKeys.wordSummary, summaryParams], queryFn: ({signal}) => fetchWordKnowledgeSummary(summaryParams, {signal})})
  const totalPages = Math.max(1, wordsQuery.data?.total_pages ?? lastTotalPages)
  useEffect(() => {
    if (wordsQuery.isSuccess && !wordsQuery.isPlaceholderData) setLastTotalPages(totalPages)
  }, [wordsQuery.isSuccess, wordsQuery.isPlaceholderData, totalPages])
  useEffect(() => {
    if (wordsQuery.isSuccess && !wordsQuery.isPlaceholderData && page > totalPages) setPage(totalPages)
  }, [wordsQuery.isSuccess, wordsQuery.isPlaceholderData, page, totalPages, setPage])
  return {...controls, listParams, wordsQuery, summaryQuery, totalPages}
}
