import {act, fireEvent, render, screen, waitFor} from '@testing-library/react'
import {createMemoryRouter, Link, RouterProvider} from 'react-router-dom'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {WordPage} from '../routes/WordPage'
import type {Word} from '../types/wordTypes'
import * as api from '../api/wordsApi'
import {queryKeys} from '@/app/queryKeys'

const offline = vi.hoisted(() => ({saved: false}))
vi.mock('../api/wordsApi')
vi.mock('@/features/offline/offline', () => ({offlineStatus: () => offline}))
vi.mock('@/features/topics/api/topicsApi', () => ({fetchTopics: async () => [{id: 1, name: 'Fruit', slug: 'fruit'}]}))
vi.mock('@/shared/config/usePublicConfig', () => ({usePublicConfig: () => ({data: {trash_retention_days: 30}})}))

const word = {id: 1, term: 'apple', language: 'en', topic_ids: [1], translation_entries: ['яблоко'],
  definition: null, pronunciation_ipa: null, pronunciation_audio_url: null, image_url: null,
  part_of_speech: 'noun', cefr_level: 'A1', register: null, countability: null,
  frequency_rank: null, knowledge_level: 1, pattern: null, notes: null, is_active: true,
  verb_form: null, example_entries: [], example_count: 0, example_target_count: 3,
  example_status: 'missing', needs_example_enrichment: true, synonym_entries: [],
  antonym_entries: [], collocation_entries: [], confusable_entries: [], deleted_at: null,
  created_at: '2026-10-14T00:00:00Z', updated_at: '2026-10-14T00:00:00Z'} as Word

function setup(initialWord = word, saved = false) {
  offline.saved = saved
  vi.mocked(api.fetchWord).mockResolvedValue(initialWord)
  vi.mocked(api.fetchWords).mockResolvedValue([initialWord])
  vi.mocked(api.updateWord).mockClear().mockImplementation(async (_id, payload) => ({...initialWord, ...payload} as Word))
  const router = createMemoryRouter([
    {path: '/', element: <p>Library destination</p>},
    {path: '/words/:wordId/edit', element: <><Link to="/">Lexora</Link><WordPage /></>},
    {path: '/words/:wordId', element: <WordPage />},
  ], {initialEntries: [`/words/${initialWord.id}/edit`]})
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}})
  render(<QueryClientProvider client={client}>
    <RouterProvider router={router} />
  </QueryClientProvider>)
  return {router, client}
}

it('keeps a changed draft when navigation is cancelled, and discards only after confirmation', async () => {
  const {router} = setup()
  const term = await screen.findByRole('textbox', {name: 'Term'})
  fireEvent.change(term, {target: {value: 'apple draft'}})
  fireEvent.click(screen.getByRole('link', {name: 'Lexora'}))
  await screen.findByRole('dialog', {name: 'Discard unsaved changes?'})
  expect(router.state.location.pathname).toBe('/words/1/edit')
  fireEvent.click(screen.getByRole('button', {name: 'Keep editing'}))
  expect((term as HTMLInputElement).value).toBe('apple draft')
  fireEvent.click(screen.getByRole('link', {name: 'Lexora'}))
  fireEvent.click(await screen.findByRole('button', {name: 'Discard changes'}))
  await screen.findByText('Library destination')
})

it('allows navigation after an acknowledged save without a discard warning', async () => {
  const {router} = setup()
  fireEvent.change(await screen.findByRole('textbox', {name: 'Term'}), {target: {value: 'new apple'}})
  fireEvent.click(screen.getByRole('button', {name: 'Save'}))
  await waitFor(() => expect(router.state.location.pathname).toBe('/words/1'))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('preserves an open draft when the saved word receives its permanent ID', async () => {
  const {router, client} = setup({...word, id: -2}, true)
  const term = await screen.findByRole('textbox', {name: 'Term'}) as HTMLInputElement
  fireEvent.change(term, {target: {value: 'apple draft'}})
  await act(async () => { client.setQueryData(queryKeys.word(-2), {...word, id: 21, term: 'apple from sync'}) })
  await screen.findByRole('heading', {name: 'apple from sync'})
  expect(term.value).toBe('apple draft')
  fireEvent.click(screen.getByRole('link', {name: 'Lexora'}))
  await screen.findByRole('dialog', {name: 'Discard unsaved changes?'})
  expect(router.state.location.pathname).toBe('/words/-2/edit')
})

it('sends the values the editor opened with when saving into a refreshed local library', async () => {
  const {client} = setup({...word, notes: 'Original note'}, true)
  const notes = await screen.findByRole('textbox', {name: 'Notes'}) as HTMLTextAreaElement
  fireEvent.change(notes, {target: {value: 'Phone draft'}})
  await act(async () => {
    client.setQueryData(queryKeys.word(1), {...word, notes: 'New web note', topic_ids: [1, 2]})
  })
  expect(notes.value).toBe('Phone draft')
  fireEvent.click(screen.getByRole('button', {name: 'Save'}))
  await waitFor(() => expect(api.updateWord).toHaveBeenCalledWith(1, {notes: 'Phone draft'},
    expect.objectContaining({notes: 'Original note', topic_ids: [1]})))
})

it('does not need the topic word list to edit a single word', async () => {
  vi.mocked(api.fetchWords).mockClear()
  setup()
  await screen.findByRole('textbox', {name: 'Term'})
  expect(api.fetchWords).not.toHaveBeenCalled()
})

it('cannot offer to discard a submitted edit while the server is saving it', async () => {
  const {router} = setup()
  let finish!: (updated: Word) => void
  vi.mocked(api.updateWord).mockImplementationOnce(() => new Promise(resolve => {finish = resolve}))
  fireEvent.change(await screen.findByLabelText('Term'), {target: {value: 'red apple'}})
  fireEvent.click(screen.getByRole('button', {name: 'Save'}))
  await screen.findByRole('button', {name: 'Saving…'})
  await act(() => router.navigate('/'))
  expect(screen.queryByRole('button', {name: 'Discard changes'})).toBeNull()
  expect(router.state.location.pathname).toBe('/words/1/edit')
  await act(async () => finish({...word, term: 'red apple'}))
  await waitFor(() => expect(router.state.location.pathname).toBe('/words/1'))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('keeps an unsaved draft and its navigation guard visible after a background refresh fails', async () => {
  const {client, router} = setup()
  fireEvent.change(await screen.findByLabelText('Term'), {target: {value: 'red apple'}})
  vi.mocked(api.fetchWord).mockRejectedValueOnce(new TypeError('Offline'))
  await act(() => client.invalidateQueries({queryKey: queryKeys.word(1)}))
  await waitFor(() => expect(client.getQueryState(queryKeys.word(1))?.status).toBe('error'))
  await act(() => router.navigate('/'))
  await screen.findByRole('button', {name: 'Keep editing'})
  fireEvent.click(screen.getByRole('button', {name: 'Keep editing'}))
  expect(screen.getByDisplayValue('red apple')).toBeTruthy()
})

it('keeps an unconfirmed save editable and waits for an explicit retry', async () => {
  const {router} = setup()
  vi.mocked(api.updateWord).mockRejectedValueOnce(new DOMException('Timed out', 'TimeoutError'))
  fireEvent.change(await screen.findByLabelText('Term'), {target: {value: 'red apple'}})
  fireEvent.click(screen.getByRole('button', {name: 'Save'}))
  expect((await screen.findByRole('alert')).textContent).toContain('Could not confirm the save')
  expect(screen.getByDisplayValue('red apple').matches(':disabled')).toBe(false)
  expect(api.updateWord).toHaveBeenCalledOnce()
  await act(() => router.navigate('/'))
  expect(await screen.findByRole('button', {name: 'Keep editing'})).toBeTruthy()
})
