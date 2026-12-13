import {act, fireEvent, render, screen, waitFor} from '@testing-library/react'
import {expect, it, vi} from 'vitest'
import {RecallPractice} from '../components/RecallPractice'
import type {Word} from '@/features/words/types/wordTypes'

const words = [
  {id: 12, language: 'en', term: 'train', translation_language: 'ru', translation_entries: ['поезд']},
  {id: 17, language: 'en', term: 'platform', translation_language: 'ru', translation_entries: ['перрон']},
] as Word[]

it('reveals each answer separately and records the self-rated outcomes', async () => {
  const recordOutcome = vi.fn().mockResolvedValue(undefined)
  const onClose = vi.fn()
  render(<RecallPractice words={words} onClose={onClose} recordOutcome={recordOutcome} />)

  expect(screen.getByRole('heading', {name: 'train'})).toBeTruthy()
  expect(screen.queryByText('поезд')).toBeNull()
  expect(screen.queryByRole('button', {name: 'Recalled'})).toBeNull()
  fireEvent.click(screen.getByRole('button', {name: 'Reveal answer'}))
  expect(screen.getByText('поезд')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', {name: 'Recalled'}))
  await screen.findByRole('heading', {name: 'platform'})
  expect(screen.queryByText('перрон')).toBeNull()
  fireEvent.click(screen.getByRole('button', {name: 'Reveal answer'}))
  fireEvent.click(screen.getByRole('button', {name: 'Missed'}))

  expect(await screen.findByText('1 of 2 recalled')).toBeTruthy()
  expect(recordOutcome.mock.calls.map(([id, recalled, timestamp]) => [id, recalled, Number.isFinite(Date.parse(timestamp))]))
    .toEqual([[12, true, true], [17, false, true]])
  fireEvent.click(screen.getByRole('button', {name: 'Done'}))
  expect(onClose).toHaveBeenCalledOnce()
})

it('sends the same timestamp and outcome after a save failure and ignores duplicate clicks', async () => {
  let finish = () => {}
  const pending = new Promise<void>(resolve => { finish = resolve })
  const recordOutcome = vi.fn().mockRejectedValueOnce(new Error('Could not save')).mockReturnValueOnce(pending)
  render(<RecallPractice words={words.slice(0, 1)} onClose={vi.fn()} recordOutcome={recordOutcome} />)

  fireEvent.click(screen.getByRole('button', {name: 'Reveal answer'}))
  fireEvent.click(screen.getByRole('button', {name: 'Missed'}))
  await screen.findByRole('alert')
  const retry = screen.getByRole('button', {name: 'Retry'})
  fireEvent.click(retry)
  fireEvent.click(retry)
  expect(recordOutcome).toHaveBeenCalledTimes(2)
  expect(recordOutcome.mock.calls[1]).toEqual(recordOutcome.mock.calls[0])
  expect(screen.queryByText('0 of 1 recalled')).toBeNull()
  await act(async () => finish())
  await waitFor(() => expect(screen.getByText('0 of 1 recalled')).toBeTruthy())
})

it('sets up at most ten answerable words', () => {
  const word = words[0]
  const practiceWords = [
    {...word, id: 100, term: 'without a translation', translation_entries: []},
    ...Array.from({length: 11}, (_, index) => ({...word, id: index + 1})),
  ]
  render(<RecallPractice words={practiceWords} onClose={vi.fn()} recordOutcome={vi.fn()} />)

  expect(screen.getByRole('status').textContent).toBe('Word 1 of 10')
  expect(screen.getByRole('heading', {name: 'train'})).toBeTruthy()
})

it('masks every whole occurrence without leaking translations and checks a typed answer', async () => {
  const card = {...words[0], example_entries: ['EN: Train travel is easier by train than by car.\nRU: Поезд.'],
    synonym_entries: ['rail service'], confusable_entries: [{value: 'tram', explanation: 'Usually runs in streets.'}]}
  const save = vi.fn().mockResolvedValue(undefined)
  render(<RecallPractice words={[card]} onClose={vi.fn()} recordOutcome={save} />)
  fireEvent.click(screen.getByRole('button', {name: 'Context'}))
  expect(screen.getByText('_____ travel is easier by _____ than by car.')).toBeTruthy()
  expect(screen.queryByText(/Поезд|rail service|tram/)).toBeNull()
  expect(screen.queryByRole('button', {name: /Pronounce/})).toBeNull()
  const guess = screen.getByRole('textbox')
  fireEvent.change(guess, {target: {value: ' TRAIN '}})
  fireEvent.submit(guess.closest('form')!)
  expect(screen.getByText('Exact match')).toBeTruthy()
  expect(screen.getByText(/rail service/)).toBeTruthy()
  expect(screen.getByText(/Usually runs in streets/)).toBeTruthy()
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', {name: 'Recalled'}))
  await screen.findByText('1 of 1 recalled')
  expect(save).toHaveBeenCalledOnce()
})

it('avoids partial matches and supports listening without revealing the term in the play label', () => {
  const card = {...words[0], example_entries: ['EN: The trainer left.']}
  render(<RecallPractice words={[card]} onClose={vi.fn()} recordOutcome={vi.fn()} />)
  expect(screen.getByRole('button', {name: 'Context'}).hasAttribute('disabled')).toBe(true)
  fireEvent.click(screen.getByRole('button', {name: 'Listen'}))
  expect(screen.queryByText('train')).toBeNull()
  fireEvent.click(screen.getByRole('button', {name: 'Play word'}))
  expect(screen.getByText('Audio unavailable')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', {name: 'Recall'}))
  expect(screen.getByText('train')).toBeTruthy()
})
