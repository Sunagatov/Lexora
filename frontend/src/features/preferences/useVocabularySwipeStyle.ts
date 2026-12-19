import {createDevicePreference} from './devicePreference'

export type VocabularySwipeStyle = 'classic' | 'slide'

export const {usePreference: useVocabularySwipeStyle, set: setVocabularySwipeStyle} =
  createDevicePreference<VocabularySwipeStyle>('lexora-vocabulary-swipe-style',
    saved => saved === 'slide' ? 'slide' : 'classic')
