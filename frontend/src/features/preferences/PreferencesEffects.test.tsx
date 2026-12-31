import {beforeEach, expect, it, vi} from 'vitest'
import {act, fireEvent, render, waitFor} from '@testing-library/react'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {createMemoryRouter, RouterProvider} from 'react-router-dom'
import {networkRequest} from '@/shared/api/http'
import {languagePreferences} from '@/features/languages/api'
import {DEFAULT_PREFERENCES, loadPreferences, preferencesSnapshot, updatePreferences, type Preferences} from './api'
import {PreferencesEffects} from './PreferencesEffects'

vi.mock('@/shared/api/http', () => ({networkRequest: vi.fn()}))
vi.mock('@/features/offline/offline', () => ({
  offlineStatus: () => ({offline: false}), subscribeOffline: () => () => {},
}))

const remote: Preferences = {...DEFAULT_PREFERENCES, language: 'es', translation_language: 'en', theme: 'light'}

beforeEach(async () => {
  vi.mocked(networkRequest).mockReset().mockResolvedValueOnce(DEFAULT_PREFERENCES)
  await loadPreferences()
  vi.mocked(networkRequest).mockClear().mockResolvedValue(remote)
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(complete => {resolve = complete})
  return {promise, resolve}
}

function setup() {
  const client = new QueryClient()
  const router = createMemoryRouter([{path: '*', element: <PreferencesEffects />}])
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
  return {client, router}
}

it.each(['editor', 'dialog', 'save'])('rechecks a late settings read during a pending %s', async kind => {
  const {router, client} = setup()
  const reply = deferred<Preferences>()
  vi.mocked(networkRequest).mockReturnValueOnce(reply.promise)
  fireEvent.focus(window)
  expect(networkRequest).toHaveBeenCalledOnce()
  const save = deferred<void>()
  const dialog = document.createElement('dialog')
  if (kind === 'editor') await act(() => router.navigate('/words/5/edit/'))
  if (kind === 'dialog') {
    document.body.append(dialog)
    dialog.showModal()
  }
  if (kind === 'save') {
    void client.getMutationCache().build(client, {mutationFn: () => save.promise}).execute(undefined)
    await waitFor(() => expect(client.isMutating()).toBe(1))
  }
  try {
    await act(async () => reply.resolve(remote))
    expect(languagePreferences()).toEqual({language: 'en', translationLanguage: 'ru'})
    expect(preferencesSnapshot().values).toMatchObject({language: 'en', translation_language: 'ru'})
  } finally {
    dialog.remove()
    await act(async () => save.resolve())
  }
  await act(() => router.navigate('/topics/edit'))
  fireEvent.focus(window)
  await waitFor(() => expect(languagePreferences()).toEqual({language: 'es', translationLanguage: 'en'}))
})

it('acknowledges a preference save without changing the language under a new editor', async () => {
  const {router} = setup()
  const reply = deferred<Preferences>()
  vi.mocked(networkRequest).mockReturnValueOnce(reply.promise)
  act(() => updatePreferences({theme: 'light'}))
  await act(() => router.navigate('/words/5/edit'))
  await act(async () => reply.resolve(remote))
  expect(preferencesSnapshot()).toMatchObject({status: 'saved', values: {language: 'en', theme: 'light'}})
  expect(languagePreferences()).toEqual({language: 'en', translationLanguage: 'ru'})
  await act(() => router.navigate('/'))
  fireEvent.focus(window)
  await waitFor(() => expect(languagePreferences().language).toBe('es'))
  expect(networkRequest).toHaveBeenCalledTimes(2)
  expect(vi.mocked(networkRequest).mock.calls[1][1]?.method).toBeUndefined()
})
