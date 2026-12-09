import type {Word, WordKnowledgeLevel} from '@/features/words/types/wordTypes'
import type {WordListContext} from '@/features/words/hooks/useWordListNavigation'
import {useWordListDisclosure} from '@/features/words/hooks/useWordListDisclosure'
import {DictionaryWordList} from './DictionaryWordList'

type Props = {
  words: Word[]
  wordList?: WordListContext
  pendingWordId: number | null
  pendingWordIds?: ReadonlySet<number>
  fromTopicSlug?: string
  onUpdate: (wordId: number, level: WordKnowledgeLevel) => void | Promise<boolean | void>
  reviewMode?: boolean
  expandedWordId?: number | null
  onToggleExpanded?: (id: number) => void
}

/** Every collection card uses the same compact renderer and disclosure rules. */
export function WordCardList({words, pendingWordId, pendingWordIds, expandedWordId,
  onToggleExpanded, ...props}: Props) {
  const disclosure = useWordListDisclosure(words, false, onToggleExpanded === undefined)
  const pending = pendingWordId === null ? pendingWordIds : new Set([...(pendingWordIds ?? []), pendingWordId])
  return <DictionaryWordList words={words} {...props} pendingWordIds={pending}
    expandedWordId={onToggleExpanded ? expandedWordId ?? null : disclosure.expandedWordId}
    onToggleExpanded={onToggleExpanded ?? disclosure.toggleExpanded} />
}
