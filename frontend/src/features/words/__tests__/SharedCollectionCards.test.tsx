import {act, fireEvent, render, screen, waitFor} from '@testing-library/react'
import {createMemoryRouter, RouterProvider} from 'react-router-dom'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {router as productionRouter} from '@/app/router'
import * as wordsApi from '@/features/words/api/wordsApi'
import * as topicsApi from '@/features/topics/api/topicsApi'
import * as reviewApi from '@/features/smart-review/api/smartReviewApi'
import type {Word} from '@/features/words/types/wordTypes'
import {queryKeys} from '@/app/queryKeys'

vi.mock('@/features/words/api/wordsApi')
vi.mock('@/features/topics/api/topicsApi')
vi.mock('@/features/smart-review/api/smartReviewApi')
vi.mock('@/app/layout/AppLayout', async () => {
  const {Outlet} = await import('react-router-dom')
  return {AppLayout: () => <Outlet context={{drawerOpen: false, setDrawerOpen: () => {}}} />} 
})

const alpha: Word = {
  id: 11, term: 'alpha', language: 'en', topic_ids: [3], knowledge_level: 3, is_favorite: true,
  translation_entries: ['альфа', 'первый'], example_entries: ['Alpha comes first.'], definition: null,
  pronunciation_ipa: '/ˈælfə/', pronunciation_audio_url: null, image_url: null,
  part_of_speech: 'noun', cefr_level: 'B1', register: null, countability: null,
  frequency_rank: null, verb_form: null, pattern: null, notes: null,
  synonym_entries: [], antonym_entries: [], collocation_entries: [], confusable_entries: [],
  example_count: 1, example_target_count: 3, example_status: 'partial', needs_example_enrichment: true,
  is_active: true, deleted_at: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
}
const topics = [
  {id: 1, name: 'Parent', slug: 'parent', parent_topic_id: null},
  {id: 2, name: 'Child', slug: 'child', parent_topic_id: 1},
  {id: 3, name: 'Subtopic', slug: 'subtopic', parent_topic_id: 2},
].map(t => ({...t, description: null, is_active: true, created_at: '2026-01-01', updated_at: '2026-01-01'}))

beforeEach(() => {
  vi.resetAllMocks()
  const media = window.matchMedia('(max-width: 860px)')
  vi.spyOn(window, 'matchMedia').mockImplementation(query => ({...media, media: query, matches: query.includes('860px')}))
  localStorage.setItem('lexora-word-mix-view', 'list')
  vi.mocked(topicsApi.fetchTopics).mockResolvedValue(topics)
  vi.mocked(topicsApi.fetchTopicSidebarStats).mockResolvedValue({total_words: 2, topic_counts: {1: 2, 2: 2, 3: 2}, topic_progress: {}})
})
async function setup(entry: string, strong = false) {
  const first = {...alpha, knowledge_level: strong ? 4 as const : 3 as const}
  const words = [first, {...alpha, id: 27, term: 'beta'}]
  vi.mocked(wordsApi.fetchWords).mockResolvedValue(words)
  vi.mocked(wordsApi.fetchWordList).mockResolvedValue({words, total: 2, page: 1, page_size: 50, total_pages: 1, ordered_ids: [11, 27]})
  vi.mocked(wordsApi.fetchWordKnowledgeSummary).mockResolvedValue({total: 2, scope_total: 2, level_counts: {3: 2}})
  vi.mocked(wordsApi.fetchWord).mockImplementation(async id => words.find(word => word.id === id)!)
  vi.mocked(wordsApi.updateWordKnowledgeLevel).mockImplementation(async (id, level) => ({...words.find(word => word.id === id)!, knowledge_level: level}))
  vi.mocked(reviewApi.fetchSmartReview).mockResolvedValue({
    id: 99, generated_at: '2026-12-09T00:00:00Z', expires_at: '2027-12-09T00:00:00Z', is_active: true,
    total_count: 2, completed_count: 0,
    items: words.map((word, i) => ({id: i + 101, word_id: word.id, position: i, is_completed: false, completed_at: null, word})),
  })
  vi.mocked(reviewApi.completeSmartReviewItem).mockImplementation(async itemId => ({queue_id: 99, item_id: itemId, completed_count: 1, completed_at: '2026-12-09T12:00:00Z'}))
  const client = new QueryClient({defaultOptions: {queries: {retry: false}, mutations: {retry: false}}})
  client.setQueryData(queryKeys.publicConfig, {trash_retention_days: 30})
  const router = createMemoryRouter(productionRouter.routes, {initialEntries: [entry]})
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
  await screen.findByRole('button', {name: /^alpha /})
  return router
}

it.each(['/', '/words', '/favorites', '/topics/parent', '/topics/child', '/topics/subtopic', '/smart-review'])(
  'renders compact cards and preserves word-page return context on the real %s route', async entry => {
    const router = await setup(entry)
    expect(document.querySelector('.word-card')).toBeNull()
    expect(document.querySelectorAll('.dictionary-word-row')).toHaveLength(2)
    const summary = screen.getByRole('button', {name: /^alpha /})
    fireEvent.click(summary)
    expect(summary.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('альфа · первый')).toBeTruthy()
    expect(screen.getAllByRole('link', {name: 'Open word page'})).toHaveLength(1)
    const scroller = document.querySelector('.word-collection-scroll, .all-words-page')!
    scroller.scrollTop = 280
    fireEvent.click(screen.getByRole('link', {name: 'Open word page'}))
    await screen.findByRole('heading', {name: 'alpha'})
    expect(router.state.location.state.returnTo).toMatchObject({pathname: entry, scrollTop: 280, expandedWordId: 11})
    if (entry.startsWith('/topics/')) expect(router.state.location.state.fromTopicSlug).toBe(entry.split('/').pop())
    fireEvent.click(screen.getByRole('button', {name: 'Back'}))
    await screen.findByRole('button', {name: /^alpha /})
    expect(router.state.location.pathname).toBe(entry)
    expect(screen.getByRole('button', {name: /^alpha /}).getAttribute('aria-expanded')).toBe('true')
    expect(document.querySelector('.word-collection-scroll, .all-words-page')!.scrollTop).toBe(280)
  },
)

it('records a same-level review swipe and completes its Daily Word Mix item exactly once', async () => {
  await setup('/smart-review', true)
  const summary = screen.getByRole('button', {name: /^alpha /}), row = summary.closest('article')!
  row.setPointerCapture = vi.fn()
  await act(async () => {
    for (const [type, x] of [['pointerdown', 100], ['pointermove', 180], ['pointerup', 180]] as const) {
      const event = new Event(type, {bubbles: true})
      Object.assign(event, {pointerType: 'mouse', pointerId: 1, isPrimary: true, button: 0, buttons: 1, clientX: x, clientY: 100})
      fireEvent(summary, event)
    }
    fireEvent.click(summary, {detail: 1})
  })
  await waitFor(() => expect(wordsApi.updateWordKnowledgeLevel).toHaveBeenCalledExactlyOnceWith(11, 4, 'smart_review'))
  await waitFor(() => expect(reviewApi.completeSmartReviewItem).toHaveBeenCalledTimes(1))
  expect(vi.mocked(reviewApi.completeSmartReviewItem).mock.calls[0][0]).toBe(101)
  expect(summary.getAttribute('aria-expanded')).toBe('false')
})
