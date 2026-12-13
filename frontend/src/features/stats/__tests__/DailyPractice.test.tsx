import {fireEvent, render, screen} from '@testing-library/react'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {DailyPractice} from '../components/DailyPractice'
import {loadDueRecallWords, saveRecallAttempt} from '../model/recallHistory'

vi.mock('../model/recallHistory', () => ({
  loadDueRecallWords: vi.fn(), saveRecallAttempt: vi.fn(), syncRecallAttempts: async () => {},
  recallHistoryQueryKey: ['history'],
}))

it('starts daily practice with a fresh deck on each visit and keeps its catalogue binding', async () => {
  vi.mocked(loadDueRecallWords).mockResolvedValueOnce([{
    id: 3, term: 'desk', translation_entries: ['стол'], language: 'en', recallCatalogEpoch: 'epoch',
  } as Awaited<ReturnType<typeof loadDueRecallWords>>[number]]).mockResolvedValueOnce([])
  const client = new QueryClient()
  const open = () => render(<QueryClientProvider client={client}><DailyPractice onClose={vi.fn()} /></QueryClientProvider>)
  const page = open()
  await screen.findByRole('heading', {name: 'desk'})
  fireEvent.click(screen.getByRole('button', {name: 'Reveal answer'}))
  fireEvent.click(screen.getByRole('button', {name: 'Missed'}))
  await screen.findByText('0 of 1 recalled')
  expect(saveRecallAttempt).toHaveBeenCalledWith(expect.objectContaining({wordId: 3, recalled: false, catalogEpoch: 'epoch'}))
  page.unmount()
  open()
  await screen.findByText(/All caught up/)
})
