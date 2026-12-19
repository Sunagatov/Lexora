import {act, renderHook} from '@testing-library/react'
import {afterEach, expect, it, vi} from 'vitest'
import {supportsDailyPractice, useWordMixView} from './useWordMixView'

const key = 'lexora-word-mix-view'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('keeps a selection when leaving Settings even if storage writes fail', () => {
  const settings = renderHook(useWordMixView)
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage full') })
  act(() => settings.result.current[1]('swipe'))
  settings.unmount()
  const mix = renderHook(useWordMixView)
  write.mockRestore()
  expect(mix.result.current[0]).toBe('swipe')
  act(() => mix.result.current[1]('list'))
  expect(localStorage.getItem(key)).toBe('list')
})

it('shares a selection across mounted views and honours storage changes and clears', () => {
  vi.stubGlobal('indexedDB', {})
  const first = renderHook(useWordMixView)
  const second = renderHook(useWordMixView)
  act(() => first.result.current[1]('practice'))
  expect(second.result.current[0]).toBe('practice')
  act(() => {
    localStorage.setItem(key, 'swipe')
    window.dispatchEvent(new StorageEvent('storage', {key}))
  })
  expect(first.result.current[0]).toBe('swipe')
  act(() => {
    localStorage.clear()
    window.dispatchEvent(new StorageEvent('storage', {key: null}))
  })
  expect(second.result.current[0]).toBe('list')
})

it('ignores a saved practice view when IndexedDB is unavailable', () => {
  vi.stubGlobal('indexedDB', undefined)
  localStorage.setItem(key, 'practice')
  expect(supportsDailyPractice()).toBe(false)
  expect(renderHook(useWordMixView).result.current[0]).toBe('list')
})
