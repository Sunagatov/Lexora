import {useSyncExternalStore} from 'react'

export type VocabularySwipeStyle = 'classic' | 'slide'
const key = 'lexora-vocabulary-swipe-style'
const listeners = new Set<() => void>()
let unsaved: VocabularySwipeStyle | undefined

function snapshot(): VocabularySwipeStyle {
  if (unsaved) return unsaved
  try { return localStorage.getItem(key) === 'slide' ? 'slide' : 'classic' }
  catch { return 'classic' }
}

export function setVocabularySwipeStyle(style: VocabularySwipeStyle) {
  try { localStorage.setItem(key, style); unsaved = undefined }
  catch { unsaved = style }
  listeners.forEach(listener => listener())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  const changed = (event: StorageEvent) => {
    if (event.key === key || event.key === null) { unsaved = undefined; listener() }
  }
  window.addEventListener('storage', changed)
  return () => { listeners.delete(listener); window.removeEventListener('storage', changed) }
}

// A device-local visual preference, separate from the synced study settings.
export function useVocabularySwipeStyle() {
  return [useSyncExternalStore(subscribe, snapshot), setVocabularySwipeStyle] as const
}
