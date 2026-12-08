import {act, renderHook} from '@testing-library/react'
import {expect, it, vi} from 'vitest'
import {useVocabularySwipeStyle} from './useVocabularySwipeStyle'

it('defaults to Classic and shares a device-local choice between mounted consumers and remounts', () => {
  const first = renderHook(useVocabularySwipeStyle)
  const second = renderHook(useVocabularySwipeStyle)
  expect(first.result.current[0]).toBe('classic')
  act(() => first.result.current[1]('slide'))
  expect(second.result.current[0]).toBe('slide')
  first.unmount()
  const reopened = renderHook(useVocabularySwipeStyle)
  expect(reopened.result.current[0]).toBe('slide')
  act(() => reopened.result.current[1]('classic'))
  expect(second.result.current[0]).toBe('classic')
})

it('accepts changes from another tab and falls back for invalid stored values', () => {
  localStorage.setItem('lexora-vocabulary-swipe-style', 'invalid')
  const view = renderHook(useVocabularySwipeStyle)
  expect(view.result.current[0]).toBe('classic')
  act(() => {
    localStorage.setItem('lexora-vocabulary-swipe-style', 'slide')
    window.dispatchEvent(new StorageEvent('storage', {key: 'lexora-vocabulary-swipe-style'}))
  })
  expect(view.result.current[0]).toBe('slide')
})

it('keeps the choice usable when device storage cannot be written', () => {
  const view = renderHook(useVocabularySwipeStyle)
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage full') })
  act(() => view.result.current[1]('slide'))
  expect(view.result.current[0]).toBe('slide')
  write.mockRestore()
  act(() => view.result.current[1]('classic'))
})
