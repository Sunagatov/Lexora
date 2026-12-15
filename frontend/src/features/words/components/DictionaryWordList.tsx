import {setVoice} from '@/features/words/model/voice'
import {useEffect, useState} from 'react'
import type {CSSProperties} from 'react'
import {Link} from 'react-router-dom'
import {routes} from '@/app/routes'
import {languageProfile} from '@/features/languages/api'
import {usePreferences} from '@/features/preferences/api'
import {useVocabularySwipeStyle} from '@/features/preferences/useVocabularySwipeStyle'
import type {Word, WordKnowledgeLevel} from '@/features/words/types/wordTypes'
import {LEVEL_LABELS, levelClass} from '@/features/words/model/wordDomain'
import {lexicalChips} from '@/features/words/model/wordPresenter'
import {useWordListNavigation, type WordListContext} from '@/features/words/hooks/useWordListNavigation'
import {SWIPE_THRESHOLD, useWordSwipe} from '@/features/words/hooks/useWordSwipe'
import {EasyPronunciation} from './EasyPronunciation'
import {FavoriteButton} from './FavoriteButton'
import {LevelDropdown} from './LevelDropdown'
import {WordActionsMenu} from './WordActionsMenu'

type UpdateLevel = (id: number, level: WordKnowledgeLevel) => void | Promise<boolean | void>
type Props = {
  words: Word[]
  wordList?: WordListContext
  fromTopicSlug?: string
  reviewMode?: boolean
  expandedWordId: number | null
  onToggleExpanded: (id: number) => void
  pendingWordIds?: ReadonlySet<number>
  onUpdate: UpdateLevel
}

/** Shared compact word rows for every vocabulary collection. */
export function DictionaryWordList({words, expandedWordId, onToggleExpanded, pendingWordIds, ...props}: Props) {
  return <div className="dictionary-word-list">
    {words.map(word => <DictionaryRow key={word.id} word={word} {...props}
      expanded={word.id === expandedWordId} onToggle={() => onToggleExpanded(word.id)}
      pending={pendingWordIds?.has(word.id) ?? false} />)}
  </div>
}

function DictionaryRow({word, wordList, fromTopicSlug, reviewMode = false, expanded, onToggle, pending, onUpdate}: {
  word: Word; wordList?: WordListContext; fromTopicSlug?: string; reviewMode?: boolean; expanded: boolean; onToggle: () => void
  pending: boolean; onUpdate: UpdateLevel
}) {
  const [levelAnchor, setLevelAnchor] = useState<HTMLElement | null>(null)
  const [isSpeaking, setIsSpeaking] = useState(false)
  useEffect(() => { if (!expanded) setLevelAnchor(null) }, [expanded])
  const preferences = usePreferences()
  const [swipeStyle] = useVocabularySwipeStyle()
  const slide = !reviewMode && swipeStyle === 'slide'
  const navigation = useWordListNavigation(fromTopicSlug, wordList)
  async function save(level: WordKnowledgeLevel) {
    try { await onUpdate(word.id, level) }
    catch { /* The existing list save handler owns errors and rollback. */ }
  }
  const {offset, ready, dragging, ...swipe} = useWordSwipe(level => {
    if (reviewMode || level !== word.knowledge_level) void save(level)
  }, !preferences.swipes || pending || levelAnchor !== null, {slide})
  const lc = levelClass(word.knowledge_level)
  const levelLabel = LEVEL_LABELS[word.knowledge_level ?? 0] ?? 'Unset'
  const panelId = `dictionary-word-${word.id}`
  const russian = word.translation_groups?.ru
  const meaning = russian?.[0] ?? word.translation_entries[0]
  const groups = Object.entries(word.translation_groups ?? {}).filter(([, entries]) => entries.length)
  const translations = groups.length ? groups : [[word.translation_language ?? 'ru', word.translation_entries] as const]

  function speak() {
    if (!('speechSynthesis' in window)) return
    window.speechSynthesis.cancel()
    const utterance = new SpeechSynthesisUtterance(word.term)
    setVoice(utterance, languageProfile(word.language).locale)
    utterance.rate = 0.92
    utterance.onstart = () => setIsSpeaking(true)
    utterance.onend = utterance.onerror = () => setIsSpeaking(false)
    window.speechSynthesis.speak(utterance)
  }

  const row = <article {...swipe}
    className={`dictionary-word-row ${lc}${expanded ? ' is-expanded' : ''}${slide ? ' dictionary-row-slide' : ''}${dragging && !reviewMode ? ' vocabulary-dragging' : ''}`}
    style={{'--swipe-x': `${offset}px`} as CSSProperties}>
    <div className="dictionary-row-summary">
      <button type="button" className="dictionary-row-disclosure" data-word-swipe-summary
        aria-expanded={expanded} aria-controls={panelId} onClick={onToggle}>
        <span className="dictionary-row-title">
          <strong><bdi lang={word.language} dir={word.language === 'ar' ? 'rtl' : 'ltr'}>{word.term}</bdi></strong>
          {' '}<EasyPronunciation word={word} />
        </span>
        {meaning && <>{' '}<span className="dictionary-short-meaning" lang={russian?.length ? 'ru' : word.translation_language}>{meaning}</span></>}
      </button>
      <button type="button" className={`dictionary-row-speak${isSpeaking ? ' is-speaking' : ''}`}
        onClick={speak} aria-label={`Pronounce ${word.term}`}>
        <svg width="20" height="20" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 6h3l4-3v10l-4-3H3z"/>
          {isSpeaking ? <path d="M11 6.5a2.5 2.5 0 0 1 0 3"/> : <path d="M12.2 5.2a4 4 0 0 1 0 5.6"/>}
        </svg>
      </button>
      <span className={`dictionary-level-dot ${lc}`} role="img" aria-label={`Knowledge level: ${levelLabel}`} />
    </div>
    {!slide && offset !== 0 && <span className="dictionary-swipe-feedback" aria-hidden="true">
      {offset > 0 ? 'Strong →' : '← Parked'}
      {!ready && ' · Keep swiping'}
      {ready && offset < 0 && ' · Release'}
    </span>}
    {expanded && <div id={panelId} className="dictionary-row-details" data-no-swipe>
      <div className="dictionary-row-tools">
        {lexicalChips(word).map(chip => <span key={chip.type}
          className={`header-badge header-badge-${chip.type}${chip.type === 'cefr' ? ` header-badge-cefr-${chip.label.toLowerCase()}` : ''}`}>{chip.label}</span>)}
        <button type="button" className={`level-badge level-badge-btn ${lc}`} disabled={pending}
          aria-label={`Knowledge level for ${word.term}: ${levelLabel}`} aria-haspopup="dialog" aria-expanded={levelAnchor !== null}
          onClick={event => setLevelAnchor(event.currentTarget)}>
          {levelLabel}
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><polyline points="2,3.5 5,6.5 8,3.5" /></svg>
        </button>
        <span className="dictionary-row-secondary-actions">
          <FavoriteButton word={word} />
          <WordActionsMenu word={word} wordList={wordList} fromTopicSlug={fromTopicSlug} disabled={pending} />
        </span>
      </div>
      {word.definition && <p className="dictionary-definition">{word.definition}</p>}
      {translations.map(([language, entries]) => entries.length > 0 && <p key={language} lang={language} className="dictionary-translations">{entries.join(' · ')}</p>)}
      {word.example_entries.length > 0 && <section aria-label={`Examples for ${word.term}`} className="dictionary-examples">
        <h3>Examples</h3>
        <ul>{word.example_entries.map((example, index) => <li key={index}>{example}</li>)}</ul>
      </section>}
      {word.notes && <p className="dictionary-notes">{word.notes}</p>}
      <Link className="dictionary-word-page-link" draggable={false} to={routes.word(word.id)} state={navigation.state}
        onClick={event => navigation.openWord(event, word.id)}>Open word page
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 12 12 4M4 4h8v8" /></svg>
      </Link>
      {levelAnchor && <LevelDropdown term={word.term} current={word.knowledge_level} anchor={levelAnchor}
        onSelect={level => { void save(level); setLevelAnchor(null) }} onClose={() => setLevelAnchor(null)} />}
    </div>}
  </article>
  return slide ? <div className="word-swipe-shell dictionary-swipe-shell"
    style={{'--swipe-progress': Math.min(Math.abs(offset) / SWIPE_THRESHOLD, 1)} as CSSProperties}>
    <div className={`word-swipe-cue ${offset < 0 ? 'word-swipe-cue-parked' : 'word-swipe-cue-strong'}`} aria-hidden="true">{offset < 0 ? '← Parked' : '→ Strong'}</div>
    {row}
  </div> : row
}
