import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {createMemoryRouter, RouterProvider} from 'react-router-dom'
import {router as productionRouter} from '@/app/router'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import * as wordsApi from '@/features/words/api/wordsApi'
import {fetchTopics, fetchTopicSidebarStats} from '@/features/topics/api/topicsApi'
import {DEFAULT_WORD_PROGRESS_SOURCE} from '@/features/words/model/wordDomain'
import type {Word} from '@/features/words/types/wordTypes'
import {queryKeys} from '@/app/queryKeys'

vi.mock('@/features/words/api/wordsApi')
vi.mock('@/features/topics/api/topicsApi')
vi.mock('@/app/layout/AppLayout', async () => {
  const {Outlet} = await import('react-router-dom')
  return {AppLayout: () => <Outlet context={{drawerOpen: false, setDrawerOpen: () => {}}} />}
})

const alpha: Word = {
  id: 11, term: 'alpha', language: 'en', topic_ids: [], definition: 'The first letter.',
  pronunciation_ipa: '/ˈælfə/', pronunciation_audio_url: null, image_url: null,
  cefr_level: 'B1', part_of_speech: 'noun', knowledge_level: 3, register: null,
  frequency_rank: null, countability: null, pattern: null, verb_form: null,
  translation_entries: ['альфа', 'первый'], translation_groups: {ru: ['альфа', 'первый']},
  example_entries: ['Alpha comes first.\nАльфа идёт первой.', 'Another example.'],
  example_count: 2, example_target_count: 3, example_status: 'partial', needs_example_enrichment: true,
  synonym_entries: [], antonym_entries: [], collocation_entries: [], confusable_entries: [],
  notes: null, is_active: true, deleted_at: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
}
const beta = {...alpha, id: 27, term: 'beta', translation_entries: ['бета'], translation_groups: {ru: ['бета']}}
const response = (words: Word[]) => ({words, total: 200, page: 2, page_size: 50, total_pages: 4, ordered_ids: [11, 27]})
const disclosure = (term: string) => screen.getByRole('button', {name: new RegExp(`^${term} `)})
const row = (term: string) => disclosure(term).closest('article')!
function rating(term: string, label: string) { return screen.getByRole('button', {name: `Knowledge level for ${term}: ${label}`}) }

describe.each([
  {entry: '/', scroller: '.word-collection-scroll', progressSource: DEFAULT_WORD_PROGRESS_SOURCE},
  {entry: '/words', scroller: '.all-words-page', progressSource: 'manual'},
])('production All Words route $entry', ({entry, scroller, progressSource}) => {
beforeEach(() => {
  vi.resetAllMocks()
  const media = window.matchMedia('(max-width: 860px)')
  vi.spyOn(window, 'matchMedia').mockImplementation(query => ({...media, media: query, matches: query.includes('860px')}))
  vi.mocked(fetchTopics).mockResolvedValue([])
  vi.mocked(fetchTopicSidebarStats).mockResolvedValue({total_words: 200, topic_counts: {}, topic_progress: {}})
  vi.mocked(wordsApi.fetchWordList).mockResolvedValue(response([alpha, beta]))
  vi.mocked(wordsApi.fetchWordKnowledgeSummary).mockResolvedValue({total: 200, scope_total: 200, level_counts: {3: 200}})
  vi.mocked(wordsApi.fetchWord).mockImplementation(async id => id === 11 ? alpha : beta)
  vi.mocked(wordsApi.updateWord).mockResolvedValue({...alpha, is_favorite: true})
})

async function setup(state?: Record<string, unknown>) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}, mutations: {retry: false}}})
  client.setQueryData(queryKeys.publicConfig, {trash_retention_days: 30})
  const router = createMemoryRouter(productionRouter.routes, {initialEntries: [{pathname: entry, search: '?page=2&level=3&sort=term-asc&search=al', state}]})
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
  await waitFor(() => expect(document.querySelectorAll('.dictionary-word-row')).toHaveLength(2))
  return {client, router}
}

function pointerDrag(target: HTMLElement, end: number, dy = 0) {
  target.closest('article')!.setPointerCapture = vi.fn()
  for (const [type, x, y] of [['pointerdown', 120, 100], ['pointermove', end, 100 + dy], ['pointerup', end, 100 + dy]] as const) {
    const event = new Event(type, {bubbles: true})
    Object.assign(event, {pointerType: 'mouse', pointerId: 1, isPrimary: true, button: 0, buttons: 1, clientX: x, clientY: y})
    fireEvent(target, event)
  }
}

it('shows one meaning and pronunciation with the heart beside the speaker when collapsed', async () => {
  await setup()
  expect(disclosure('alpha').textContent).toContain('альфа')
  expect(disclosure('alpha').textContent).toContain('ˈælfə')
  expect(screen.queryByText('первый')).toBeNull()
  expect(screen.queryByRole('link', {name: 'Open word page'})).toBeNull()
  expect(disclosure('alpha').getAttribute('aria-description')).toBe('Knowledge level: Okay')
  expect(within(row('alpha')).queryByRole('img', {name: /Knowledge level/})).toBeNull()
  const speaker = screen.getByRole('button', {name: 'Pronounce alpha'})
  const heart = screen.getByRole('button', {name: 'Add alpha to Favorites'})
  expect(within(row('alpha')).getAllByRole('button')).toEqual([disclosure('alpha'), speaker, heart])
  expect(row('alpha').querySelector('.word-card-expand-btn, .word-card-footer')).toBeNull()
  expect(disclosure('alpha').querySelector('button, a, svg')).toBeNull()
})

it('toggles a favorite without opening or rating the word and keeps one heart when expanded', async () => {
  const {router} = await setup()
  const heart = screen.getByRole('button', {name: 'Add alpha to Favorites'})
  await userEvent.click(heart)
  await waitFor(() => expect(wordsApi.updateWord).toHaveBeenCalledExactlyOnceWith(11, {is_favorite: true}))
  await waitFor(() => expect(heart.getAttribute('aria-busy')).toBe('false'))
  expect(heart.getAttribute('aria-pressed')).toBe('true')
  expect(disclosure('alpha').getAttribute('aria-expanded')).toBe('false')
  expect(wordsApi.updateWordKnowledgeLevel).not.toHaveBeenCalled()
  expect(router.state.location.pathname).toBe(entry)
  fireEvent.click(disclosure('alpha'))
  expect(within(row('alpha')).getByRole('button', {name: /Favorites/})).toBe(heart)
})

it('uses Enter and Space for one disclosure at a time and renders every stored meaning/example', async () => {
  await setup()
  const user = userEvent.setup()
  disclosure('alpha').focus()
  await user.keyboard('{Enter}')
  expect(disclosure('alpha').getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByText('альфа · первый')).toBeTruthy()
  expect(screen.getByText('Another example.')).toBeTruthy()
  expect(screen.getByText('The first letter.')).toBeTruthy()
  expect(screen.getByText('B1')).toBeTruthy()
  expect(document.getElementById(disclosure('alpha').getAttribute('aria-controls')!)).toBeTruthy()
  await user.keyboard(' ')
  expect(disclosure('alpha').getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(disclosure('alpha'))
  fireEvent.click(disclosure('beta'))
  expect(disclosure('alpha').getAttribute('aria-expanded')).toBe('false')
  expect(disclosure('beta').getAttribute('aria-expanded')).toBe('true')
  expect(screen.getAllByRole('link', {name: 'Open word page'})).toHaveLength(1)
})

it.each(['explicit Back', 'browser Back'])('restores filters, page, scroll and the stable expanded ID via %s', async mode => {
  const {router} = await setup()
  fireEvent.click(disclosure('alpha'))
  const list = document.querySelector(scroller)!
  list.scrollTop = 777
  const before = router.state.location.search
  fireEvent.click(screen.getByRole('link', {name: 'Open word page'}))
  await screen.findByRole('heading', {name: 'alpha'})
  expect(router.state.location.state.returnTo).toMatchObject({pathname: entry, search: before, scrollTop: 777, expandedWordId: 11})
  expect(router.state.location.state.wordList.ids).toEqual([11, 27])
  if (mode === 'explicit Back') fireEvent.click(screen.getByRole('button', {name: 'Back'}))
  else await act(async () => { await router.navigate(-1) })
  await screen.findByRole('button', {name: /^alpha /})
  expect(router.state.location.search).toBe(before)
  expect(disclosure('alpha').getAttribute('aria-expanded')).toBe('true')
  const restored = document.querySelector(scroller)!
  expect(restored.scrollTop).toBe(777)
  restored.scrollTop = 222
  fireEvent.click(disclosure('alpha'))
  expect(restored.scrollTop).toBe(222)
  expect(disclosure('alpha').getAttribute('aria-expanded')).toBe('false')
})

it('keeps expansion attached to the ID across reordering and clears it when that ID leaves the visible page', async () => {
  const {client, router} = await setup()
  fireEvent.click(disclosure('alpha'))
  await act(async () => { client.setQueriesData({queryKey: queryKeys.wordList}, response([beta, alpha])) })
  await waitFor(() => expect(document.querySelector('.dictionary-row-title')?.textContent).toContain('beta'))
  expect(disclosure('alpha').getAttribute('aria-expanded')).toBe('true')
  await act(async () => { client.setQueriesData({queryKey: queryKeys.wordList}, response([beta])) })
  await waitFor(() => expect(disclosure('beta').getAttribute('aria-expanded')).toBe('false'))
  await waitFor(() => expect(router.state.location.state.wordListExpandedId).toBeNull())
})

it.each([true, false])('keeps the accessible description and level pill consistent after a save (success=%s)', async success => {
  if (success) vi.mocked(wordsApi.updateWordKnowledgeLevel).mockResolvedValue({...alpha, knowledge_level: 4})
  else vi.mocked(wordsApi.updateWordKnowledgeLevel).mockRejectedValue(new Error('synthetic rejection'))
  await setup()
  fireEvent.click(disclosure('alpha'))
  fireEvent.click(rating('alpha', 'Okay'))
  fireEvent.click(screen.getByRole('button', {name: 'Strong'}))
  const label = success ? 'Strong' : 'Okay'
  if (!success) await screen.findByRole('alert')
  await waitFor(() => expect(rating('alpha', label)).toBeTruthy())
  expect(disclosure('alpha').getAttribute('aria-description')).toBe(`Knowledge level: ${label}`)
  expect(disclosure('alpha').getAttribute('aria-expanded')).toBe('true')
  expect(wordsApi.updateWordKnowledgeLevel).toHaveBeenCalledExactlyOnceWith(11, 4, progressSource)
})

it('rates a summary swipe right=Strong and left=Parked without expanding, then accepts a real tap', async () => {
  vi.mocked(wordsApi.updateWordKnowledgeLevel).mockImplementation(async (id, level) => ({...(id === 11 ? alpha : beta), knowledge_level: level}))
  await setup()
  pointerDrag(disclosure('alpha'), 230)
  fireEvent.click(disclosure('alpha'), {detail: 1})
  await waitFor(() => expect(wordsApi.updateWordKnowledgeLevel).toHaveBeenCalledWith(11, 4, progressSource))
  expect(disclosure('alpha').getAttribute('aria-expanded')).toBe('false')
  await waitFor(() => expect(disclosure('alpha').getAttribute('aria-description')).toBe('Knowledge level: Strong'))
  pointerDrag(disclosure('beta'), 25)
  fireEvent.click(disclosure('beta'), {detail: 1})
  await waitFor(() => expect(wordsApi.updateWordKnowledgeLevel).toHaveBeenCalledWith(27, 5, progressSource))
  expect(disclosure('beta').getAttribute('aria-expanded')).toBe('false')
  fireEvent.pointerDown(disclosure('alpha'), {pointerType: 'mouse', isPrimary: true, pointerId: 2, button: 0})
  fireEvent.click(disclosure('alpha'), {detail: 1})
  expect(disclosure('alpha').getAttribute('aria-expanded')).toBe('true')
  expect(wordsApi.updateWordKnowledgeLevel).toHaveBeenCalledTimes(2)
})

it('leaves vertical drags native and suppresses the incidental summary click', async () => {
  await setup()
  const event = new Event('pointermove', {bubbles: true, cancelable: true})
  Object.assign(event, {pointerType: 'touch', pointerId: 1, isPrimary: true, clientX: 125, clientY: 180})
  pointerDrag(disclosure('alpha'), 125, 100)
  fireEvent.click(disclosure('alpha'), {detail: 1})
  expect(disclosure('alpha').getAttribute('aria-expanded')).toBe('false')
  expect(wordsApi.updateWordKnowledgeLevel).not.toHaveBeenCalled()
  fireEvent(disclosure('alpha'), event)
  expect(event.defaultPrevented).toBe(false)
})

it('keeps speaker, favorite, menu, picker and word link outside disclosure and swipe gestures', async () => {
  const speak = vi.fn()
  Object.defineProperty(window, 'speechSynthesis', {configurable: true, value: {cancel: vi.fn(), speak}})
  vi.stubGlobal('SpeechSynthesisUtterance', class {constructor(public text: string) {} lang = ''; rate = 1 })
  const {router} = await setup()
  fireEvent.click(disclosure('alpha'))
  const controls = [screen.getByRole('button', {name: 'Pronounce alpha'}),
    screen.getByRole('button', {name: 'Add alpha to Favorites'}),
    screen.getByRole('button', {name: 'Actions for alpha'}), rating('alpha', 'Okay'),
    screen.getByRole('link', {name: 'Open word page'})]
  for (const control of controls) {
    expect(disclosure('alpha').contains(control)).toBe(false)
    pointerDrag(control, 230)
  }
  expect(wordsApi.updateWordKnowledgeLevel).not.toHaveBeenCalled()
  fireEvent.click(controls[0])
  expect(speak).toHaveBeenCalledWith(expect.objectContaining({text: 'alpha', lang: 'en-GB'}))
  fireEvent.click(controls[1])
  await waitFor(() => expect(wordsApi.updateWord).toHaveBeenCalledWith(11, {is_favorite: true}))
  fireEvent.click(controls[2])
  expect(screen.getByRole('dialog')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', {name: 'Close word actions'}))
  fireEvent.click(controls[3])
  expect(screen.getByRole('dialog', {name: 'Knowledge level'})).toBeTruthy()
  fireEvent.click(screen.getByRole('button', {name: 'Close knowledge selector'}))
  expect(disclosure('alpha').getAttribute('aria-expanded')).toBe('true')
  expect(router.state.location.pathname).toBe(entry)
  vi.unstubAllGlobals()
})


it('uses the same compact cards in Favorites through the production router', async () => {
  const {router} = await setup()
  await act(async () => { await router.navigate('/favorites') })
  await waitFor(() => expect(document.querySelectorAll('.dictionary-word-row')).toHaveLength(2))
  expect(document.querySelector('.word-card')).toBeNull()
})

})
