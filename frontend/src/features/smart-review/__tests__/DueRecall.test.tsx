import {act, fireEvent, render, screen} from '@testing-library/react'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {DueRecall} from '../components/DueRecall'
import {loadDueRecallWords, saveRecallAttempt} from '@/features/stats/model/recallHistory'
import type {Word} from '@/features/words/types/wordTypes'

vi.mock('@/features/stats/model/recallHistory', () => ({
  loadDueRecallWords: vi.fn(),
  saveRecallAttempt: vi.fn(async () => {}),
  syncRecallAttempts: vi.fn(async () => {}),
  recallHistoryQueryKey: ['recall-history'],
}))

it('keeps an active deck stable through a background vocabulary refresh', async () => {
  const cards = ['first card', 'second card', 'third card'].map((term, index) => ({
    id: index + 1, term, language: 'en', translation_language: 'ru', translation_entries: ['test translation'],
  })) as (Word & {translation_language: 'ru'})[]
  vi.mocked(loadDueRecallWords).mockResolvedValueOnce(cards).mockResolvedValueOnce(cards.slice(1))
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}})
  render(<QueryClientProvider client={client}><DueRecall onClose={vi.fn()} /></QueryClientProvider>)
  await screen.findByRole('heading', {name: 'first card'})
  fireEvent.click(screen.getByRole('button', {name: 'Reveal answer'}))
  fireEvent.click(screen.getByRole('button', {name: 'Recalled'}))
  await screen.findByRole('heading', {name: 'second card'})
  await act(async () => { await client.invalidateQueries({queryKey: ['due-recall']}) })
  expect(screen.getByRole('heading', {name: 'second card'})).toBeDefined()
  fireEvent.click(screen.getByRole('button', {name: 'Reveal answer'}))
  fireEvent.click(screen.getByRole('button', {name: 'Recalled'}))
  await screen.findByRole('heading', {name: 'third card'})
  expect(vi.mocked(saveRecallAttempt).mock.calls.map(([answer]) => answer.wordId)).toEqual([1, 2])
})
