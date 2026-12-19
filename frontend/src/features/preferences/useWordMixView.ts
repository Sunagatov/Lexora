import {createDevicePreference} from './devicePreference'

type WordMixView = 'list' | 'swipe' | 'practice'

export function supportsDailyPractice() {
  try { return Boolean(window.indexedDB) }
  catch { return false }
}

export const {usePreference: useWordMixView} =
  createDevicePreference<WordMixView>('lexora-word-mix-view', saved => {
    if (saved === 'practice' && supportsDailyPractice()) return saved
    return saved === 'swipe' ? 'swipe' : 'list'
  })
