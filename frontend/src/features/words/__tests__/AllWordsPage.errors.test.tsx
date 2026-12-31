import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react'
import {MemoryRouter} from 'react-router-dom'
import {AllWordsPage} from '@/features/words/routes/AllWordsPage'
import {fetchWordList, fetchWordKnowledgeSummary, batchUpdateWords, updateWordKnowledgeLevel} from '@/features/words/api/wordsApi'
import {fetchTopics} from '@/features/topics/api/topicsApi'
import type {Word} from '@/features/words/types/wordTypes'
import type {WordListResponse} from '@/features/words/api/wordsApi'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import type {ReactNode} from 'react'
import {queryKeys} from '@/app/queryKeys'

vi.mock('@/features/words/api/wordsApi')
vi.mock('@/features/topics/api/topicsApi')

const alpha: Word = {
  id: 1, term: 'alpha', topic_ids: [], language: 'en', definition: null,
  pronunciation_ipa: null, pronunciation_audio_url: null, image_url: null, cefr_level: null,
  register: null, frequency_rank: null, verb_form: null, translation_entries: ['first'],
  part_of_speech: 'noun', knowledge_level: 3, countability: null, pattern: null,
  example_entries: [], example_count: 0, example_target_count: 3, example_status: 'missing',
  needs_example_enrichment: true, synonym_entries: [], antonym_entries: [],
  collocation_entries: [], confusable_entries: [], notes: null, is_active: true,
  deleted_at: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
}
const bravo = {...alpha, id: 2, term: 'bravo'}
const page = (words: Word[]): WordListResponse => ({words, total: words.length,
  page: 1, page_size: 20, total_pages: 1})
let queryClient: QueryClient
function Wrapper({children}: {children: ReactNode}) {
  return <QueryClientProvider client={queryClient}><MemoryRouter>{children}</MemoryRouter></QueryClientProvider>
}

beforeEach(() => {
  vi.resetAllMocks()
  queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}})
  vi.mocked(fetchTopics).mockResolvedValue([])
  vi.mocked(fetchWordList).mockResolvedValue(page([alpha]))
  vi.mocked(fetchWordKnowledgeSummary).mockResolvedValue({total: 1, scope_total: 1, level_counts: {3: 1}})
})

it('places the desktop Favorites control at the right edge after the level', async () => {
  render(<AllWordsPage />, {wrapper: Wrapper})
  const level = await screen.findByRole('button', {name: 'Okay'})
  const heart = screen.getByRole('button', {name: 'Add alpha to Favorites'})
  expect(within(level.closest('td')!).getAllByRole('button')).toEqual([level, heart])
})

it('renders dictionary rows at tablet widths where CSS hides the table', async () => {
  const mediaQuery = window.matchMedia('(max-width: 860px)')
  vi.spyOn(window, 'matchMedia').mockImplementation(query => ({
    ...mediaQuery, media: query, matches: 820 <= Number(query.match(/max-width: ([0-9]+)px/)?.[1] ?? 0),
  }))
  const {container} = render(<AllWordsPage />, {wrapper: Wrapper})
  await waitFor(() => expect(container.querySelector('.dictionary-row-title strong')?.textContent).toBe('alpha'))
  expect(container.querySelector('table')).toBeNull()
})

it('keeps the latest search results when an older request finishes later', async () => {
  let resolveOld!: (value: WordListResponse) => void
  const oldRequest = new Promise<WordListResponse>(resolve => { resolveOld = resolve })
  vi.mocked(fetchWordList).mockImplementation(params => params?.search === 'alpha'
    ? oldRequest : Promise.resolve(page(params?.search === 'bravo' ? [bravo] : [alpha])))
  render(<AllWordsPage />, {wrapper: Wrapper})
  await screen.findByRole('link', {name: 'alpha'})
  fireEvent.change(screen.getByRole('searchbox', {name: 'Search words'}), {target: {value: 'alpha'}})
  await waitFor(() => expect(fetchWordList).toHaveBeenCalledWith(expect.objectContaining({search: 'alpha'}), {signal: expect.any(AbortSignal)}))
  fireEvent.change(screen.getByRole('searchbox', {name: 'Search words'}), {target: {value: 'bravo'}})
  await screen.findByRole('link', {name: 'bravo'})
  await act(async () => { resolveOld(page([alpha])); await oldRequest })
  expect(screen.getByRole('link', {name: 'bravo'})).toBeTruthy()
  expect(screen.queryByRole('link', {name: 'alpha'})).toBeNull()
})

it('shows the search empty state without pagination and restores pagination after reset', async () => {
  vi.mocked(fetchWordList).mockImplementation(params => Promise.resolve(page(params?.search ? [] : [alpha])))
  render(<AllWordsPage />, {wrapper: Wrapper})
  await screen.findByRole('link', {name: 'alpha'})
  expect(screen.getByText('Page 1 of 1')).toBeTruthy()

  fireEvent.change(screen.getByRole('searchbox', {name: 'Search words'}), {target: {value: 'no match'}})
  await screen.findByText('No words match these filters')
  expect(screen.queryByText('Page 1 of 1')).toBeNull()
  expect(screen.queryAllByRole('combobox', {name: 'Words per page'})).toHaveLength(0)

  fireEvent.click(screen.getByRole('button', {name: 'Reset filters'}))
  await screen.findByRole('link', {name: 'alpha'})
  expect(screen.getByText('Page 1 of 1')).toBeTruthy()
})

it('shows a load error instead of presenting a failed search as an empty library', async () => {
  vi.mocked(fetchWordList).mockRejectedValue(new Error('Network down'))
  render(<AllWordsPage />, {wrapper: Wrapper})
  expect((await screen.findByRole('alert')).textContent).toContain('Failed to load words')
  expect(screen.queryByText('No words yet')).toBeNull()
})

it('reports a failed level update and preserves the previous word level', async () => {
  vi.mocked(updateWordKnowledgeLevel).mockRejectedValue(new Error('Network down'))
  render(<AllWordsPage />, {wrapper: Wrapper})
  await screen.findByRole('link', {name: 'alpha'})
  fireEvent.click(screen.getByRole('button', {name: 'Okay'}))
  fireEvent.click(screen.getByRole('button', {name: 'Strong'}))
  expect((await screen.findByRole('alert')).textContent).toContain('Failed to update word')
  expect(screen.getByRole('button', {name: 'Okay'})).toBeTruthy()
})

it('refreshes other views after a successful level update', async () => {
  vi.mocked(updateWordKnowledgeLevel).mockResolvedValue({...alpha, knowledge_level: 4})
  queryClient.setQueryData(queryKeys.word(alpha.id), alpha)
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
  render(<AllWordsPage />, {wrapper: Wrapper})
  await screen.findByRole('link', {name: 'alpha'})
  fireEvent.click(screen.getByRole('button', {name: 'Okay'}))
  fireEvent.click(screen.getByRole('button', {name: 'Strong'}))
  await waitFor(() => {
    expect(invalidate).toHaveBeenCalledWith({queryKey: queryKeys.words})
    expect(invalidate).toHaveBeenCalledWith({queryKey: queryKeys.stats})
    expect(invalidate).toHaveBeenCalledWith({queryKey: queryKeys.wordList, refetchType: 'none'})
    expect(queryClient.getQueryData<Word>(queryKeys.word(alpha.id))?.knowledge_level).toBe(4)
  })
})

it('keeps selected words when another word rating changes', async () => {
  vi.mocked(fetchWordList).mockResolvedValue(page([alpha, bravo]))
  vi.mocked(updateWordKnowledgeLevel).mockResolvedValue({...bravo, knowledge_level: 4})
  render(<AllWordsPage />, {wrapper: Wrapper})
  fireEvent.click(await screen.findByRole('checkbox', {name: 'Select alpha'}))
  const row = screen.getByRole('link', {name: 'bravo'}).closest('tr')!
  fireEvent.click(within(row).getByRole('button', {name: 'Okay'}))
  fireEvent.click(screen.getByRole('button', {name: 'Strong'}))
  await waitFor(() => expect(within(row).getByRole('button', {name: 'Strong'})).toBeTruthy())
  expect((screen.getByRole('checkbox', {name: 'Select alpha'}) as HTMLInputElement).checked).toBe(true)
  expect(screen.getByText('1 selected')).toBeTruthy()
})

it.each([false, true])('keeps each word locked until its own rating save finishes (mobile=%s)', async mobile => {
  if (mobile) {
    const original = window.matchMedia('(max-width: 860px)')
    vi.spyOn(window, 'matchMedia').mockImplementation(query => ({...original, media: query, matches: true}))
  }
  vi.mocked(fetchWordList).mockResolvedValue(page([alpha, bravo]))
  let finishAlpha!: (value: Word) => void
  let finishBravo!: (value: Word) => void
  vi.mocked(updateWordKnowledgeLevel).mockImplementation(wordId => new Promise(resolve => {
    if (wordId === alpha.id) finishAlpha = resolve
    else finishBravo = resolve
  }))
  const {container} = render(<AllWordsPage />, {wrapper: Wrapper})
  const selector = mobile ? '.dictionary-word-row' : 'tr.word-row'
  await waitFor(() => expect(container.querySelectorAll(selector).length).toBe(2))
  const rows = Array.from(container.querySelectorAll<HTMLElement>(selector))
  for (const row of rows) {
    if (mobile) fireEvent.click(row.querySelector('.dictionary-row-disclosure')!)
    fireEvent.click(within(row).getByRole('button', {name: mobile ? /Knowledge level for .*: Okay/ : 'Okay'}))
    fireEvent.click(screen.getByRole('button', {name: 'Strong'}))
  }
  if (mobile) fireEvent.click(rows[0].querySelector('.dictionary-row-disclosure')!)
  const alphaRating = await within(rows[0]).findByRole('button', {name: mobile ? /Knowledge level for .*: Strong/ : 'Strong'})
  expect((alphaRating as HTMLButtonElement).disabled).toBe(true)
  await waitFor(() => expect(updateWordKnowledgeLevel).toHaveBeenCalledWith(bravo.id, 4, 'manual'))
  await act(async () => { finishBravo({...bravo, knowledge_level: 4}) })
  expect((alphaRating as HTMLButtonElement).disabled).toBe(true)
  if (mobile) expect(rows[1].querySelector('.dictionary-row-disclosure')?.getAttribute('aria-description')).toBe('Knowledge level: Strong')
  else expect((within(rows[1]).getByRole('button', {name: 'Strong'}) as HTMLButtonElement).disabled).toBe(false)
  fireEvent.click(alphaRating)
  expect(screen.queryByRole('group', {name: 'Knowledge level'})).toBeNull()
  expect(updateWordKnowledgeLevel).toHaveBeenCalledTimes(2)
  expect(batchUpdateWords).not.toHaveBeenCalled()
  await act(async () => { finishAlpha({...alpha, knowledge_level: 4}) })
  expect((within(rows[0]).getByRole('button', {name: mobile ? /Knowledge level for .*: Strong/ : 'Strong'}) as HTMLButtonElement).disabled).toBe(false)
})

it('prevents individual rating saves while a bulk update is pending', async () => {
  let finish!: (value: {updated: number}) => void
  vi.mocked(batchUpdateWords).mockImplementation(() => new Promise(resolve => { finish = resolve }))
  render(<AllWordsPage />, {wrapper: Wrapper})
  fireEvent.click(await screen.findByRole('checkbox', {name: 'Select alpha'}))
  fireEvent.change(screen.getByRole('combobox', {name: 'Set level'}), {target: {value: '4'}})
  fireEvent.click(screen.getByRole('button', {name: 'Apply'}))
  expect((screen.getByRole('button', {name: 'Okay'}) as HTMLButtonElement).disabled).toBe(true)
  await act(async () => { finish({updated: 1}) })
  expect((screen.getByRole('button', {name: 'Strong'}) as HTMLButtonElement).disabled).toBe(false)
})

it('resets the bulk list scroll after delayed and cached page changes', async () => {
  let finish!: (value: WordListResponse) => void
  const pending = new Promise<WordListResponse>(resolve => { finish = resolve })
  vi.mocked(fetchWordList).mockImplementation(async params => params?.page === 2
    ? pending : {...page([alpha]), total: 2, total_pages: 2})
  const {container} = render(<AllWordsPage />, {wrapper: Wrapper})
  const list = container.querySelector('.all-words-page')!
  await screen.findByRole('button', {name: 'Add alpha to Favorites'})
  list.scrollTop = 700
  fireEvent.click(screen.getByRole('button', {name: 'Next page'}))
  list.scrollTop = 300
  await act(async () => finish({...page([bravo]), page: 2, total: 2, total_pages: 2}))
  await screen.findByRole('button', {name: 'Add bravo to Favorites'})
  expect(list.scrollTop).toBe(0)
  list.scrollTop = 500
  fireEvent.click(screen.getByRole('button', {name: 'Previous page'}))
  await screen.findByRole('button', {name: 'Add alpha to Favorites'})
  expect(list.scrollTop).toBe(0)
})
