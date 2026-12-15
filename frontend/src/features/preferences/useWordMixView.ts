import {useState} from 'react'

type WordMixView = 'list' | 'swipe' | 'practice'
const storageKey = 'lexora-word-mix-view'

export function supportsDailyPractice() {
  return 'indexedDB' in window
}

export function useWordMixView() {
  const [view, setView] = useState<WordMixView>(() => {
    try {
      const saved = localStorage.getItem(storageKey)
      if (saved === 'practice' && supportsDailyPractice()) return saved
      return saved === 'swipe' ? 'swipe' : 'list'
    }
    catch { return 'list' }
  })

  function selectView(next: WordMixView) {
    setView(next)
    try { localStorage.setItem(storageKey, next) } catch { /* In-memory selection still works. */ }
  }

  return [view, selectView] as const
}
