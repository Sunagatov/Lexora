function WordTableSkeleton() {
  return (
    <div className="sk-rows">
      {Array.from({length: 8}, (_, i) => (
        <div key={i} className="sk-row">
          <div className="sk" style={{height: 14}} />
          <div className="sk" style={{height: 13, width: '65%'}} />
          <div className="sk" style={{height: 24, borderRadius: 20}} />
        </div>
      ))}
    </div>
  )
}

import {useLayoutEffect, useRef, type ReactNode} from 'react'
import type {Word, WordKnowledgeLevel} from '@/features/words/types/wordTypes'
import type {SortOption, CefrLevel, PosValue, CompletenessFilter, KnowledgeFilter, Selection} from '@/features/words/model/wordDomain'
import type {Topic} from '@/features/topics/types/topicTypes'
import type {WordListParams} from '@/features/words/api/wordsApi'
import {WordCollectionToolbar} from '@/features/words/components/WordCollectionToolbar'
import type {AppLayoutOutletContext} from '@/app/layout/AppLayout'
import {WordPagination} from '@/features/words/components/WordPagination'
import {WordTable} from '@/features/words/components/WordTable'
import {WordCardList} from '@/features/words/components/WordCardList'
import {DictionaryWordList} from '@/features/words/components/DictionaryWordList'
import {useWordListDisclosure} from '@/features/words/hooks/useWordListDisclosure'
import {useWordListScrollRestore} from '@/features/words/hooks/useWordListNavigation'
import {useIsMobile} from '@/shared/hooks/useIsMobile'

type Props = {
  collectionTitle?: string
  headingSlot?: AppLayoutOutletContext['collectionHeadingSlot']
  collectionBreadcrumb?: ReactNode
  collectionAction?: ReactNode
  wordSearch: string; setWordSearch: (v: string) => void
  sortBy: SortOption; setSortBy: (v: SortOption) => void
  levelFilter: KnowledgeFilter; setLevelFilter: (v: KnowledgeFilter) => void
  posFilter: Selection<PosValue>; setPosFilter: (v: Selection<PosValue>) => void
  cefrFilter: Selection<CefrLevel>; setCefrFilter: (v: Selection<CefrLevel>) => void
  thenSortBy?: SortOption | null; setThenSortBy?: (v: SortOption | null) => void
  topicFilter?: number[]; setTopicFilter?: (v: number[]) => void
  topics?: Topic[]
  onLearningSort?: () => void
  completeness: CompletenessFilter; setCompleteness: (v: CompletenessFilter) => void
  onReset: () => void
  totalWordsOverall: number; topicTotalCount: number; filteredCount: number
  pageStart: number; pageEnd: number
  levelSummary: Record<WordKnowledgeLevel, number>
  progressLabel?: string
  progressCount?: number
  progressReady?: boolean
  pageWords: Word[]
  navigationWords?: Word[]
  navigationQuery?: WordListParams
  navigationIds?: number[] | null
  page: number; totalPages: number
  pageSize: number; setPageSize: (n: number) => void
  setPage: (p: number) => void
  pendingWordId: number | null
  pendingWordIds?: ReadonlySet<number>
  onUpdate: (wordId: number, level: WordKnowledgeLevel) => void
  reviewMode?: boolean
  dictionaryRows?: boolean
  fromTopicSlug?: string
  isLoading?: boolean
  emptyMessage?: string
  onWordSelect?: (id: number) => void
  selectedWordId?: number | null
}

export function WordCollectionView({
  collectionTitle, headingSlot, collectionBreadcrumb, collectionAction,
  wordSearch, setWordSearch, sortBy, setSortBy, levelFilter, setLevelFilter,
  posFilter, setPosFilter, cefrFilter, setCefrFilter, completeness, setCompleteness,
  onReset, totalWordsOverall, topicTotalCount, filteredCount,
  pageStart, pageEnd, levelSummary, progressLabel, progressCount, progressReady,
  thenSortBy, setThenSortBy, topicFilter, setTopicFilter, topics, onLearningSort,
  pageWords, navigationWords, navigationQuery, navigationIds, page, totalPages, pageSize, setPageSize, setPage,
  pendingWordId, pendingWordIds, onUpdate, fromTopicSlug, reviewMode, dictionaryRows = false,
  isLoading = false,
  emptyMessage = 'No words match the current filters.',
  onWordSelect, selectedWordId,
}: Props) {
  useWordListScrollRestore(isLoading)
  const mobile = useIsMobile()
  const {expandedWordId, toggleExpanded} = useWordListDisclosure(pageWords, isLoading, dictionaryRows)
  const filterKey = JSON.stringify([wordSearch, sortBy, thenSortBy, levelFilter, posFilter, cefrFilter, topicFilter, completeness])
  const scrollRef = useRef<HTMLDivElement>(null)
  const viewKey = JSON.stringify([filterKey, page, pageSize])
  const previousViewKey = useRef(viewKey)
  const resetScroll = useRef(false)
  useLayoutEffect(() => {
    if (previousViewKey.current !== viewKey) {
      resetScroll.current = true
      previousViewKey.current = viewKey
    }
    // Placeholder rows and scroll anchoring can move the viewport again after
    // a click-time scroll. Reset the actual container once the new rows commit.
    if (resetScroll.current && !isLoading && scrollRef.current) {
      scrollRef.current.scrollTop = 0
      resetScroll.current = false
    }
  }, [viewKey, isLoading])
  const wordList = {
    ids: navigationIds ?? (navigationWords ?? pageWords).map(word => word.id),
    offset: navigationIds || navigationWords ? 0 : Math.max(0, pageStart - 1),
    total: navigationIds?.length ?? filteredCount,
    query: navigationQuery,
  }
  function handlePage(p: number) {
    setPage(p)
  }
  function handlePageSize(size: number) {
    setPageSize(size)
  }

  return (
    <div className="word-collection-layout">
      <div className={`sticky-controls${headingSlot ? ' sticky-controls-compact' : ''}`}>
        <WordCollectionToolbar
          collectionTitle={collectionTitle} headingSlot={headingSlot} collectionBreadcrumb={collectionBreadcrumb} collectionAction={collectionAction}
          wordSearch={wordSearch} setWordSearch={setWordSearch}
          sortBy={sortBy} setSortBy={setSortBy}
          levelFilter={levelFilter} setLevelFilter={setLevelFilter}
          posFilter={posFilter} setPosFilter={setPosFilter}
          cefrFilter={cefrFilter} setCefrFilter={setCefrFilter}
          completeness={completeness} setCompleteness={setCompleteness}
          onReset={onReset}
          totalWordsOverall={totalWordsOverall} topicTotalCount={topicTotalCount}
          filteredCount={filteredCount} pageStart={pageStart} pageEnd={pageEnd}
          levelSummary={levelSummary}
          progressLabel={progressLabel}
          progressCount={progressCount}
          progressReady={progressReady}
          thenSortBy={thenSortBy} setThenSortBy={setThenSortBy}
          topicFilter={topicFilter} setTopicFilter={setTopicFilter} topics={topics}
          onLearningSort={onLearningSort}
        />
      </div>
      <div ref={scrollRef} className="word-collection-scroll">
        <div className="main-inner">
          {isLoading && pageWords.length === 0 ? (
            <WordTableSkeleton />
          ) : pageWords.length === 0 ? (
            <div className="empty-state word-collection-empty-state">{emptyMessage}</div>
          ) : (
            <>
              {mobile
                ? dictionaryRows
                  ? <DictionaryWordList words={pageWords} wordList={wordList} expandedWordId={expandedWordId}
                    onToggleExpanded={toggleExpanded} pendingWordIds={pendingWordIds ?? (pendingWordId === null ? undefined : new Set([pendingWordId]))} onUpdate={onUpdate} />
                  : <WordCardList words={pageWords} wordList={wordList} pendingWordId={pendingWordId} pendingWordIds={pendingWordIds} fromTopicSlug={fromTopicSlug} onUpdate={onUpdate} reviewMode={reviewMode} />
                : <WordTable words={pageWords} wordList={wordList} pendingWordId={pendingWordId} pendingWordIds={pendingWordIds} fromTopicSlug={fromTopicSlug} onUpdate={onUpdate} onWordSelect={onWordSelect} selectedWordId={selectedWordId} />}
            </>
          )}
        </div>
      </div>

      {filteredCount > 0 && (
        <div className="pagination-bar">
          <WordPagination
            page={page} totalPages={totalPages}
            pageSize={pageSize} onPageSize={handlePageSize}
            onPage={handlePage}
          />
        </div>
      )}
    </div>
  )
}
