import type {Word} from '@/features/words/types/wordTypes'

export function contextQuestion(word: Word) {
  const term = word.term.trim()
  if (!term || word.language !== 'en') return
  const literal = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/['’]/g, "['’]")
  const match = new RegExp(`(?<![\\p{L}\\p{N}])${literal}(?![\\p{L}\\p{N}])`, 'giu')
  for (const pair of word.example_entries ?? []) {
    const sentence = pair.split('\n')[0].replace(/^EN:\s*/i, '')
    const gap = sentence.replace(match, '_____')
    if (gap !== sentence && /\p{L}/u.test(gap)) return gap
  }
}

export function normalizedAnswer(term: string) {
  return term.normalize('NFKC').toLowerCase().replace(/’/g, "'").trim().replace(/\s+/g, ' ')
}
