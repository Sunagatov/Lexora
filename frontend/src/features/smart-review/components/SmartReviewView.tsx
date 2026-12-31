import {DailyPractice} from '@/features/stats/components/DailyPractice'
function SmartReviewSkeleton() {
  return (
    <>
      <div className="sticky-controls">
        <div className="smart-review-header">
          <div className="smart-review-header-left">
            <div className="sk" style={{height: 14, width: 120, borderRadius: 4}} />
            <div className="sk" style={{height: 6, width: 140, borderRadius: 999}} />
            <div className="sk" style={{height: 12, width: 36, borderRadius: 4}} />
          </div>
          <div className="sk" style={{height: 26, width: 64, borderRadius: 8}} />
        </div>
      </div>
      <div className="main-inner">
        <div className="sk-rows">
          {Array.from({length: 8}, (_, i) => (
            <div key={i} className="sk-row">
              <div className="sk" style={{height: 14}} />
              <div className="sk" style={{height: 13, width: '65%'}} />
              <div className="sk" style={{height: 24, borderRadius: 20}} />
            </div>
          ))}
        </div>
      </div>
    </>
  )
}

import {useEffect, useMemo, useState, useSyncExternalStore} from 'react'
import {useNavigate} from 'react-router-dom'
import type {StudyQueue} from '@/features/smart-review/types/studyQueueTypes'
import type {WordKnowledgeLevel} from '@/features/words/types/wordTypes'
import {routes} from '@/app/routes'
import {useSmartReview} from '@/features/smart-review/hooks/useSmartReview'
import {useWordUpdate} from '@/features/words/hooks/useWordUpdate'
import {useWordFilter} from '@/features/words/hooks/useWordFilter'
import {WordCollectionView} from '@/features/words/components/WordCollectionView'
import {WordDetailPanel} from '@/features/words/components/WordDetailPanel'
import {useIsMobile} from '@/shared/hooks/useIsMobile'
import {EmptyState} from '@/shared/components/EmptyState'
import {Breadcrumb} from '@/shared/components/Breadcrumb'
import {preferencesSnapshot, subscribePreferences} from '@/features/preferences/api'
import {useWordMixView} from '@/features/preferences/useWordMixView'
import type {Topic} from '@/features/topics/types/topicTypes'
import {SwipeReview} from './SwipeReview'
import {languagePreferences} from '@/features/languages/api'

type Props = {queue: StudyQueue | null; isLoading: boolean; topics?: Topic[]}

export function SmartReviewView({queue, isLoading, topics = []}: Props) {
  const navigate = useNavigate()
  const review = useSmartReview(false)
  const {completeItem, refresh, isRefreshing} = review
  const preferences = useSyncExternalStore(subscribePreferences, preferencesSnapshot)
  const settingsSaving = navigator.onLine && preferences.status === 'saving'
  const [preferredView, selectView] = useWordMixView()
  const [practiceEnded, setPracticeEnded] = useState(false)
  useEffect(() => {
    if (preferredView !== 'practice') setPracticeEnded(false)
  }, [preferredView])
  const view = preferredView === 'practice' && practiceEnded ? 'list' : preferredView
  const [failedLevel, setFailedLevel] = useState<{wordId: number; level: WordKnowledgeLevel} | null>(null)
  const words = useMemo(() => view === 'list' ? (queue?.items ?? []).map(item => item.word) : [], [queue?.items, view])
  const defaultPageSize = preferences.values.page_size
  const isMobile = useIsMobile()
  const [panelWordId, setPanelWordId] = useState<number | null>(null)
  const queueId = queue?.id ?? null

  useEffect(() => { setPanelWordId(null); setFailedLevel(null) }, [queueId])

  const filter = useWordFilter(words, {collectionId: queueId, defaultPageSize, isLoading, topics, syncUrl: view === 'list'})
  useEffect(() => {
    if (panelWordId !== null && !filter.pageWords.some(word => word.id === panelWordId)) {
      setPanelWordId(null)
    }
  }, [panelWordId, filter.pageWords])
  const update = useWordUpdate(filter.freezeOrder, 'smart_review')
  const savingReview = review.isCompleting || !!update.pendingWordIds?.size

  async function handleUpdate(wordId: number, level: WordKnowledgeLevel) {
    setFailedLevel(null)
    try {
      await update.updateLevelAsync(wordId, level)
    } catch {
      setFailedLevel({wordId, level})
      return
    }
    if (queue) {
      const item = queue.items.find((i) => i.word_id === wordId)
      if (item && !item.is_completed) completeItem(item.id)
    }
  }

  if (view === 'practice') return <DailyPractice onClose={() => setPracticeEnded(true)} />
  if (isLoading) return <SmartReviewSkeleton />
  if (!queue) {
    return (
      <div className="main-inner">
        <EmptyState
          icon="✨"
          title="Daily Word Mix unavailable"
          description={review.loadError ? 'Could not load your word mix. Please try again.' : 'No word mix is available yet. Generate a new set to start reviewing.'}
          variant={review.loadError ? 'error' : 'info'}
          actions={[
            {label: review.loadError ? 'Retry' : 'Generate new set', onClick: review.loadError ? review.retry : () => refresh()},
            {label: 'Back Home', onClick: () => navigate(routes.home), variant: 'secondary'},
          ]}
        />
      </div>
    )
  }

  const splitClassName = `word-collection-split smart-review-word-content${isRefreshing ? ' is-loading' : ''}${panelWordId && !isMobile ? ' has-panel' : ''}`

  return (
    <div className="study-topic-panel">
      {view === 'swipe' && <div className="mix-view-bar"><h1>Daily Word Mix</h1></div>}
      {view === 'swipe' ? <SwipeReview key={`${languagePreferences().language}:${queue.id}:${queue.generated_at}`} queue={queue} onBackToList={() => selectView('list')} /> : <>
      {failedLevel && <div role="alert" className="wp-save-error">
        Failed to save word level. Please try again.
        <button type="button" className="btn btn-ghost" onClick={() => handleUpdate(failedLevel.wordId, failedLevel.level)}>Retry</button>
      </div>}
      {review.actionError && <div role="alert" className="wp-save-error">
        {review.actionError}
        <button type="button" className="btn btn-ghost" disabled={isRefreshing || savingReview} onClick={review.retryAction}>Retry</button>
      </div>}
      <div className={splitClassName}>
        <WordCollectionView
          collectionTitle="Daily Word Mix"
          collectionBreadcrumb={<Breadcrumb items={[
            {label: 'All words', onClick: () => navigate(routes.home)},
            {label: 'Daily Word Mix', isActive: true},
          ]} />}
          collectionAction={<button type="button" className="btn btn-ghost toolbar-mix-refresh" onClick={() => refresh()} disabled={isRefreshing || settingsSaving || savingReview} aria-label="New set" aria-busy={isRefreshing}
            title={settingsSaving || savingReview ? 'Waiting for changes to finish saving' : 'Create a new word mix'}>
            <span aria-hidden="true">↻</span> {isRefreshing ? 'Creating…' : 'New set'}
          </button>}
          progressLabel="Daily Word Mix knowledge"
          wordSearch={filter.wordSearch} setWordSearch={filter.setWordSearch}
          sortBy={filter.sortBy} setSortBy={filter.setSortBy}
          thenSortBy={filter.thenSortBy} setThenSortBy={filter.setThenSortBy}
          topicFilter={filter.topicFilter} setTopicFilter={filter.setTopicFilter} topics={topics}
          onLearningSort={filter.setLearningSort}
          levelFilter={filter.levelFilter} setLevelFilter={filter.setLevelFilter}
          posFilter={filter.posFilter} setPosFilter={filter.setPosFilter}
          cefrFilter={filter.cefrFilter} setCefrFilter={filter.setCefrFilter}
          completeness={filter.completeness} setCompleteness={filter.setCompleteness}
          onReset={filter.resetFilters}
          totalWordsOverall={words.length} topicTotalCount={words.length}
          filteredCount={filter.filteredWords.length}
          pageStart={filter.pageStart} pageEnd={filter.pageEnd}
          levelSummary={filter.levelSummary}
          pageWords={filter.pageWords} navigationWords={filter.filteredWords} page={filter.page} totalPages={filter.totalPages}
          pageSize={filter.pageSize} setPageSize={filter.setPageSize} setPage={filter.setPage}
          pendingWordId={update.pendingWordId} pendingWordIds={update.pendingWordIds} onUpdate={handleUpdate} reviewMode
          onWordSelect={isMobile ? undefined : setPanelWordId}
          selectedWordId={panelWordId}
        />
        {panelWordId !== null && !isMobile && (
          <WordDetailPanel
            wordId={panelWordId}
            words={filter.pageWords}
            wordList={{ids: filter.filteredWords.map(word => word.id), offset: 0, total: filter.filteredWords.length}}
            onClose={() => setPanelWordId(null)}
            onNavigate={setPanelWordId}
          />
        )}
      </div>
      </>}
    </div>
  )
}
