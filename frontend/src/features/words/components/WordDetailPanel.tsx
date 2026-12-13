import {setVoice} from '@/features/words/model/voice'
import {languageProfile} from '@/features/languages/api'
import {useCallback, useEffect, useRef, useState} from 'react'
import {Link} from 'react-router-dom'
import {useQuery} from '@tanstack/react-query'
import {fetchWord} from '@/features/words/api/wordsApi'
import {fetchTopics} from '@/features/topics/api/topicsApi'
import {queryKeys} from '@/app/queryKeys'
import {routes} from '@/app/routes'
import {WordPageView} from '@/features/words/components/WordPageView'
import {LEVEL_LABELS, levelClass} from '@/features/words/model/wordDomain'
import {formatIpa, truncate} from '@/features/words/model/wordPresenter'
import type {Word} from '@/features/words/types/wordTypes'
import {SkeletonList} from '@/shared/components/Skeletons'
import {useWordListNavigation, type WordListContext} from '@/features/words/hooks/useWordListNavigation'
import {ApiError} from '@/shared/api/apiError'
import {FavoriteButton} from './FavoriteButton'

const CEFR_HERO_CLASS: Record<string, string> = {
  A1: 'wdp-chip-cefr-a', A2: 'wdp-chip-cefr-a',
  B1: 'wdp-chip-cefr-b1', B2: 'wdp-chip-cefr-b2',
  C1: 'wdp-chip-cefr-c1', C2: 'wdp-chip-cefr-c2',
}

type Props = {
  wordId: number
  words: Word[]
  fromTopicSlug?: string
  wordList?: WordListContext
  onClose: () => void
  onNavigate: (id: number) => void
}

function getMainTranslation(word: Word): string {
  if (word.translation_entries.length) {
    return word.translation_entries.join(' · ')
  }
  return ''
}

export function WordDetailPanel({wordId, words, fromTopicSlug, wordList, onClose, onNavigate}: Props) {
  const navigation = useWordListNavigation(fromTopicSlug, wordList)
  const [isSpeaking, setIsSpeaking] = useState(false)
  const [isClosing, setIsClosing] = useState(false)
  const closeTimer = useRef<number | undefined>(undefined)

  const wordQuery = useQuery({
    queryKey: queryKeys.word(wordId),
    queryFn: () => fetchWord(wordId),
  })
  const topicsQuery = useQuery({
    queryKey: queryKeys.topics,
    queryFn: fetchTopics,
  })

  const word = wordQuery.data
  const topics = topicsQuery.data ?? []
  const wordNotFound = wordQuery.error instanceof ApiError && wordQuery.error.status === 404
  const loadError = (wordQuery.isError && !wordNotFound) || topicsQuery.isError

  const currentIdx = words.findIndex((w) => w.id === wordId)
  const prevWord = currentIdx > 0 ? words[currentIdx - 1] : null
  const nextWord = currentIdx >= 0 && currentIdx < words.length - 1 ? words[currentIdx + 1] : null

  const handleClose = useCallback(() => {
    if (isClosing) return
    setIsClosing(true)
    closeTimer.current = window.setTimeout(onClose, 250)
  }, [isClosing, onClose])

  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
      if (e.target instanceof HTMLElement && e.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), dialog, [role="dialog"]')) return
      if (e.key === 'Escape') handleClose()
      if (e.key === 'ArrowLeft' && prevWord) onNavigate(prevWord.id)
      if (e.key === 'ArrowRight' && nextWord) onNavigate(nextWord.id)
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [handleClose, prevWord, nextWord, onNavigate])

  useEffect(() => {
    setIsSpeaking(false)
    setIsClosing(false)
    return () => {
      window.clearTimeout(closeTimer.current)
      window.speechSynthesis?.cancel()
    }
  }, [wordId])

  function handleSpeak() {
    if (!word?.term.trim()) return
    window.speechSynthesis.cancel()
    const utterance = new SpeechSynthesisUtterance(word.term)
    setVoice(utterance, languageProfile(word.language).locale)
    utterance.rate = 0.92
    utterance.onstart = () => setIsSpeaking(true)
    utterance.onend = () => setIsSpeaking(false)
    utterance.onerror = () => setIsSpeaking(false)
    window.speechSynthesis.speak(utterance)
  }

  const hasSpeechSynthesis = typeof window !== 'undefined' && 'speechSynthesis' in window
  const lc = word ? levelClass(word.knowledge_level) : ''

  return (
    <aside className={`word-detail-panel${isClosing ? ' is-closing' : ''}`} aria-label="Word details">

      {/* ── Topbar ── */}
      <div className="word-detail-panel-topbar">
        <button type="button" className="wdp-icon-btn ripple-btn" onClick={handleClose} aria-label="Close">
          <svg width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
            <line x1="1" y1="1" x2="13" y2="13"/><line x1="13" y1="1" x2="1" y2="13"/>
          </svg>
        </button>

        <div className="wdp-nav">
          <button type="button" className="wdp-nav-btn ripple-btn" disabled={!prevWord}
            onClick={() => prevWord && onNavigate(prevWord.id)} aria-label="Previous">
            <svg width="11" height="11" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
              <polyline points="9,2 4,7 9,12"/>
            </svg>
          </button>
          <span className="wdp-nav-pos">{currentIdx >= 0 ? `${currentIdx + 1} / ${words.length}` : ''}</span>
          <button type="button" className="wdp-nav-btn ripple-btn" disabled={!nextWord}
            onClick={() => nextWord && onNavigate(nextWord.id)} aria-label="Next">
            <svg width="11" height="11" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
              <polyline points="5,2 10,7 5,12"/>
            </svg>
          </button>
        </div>

        <span className="wdp-kbd-hint">esc · ←→</span>

        <div className="wdp-actions">
          {word && <FavoriteButton word={word} />}
          {word && (
            <button type="button" className="wdp-edit-btn ripple-btn"
              onClick={event => navigation.openWord(event, wordId, true)}>
              Edit
            </button>
          )}
          <Link className="wdp-icon-btn" to={routes.word(wordId)} state={navigation.state} onClick={event => navigation.openWord(event, wordId)} title="Open full page">
            <svg width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M6 2H2v10h10V8"/><path d="M9 2h3v3"/><path d="M7 7l5-5"/>
            </svg>
          </Link>
        </div>
      </div>

      {wordQuery.isLoading ? (
        <div className="wdp-loading"><SkeletonList count={4} /></div>
      ) : loadError ? (
        <div className="wdp-loading"><div role="alert" className="wp-save-error">
          Failed to load word details. Please try again.
          <button type="button" className="btn btn-ghost" onClick={() => { void wordQuery.refetch(); void topicsQuery.refetch() }}>Retry</button>
        </div></div>
      ) : !word ? (
        <div className="wdp-loading">Word not found.</div>
      ) : (
        <div key={wordId} className={`word-detail-content${wordQuery.isFetching ? ' is-loading' : ''}`}>
          {/* ── Hero ── */}
          <div className={`wdp-hero ${lc} word-detail-section`}>
            <div className="wdp-hero-chips">
              {word.part_of_speech && (
                <span className="wdp-chip wdp-chip-pos">{word.part_of_speech}</span>
              )}
              {word.cefr_level && (
                <span className={`wdp-chip ${CEFR_HERO_CLASS[word.cefr_level] ?? ''}`}>{word.cefr_level}</span>
              )}
              <span className="wdp-chip wdp-chip-level">
                {word.knowledge_level
                  ? LEVEL_LABELS[word.knowledge_level]
                  : 'Unrated'}
              </span>
              <button
                type="button"
                className={`wdp-speak-btn ripple-btn${isSpeaking ? ' is-speaking' : ''}`}
                onClick={handleSpeak}
                disabled={!hasSpeechSynthesis}
                aria-label="Pronounce"
                title={isSpeaking ? 'Playing…' : 'Pronounce'}
              >
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 6h3l4-3v10l-4-3H3z"/>
                  {isSpeaking
                    ? <path d="M11 6.5a2.5 2.5 0 0 1 0 3"/>
                    : <path d="M12.2 5.2a4 4 0 0 1 0 5.6"/>}
                </svg>
              </button>
            </div>

            <div className="wdp-term-row">
              <h2 className="wdp-term">{word.term}</h2>
              {word.pronunciation_ipa && (
                <button type="button" className="wdp-ipa" onClick={handleSpeak} title="Pronounce">
                  {formatIpa(word.pronunciation_ipa)}
                </button>
              )}
            </div>
            <p className="wdp-translation">{getMainTranslation(word)}</p>
            {word.definition && <p className="wdp-definition">{truncate(word.definition, 100)}</p>}
          </div>

          {/* ── Scrollable fields ── */}
          <div className={`wdp-body word-detail-section${wordQuery.isFetching ? ' is-loading' : ''}`}>
            <WordPageView word={word} topics={topics} hideTranslation hidePOS />
          </div>
        </div>
      )}
    </aside>
  )
}
