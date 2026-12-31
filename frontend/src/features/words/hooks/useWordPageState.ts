import {offlineStatus} from '@/features/offline/offline'
import {useState, useMemo, useEffect, useRef} from 'react'
import {useParams, useLocation, useMatch} from 'react-router-dom'
import {useQuery, useMutation, useQueryClient} from '@tanstack/react-query'
import {fetchWord, fetchWords, updateWord, deleteWord, enrichWord} from '@/features/words/api/wordsApi'
import {fetchTopics} from '@/features/topics/api/topicsApi'
import type {Word, EnrichResult} from '@/features/words/types/wordTypes'
import {ApiError, isUncertainWriteError, SavedLibraryConflict} from '@/shared/api/apiError'
import {routes} from '@/app/routes'
import {queryKeys} from '@/app/queryKeys'
import {type EditState, toEditState, buildChangedSavePayload} from '@/features/words/model/wordForm'
import {buildWordLocationState, resolveWordContextTopic, topicContainsWordThroughSubtree} from '@/features/words/model/wordPageContext'
import {invalidateWordDependencies, removeWordFromLists, replaceWordInLists} from '@/features/words/model/wordCache'
import type {WordLocationState} from '@/features/words/hooks/useWordListNavigation'
import {useWordSequence} from '@/features/words/hooks/useWordSequence'

type UseWordPageStateOptions = {
  onSaveSuccess?: (updated: Word, locationState?: WordLocationState) => void
  onDeleteSuccess?: (destinationTopicSlug: string | null) => void
}

export function useWordPageState(options: UseWordPageStateOptions = {}) {
  const {wordId} = useParams<{wordId: string}>()
  const location = useLocation()
  const queryClient = useQueryClient()
  const editing = !!useMatch(routes.editWordPattern)
  const locationState = location.state as WordLocationState | null
  const fromTopicSlug = locationState?.fromTopicSlug
  const wordList = locationState?.wordList

  const [draft, setDraft] = useState<EditState | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [enrichPending, setEnrichPending] = useState(false)
  const enrichmentVersion = useRef(0)
  const navigationAllowed = useRef(false)

  const numericWordId = Number(wordId)
  const isValidWordId = Number.isInteger(numericWordId) && (numericWordId > 0 || (numericWordId < 0 && offlineStatus().saved))
  const sequence = useWordSequence(numericWordId, editing ? undefined : wordList)

  useEffect(() => {
    setEnrichPending(false)
    return () => { enrichmentVersion.current += 1 }
  }, [numericWordId, editing])

  const wordQuery = useQuery({
    queryKey: isValidWordId ? queryKeys.word(numericWordId) : ['word', 'invalid', wordId ?? 'missing'],
    queryFn: () => fetchWord(numericWordId),
    enabled: isValidWordId,
  })

  const topicsQuery = useQuery({
    queryKey: queryKeys.topics,
    queryFn: fetchTopics,
    enabled: isValidWordId,
  })

  const topics = useMemo(() => topicsQuery.data ?? [], [topicsQuery.data])
  const word = wordQuery.data
  const topic = word ? resolveWordContextTopic(word, topics, fromTopicSlug) : undefined

  // Only the reading view uses previous/next navigation.
  const needsTopicWords = !editing && !wordList && isValidWordId && !!topic
  const topicWordsQuery = useQuery({
    queryKey: topic ? queryKeys.topicWords(topic.id) : ['words', 'topic', 'missing'],
    queryFn: ({signal}) => fetchWords({topicId: topic!.id}, signal),
    enabled: needsTopicWords,
  })

  const saveMutation = useMutation({
    mutationFn: ({payload, baseline}: {payload: Partial<Word>; baseline?: Word}) => baseline
      ? updateWord(numericWordId, payload, baseline) : updateWord(numericWordId, payload),
    onSuccess: (updated) => {
      navigationAllowed.current = true
      replaceWordInLists(queryClient, updated)
      invalidateWordDependencies(queryClient)
      options.onSaveSuccess?.(updated, {
        ...(location.state as WordLocationState | null),
        ...buildWordLocationState(updated, topics, fromTopicSlug),
      })

      setDraft(null)
      setSaveError(null)
    },
    onError: (err: Error) => {
      if (err instanceof SavedLibraryConflict) {
        setSaveError(err.message)
        return
      }
      if (isUncertainWriteError(err)) {
        setSaveError('Could not confirm the save. Check the saved word before retrying.')
        return
      }
      const msg = err instanceof ApiError && err.status === 409
        ? 'A word with this term already exists in your library.'
        : err instanceof ApiError && (err.status === 400 || err.status === 422)
          ? 'Invalid data — check the fields and try again.'
          : 'Failed to save. Please try again.'
      setSaveError(msg)
    },
  })

  const draftRouteId = useRef<number | null>(null)
  const initialDraft = useRef<EditState | null>(null)
  const initialWord = useRef<Word | null>(null)

  const deleteMutation = useMutation({
    mutationFn: () => deleteWord(numericWordId),
    onSuccess: () => {
      navigationAllowed.current = true
      setConfirming(false)
      removeWordFromLists(queryClient, numericWordId)
      invalidateWordDependencies(queryClient, [queryKeys.trashWords])
      const destinationTopicSlug = word
        ? (buildWordLocationState(word, topics, fromTopicSlug)?.fromTopicSlug ?? null)
        : null
      options.onDeleteSuccess?.(destinationTopicSlug)
    },
    onError: (error) => {
      setConfirming(false)
      setSaveError(isUncertainWriteError(error)
        ? 'Could not confirm the move. Check Trash before retrying.'
        : 'Failed to delete. Please try again.')
    },
  })

  const topicWords = useMemo(() => {
    const allWords = topicWordsQuery.data ?? []
    if (!needsTopicWords || !word || !topic) return []
    return allWords
      .filter((w) => topicContainsWordThroughSubtree(topic.id, w.topic_ids, topics))
      .sort((a, b) => a.term.localeCompare(b.term))
  }, [needsTopicWords, topicWordsQuery.data, word, topic, topics])

  const topicIndex = topicWords.findIndex((w) => w.id === word?.id)
  const currentIdx = wordList ? sequence.currentIndex : topicIndex
  const prevWord = topicIndex > 0 ? topicWords[topicIndex - 1] : null
  const nextWord = topicIndex >= 0 && topicIndex < topicWords.length - 1 ? topicWords[topicIndex + 1] : null

  useEffect(() => {
    if (!editing) {
      setDraft(null)
      draftRouteId.current = null
      initialDraft.current = null
      initialWord.current = null
      navigationAllowed.current = false
      setSaveError(null)
      return
    }

    if (!word || draftRouteId.current === numericWordId) return

    // The original route can continue to resolve through an offline ID alias.
    const initial = toEditState(word)
    navigationAllowed.current = false
    initialWord.current = word
    initialDraft.current = initial
    setDraft(initial)
    draftRouteId.current = numericWordId
    setSaveError(null)
  }, [editing, numericWordId, word])

  function set(field: keyof EditState, value: string | string[]) {
    setDraft((d) => {
      if (!d) return d
      if (field === 'term' && typeof value === 'string' && value.trim() !== d.term.trim()) {
        const original = value.trim() === initialDraft.current?.term.trim() ? initialDraft.current : null
        return {...d, term: value, pronunciation_ipa: original?.pronunciation_ipa ?? '', transliteration: original?.transliteration ?? ''}
      }
      return {...d, [field]: value}
    })
  }

  function save() {
    if (!draft || !word || saveMutation.isPending || deleteMutation.isPending || enrichPending) return

    setSaveError(null)

    const termVal = draft.term.trim()
    const transVal = draft.translations.trim()
    const topicIds = draft.topic_ids.map(Number).filter((n) => Number.isInteger(n) && n !== 0)

    if (!termVal) {
      setSaveError('Term cannot be empty.')
      return
    }
    if (!transVal && word?.translation_entries.length) {
      setSaveError('Translation cannot be empty.')
      return
    }
    if (!topicIds.length) {
      setSaveError('Please select a topic.')
      return
    }
    if (draft.frequency_rank.trim() && (!Number.isSafeInteger(Number(draft.frequency_rank)) || Number(draft.frequency_rank) < 1)) {
      setSaveError('Frequency rank must be a positive whole number.')
      return
    }
    if (!initialDraft.current) return
    const payload = buildChangedSavePayload(draft, initialDraft.current)
    // A no-op save must not enqueue an invalid empty offline operation.
    if (!Object.keys(payload).length) {
      options.onSaveSuccess?.(word, locationState ?? undefined)
      return
    }
    const baseline = offlineStatus().saved ? initialWord.current ?? undefined : undefined
    saveMutation.mutate({payload, baseline})
  }

  function handleDelete() {
    if (deleteMutation.isPending) return
    setSaveError(null)
    deleteMutation.mutate()
  }

  async function handleEnrich() {
    if (!draft || enrichPending) return
    const termVal = draft.term.trim()
    if (!termVal) return
    const version = ++enrichmentVersion.current
    setEnrichPending(true)
    try {
      const r: EnrichResult = await enrichWord(termVal)
      if (version !== enrichmentVersion.current) return
      setDraft((d) => {
        if (!d || version !== enrichmentVersion.current || d.term.trim() !== termVal || draftRouteId.current !== numericWordId) return d
        return {
          ...d,
          definition: d.definition || r.definition || '',
          pronunciation_ipa: d.pronunciation_ipa || r.pronunciation_ipa || '',
          transliteration: d.transliteration || r.transliteration || '',
          cefr_level: d.cefr_level || r.cefr_level || '',
          register: d.register || r.register || '',
          countability: d.countability || r.countability || '',
          frequency_rank: d.frequency_rank || (r.frequency_rank ? String(r.frequency_rank) : ''),
          pattern: d.pattern || r.pattern || '',
          notes: d.notes || r.notes || '',
          part_of_speech: d.part_of_speech || r.part_of_speech || '',
          translations: d.translations || (r.translation_entries.length ? r.translation_entries.join('\n') : ''),
          example: d.example || (r.example_entries.length ? r.example_entries.join('\n\n') : ''),
          synonyms: d.synonyms || (r.synonym_entries.length ? r.synonym_entries.join('\n') : ''),
          antonyms: d.antonyms || (r.antonym_entries.length ? r.antonym_entries.join('\n') : ''),
          collocations: d.collocations || (r.collocation_entries.length ? r.collocation_entries.join('\n') : ''),
          past_simple: d.past_simple || r.verb_form?.past_simple || '',
          past_participle: d.past_participle || r.verb_form?.past_participle || '',
          present_participle: d.present_participle || r.verb_form?.present_participle || '',
          third_person: d.third_person || r.verb_form?.third_person || '',
        }
      })
    } catch {
      if (version === enrichmentVersion.current) setSaveError('Enrichment failed — you can still save manually.')
    } finally {
      if (version === enrichmentVersion.current) setEnrichPending(false)
    }
  }

  const isDirty = editing && !!draft && !!initialDraft.current && !navigationAllowed.current
    && Object.keys(buildChangedSavePayload(draft, initialDraft.current)).length > 0
  const writing = saveMutation.isPending || deleteMutation.isPending
  const hasDraft = editing && !!draft && draftRouteId.current === numericWordId && !!word && !!topicsQuery.data
  const loadFailed = wordQuery.isError || topicsQuery.isError || (needsTopicWords && topicWordsQuery.isError)
  const missing = wordQuery.error instanceof ApiError && wordQuery.error.status === 404

  return {
    isDirty,
    shouldBlockNavigation: () => !navigationAllowed.current && (isDirty || writing),
    allowNavigation: () => {navigationAllowed.current = true},
    wordId: numericWordId,
    isInvalidWordId: !isValidWordId,
    editing,
    word,
    topics,
    topic,
    topicWords,
    currentIdx,
    prevWord,
    nextWord,
    prevWordId: wordList ? sequence.previousId : prevWord?.id,
    nextWordId: wordList ? sequence.nextId : nextWord?.id,
    navigationTotal: wordList ? sequence.total : topicWords.length,
    navigationLoading: sequence.loading,
    navigationError: sequence.error,
    retryNavigation: sequence.retry,
    prevLocationState: wordList ? {...locationState, wordList: sequence.previousContext} : location.state,
    nextLocationState: wordList ? {...locationState, wordList: sequence.nextContext} : location.state,
    draft,
    set,
    save,
    saveError,
    setSaveError,
    savePending: saveMutation.isPending,
    deletePending: deleteMutation.isPending,
    enrichPending,
    confirming,
    setConfirming,
    handleDelete,
    handleEnrich,
    fromTopicSlug,
    loadError: !hasDraft && loadFailed && !missing,
    refreshError: hasDraft && loadFailed,
    retry: () => {
      void wordQuery.refetch()
      void topicsQuery.refetch()
      if (needsTopicWords) void topicWordsQuery.refetch()
    },
    isLoading: isValidWordId && !hasDraft && (wordQuery.isLoading || topicsQuery.isLoading || (needsTopicWords && topicWordsQuery.isLoading)),
  }
}
