import {setVoice} from '@/features/words/model/voice'
import {languageProfile} from '@/features/languages/api'
import {useEffect, useState} from 'react'
import {useNavigate, useLocation, useBlocker} from 'react-router-dom'
import {routes} from '@/app/routes'
import {Breadcrumb} from '@/shared/components/Breadcrumb'
import {ConfirmModal} from '@/shared/ui/ConfirmModal'
import {NotFoundPage} from '@/app/layout/NotFoundPage'
import {usePublicConfig} from '@/shared/config/usePublicConfig'
import {useWordPageState} from '@/features/words/hooks/useWordPageState'
import {WordPageEditForm} from '@/features/words/components/WordPageEditForm'
import {WordPageView} from '@/features/words/components/WordPageView'
import {UnsavedWordDialog} from '@/features/words/components/UnsavedWordDialog'
import {WordPageFooterNav, WordPageHero, WordPageSkeleton} from '@/features/words/components/WordPageChrome'
import type {WordLocationState} from '@/features/words/hooks/useWordListNavigation'
import {wordListReturnState} from '@/features/words/hooks/useWordListNavigation'

export function WordPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const returnTo = (location.state as WordLocationState | null)?.returnTo
  const s = useWordPageState({
    onSaveSuccess: (updated, locationState) => {
      navigate(routes.word(updated.id), {
        replace: true,
        state: locationState,
      })
    },
    onDeleteSuccess: (destinationTopicSlug) => {
      navigate(returnTo ?? (destinationTopicSlug ? routes.topic(destinationTopicSlug) : routes.home), {
        replace: true, state: wordListReturnState(returnTo),
      })
    },
  })
  const publicConfigQuery = usePublicConfig()
  const [isSpeaking, setIsSpeaking] = useState(false)
  // Successful saves and explicit Cancel opt out through the state hook.
  const blocker = useBlocker(s.shouldBlockNavigation)
  const writing = s.savePending || s.deletePending
  useEffect(() => {
    // An already submitted change cannot be discarded by navigating away.
    if (writing && blocker.state === 'blocked') blocker.reset()
  }, [blocker, writing])
  useEffect(() => {
    if (!s.isDirty && !writing) return
    const beforeUnload = (event: BeforeUnloadEvent) => {event.preventDefault(); event.returnValue = ''}
    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [s.isDirty, writing])

  useEffect(() => {
    return () => {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel()
      }
    }
  }, [])

  if (s.isInvalidWordId) return <NotFoundPage />
  if (s.isLoading) return <WordPageSkeleton />
  if (s.loadError) return <div className="word-page"><div className="word-page-inner">
    <button type="button" className="word-page-back-btn" onClick={() => navigate(returnTo ?? routes.home,
      {replace: true, state: wordListReturnState(returnTo)})}>← Back</button>
    <div role="alert" className="wp-save-error">
      Failed to load word. Please try again.
      <button type="button" className="btn btn-ghost" onClick={s.retry}>Retry</button>
    </div>
  </div></div>
  if (!s.word) return <div className="word-page"><div className="word-page-inner">
    <p role="alert">Word not found in this language library.</p>
    <button type="button" className="word-page-back-btn" onClick={() => navigate(routes.home, {replace: true})}>← All words</button>
  </div></div>

  const {word, topics, topic, draft, set, editing} = s
  const hasSpeechSynthesis = typeof window !== 'undefined' && 'speechSynthesis' in window
  const backRoute = topic?.slug
    ? routes.topic(topic.slug)
    : s.fromTopicSlug
      ? routes.topic(s.fromTopicSlug)
      : routes.home
  const trashRetentionDays = publicConfigQuery.data?.trash_retention_days ?? 30

  function handleSpeak() {
    if (!hasSpeechSynthesis || !word.term.trim()) return

    window.speechSynthesis.cancel()

    const utterance = new SpeechSynthesisUtterance(word.term)
    setVoice(utterance, languageProfile(word.language).locale)
    utterance.rate = 0.92
    utterance.onstart = () => setIsSpeaking(true)
    utterance.onend = () => setIsSpeaking(false)
    utterance.onerror = () => setIsSpeaking(false)

    window.speechSynthesis.speak(utterance)
  }

  return (
    <div className={`word-page${editing ? '' : ' word-page-reading'}`}>
      {!writing && blocker.state === 'blocked' && <UnsavedWordDialog
        onDiscard={() => {s.allowNavigation(); blocker.proceed()}} onKeep={() => blocker.reset()} />}
      <WordPageHero
        word={word}
        topicName={topic?.name}
        topicNames={topics.filter(t => word.topic_ids.includes(t.id)).map(t => t.name)}
        breadcrumb={
          <Breadcrumb
            items={[
              {label: 'All words', onClick: () => navigate(routes.home)},
              ...(topic?.name ? [{label: topic.name, onClick: () => navigate(backRoute)}] : []),
              {label: word.term, isActive: true},
            ]}
          />
        }
        editing={editing}
        pending={writing}
        isSpeaking={isSpeaking}
        onBack={() => editing
          ? navigate(routes.word(s.wordId), {replace: true, state: location.state})
          : navigate(returnTo ?? backRoute, {replace: true, state: wordListReturnState(returnTo)})}
        onEdit={() => navigate(routes.editWord(s.wordId), {state: location.state})}
        onSpeak={handleSpeak}
        hasSpeechSynthesis={hasSpeechSynthesis}
      />

      <div className="word-page-inner">
        {!editing && s.navigationLoading && <p role="status">Loading neighbouring words…</p>}
        {!editing && s.navigationError && <div role="alert" className="wp-save-error">
          Could not load neighbouring words. Your current word is still available.
          <button type="button" className="btn btn-ghost" onClick={s.retryNavigation}>Retry</button>
        </div>}
        {!editing && <WordPageView word={word} topics={topics} hideTranslation hidePOS />}

        {s.refreshError && <div role="alert" className="wp-save-error">
          Could not refresh the word or its topics. Your draft is still here.
          <button type="button" className="btn btn-ghost" onClick={s.retry}>Retry</button>
        </div>}
        {editing && draft && (
          <WordPageEditForm
            draft={draft}
            topics={topics}
            saveError={s.saveError}
            savePending={s.savePending}
            enrichPending={s.enrichPending}
            onFieldChange={set}
            onClearError={() => s.setSaveError(null)}
            onDelete={() => s.setConfirming(true)}
            onCancel={() => {
              s.allowNavigation()
              navigate(routes.word(s.wordId), {replace: true, state: location.state})
              s.setSaveError(null)
            }}
            onSave={s.save}
            onEnrich={s.handleEnrich}
          />
        )}
      </div>

      {!editing && (
        <WordPageFooterNav
          currentIndex={s.currentIdx}
          totalWords={s.navigationTotal}
          hasPrev={!!s.prevWordId}
          hasNext={!!s.nextWordId}
          onPrev={() => s.prevWordId && navigate(routes.word(s.prevWordId), {state: s.prevLocationState})}
          onNext={() => s.nextWordId && navigate(routes.word(s.nextWordId), {state: s.nextLocationState})}
        />
      )}

      {s.confirming && (
        <ConfirmModal
          title="Move to Trash?"
          message={`"${word.term}" will be moved to Trash and permanently deleted after ${trashRetentionDays} days.`}
          confirmLabel="Move to Trash"
          danger
          pending={s.deletePending}
          onConfirm={s.handleDelete}
          onCancel={() => s.setConfirming(false)}
        />
      )}
    </div>
  )
}
