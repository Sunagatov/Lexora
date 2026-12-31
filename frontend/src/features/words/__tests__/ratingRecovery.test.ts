import {beforeEach, expect, it, vi} from 'vitest'
import {deleteWord, enrichWord, updateWord, updateWordKnowledgeLevel} from '../api/wordsApi'
import {request} from '@/shared/api/http'
import {ApiError} from '@/shared/api/apiError'

vi.mock('@/shared/api/http', () => ({request: vi.fn(), buildRequestHeaders: () => new Headers({'X-Lexora-Language': 'en'})}))
beforeEach(() => { vi.mocked(request).mockReset() })

it.each([new DOMException('timed out', 'TimeoutError'), new TypeError('connection dropped'), new ApiError(504, 'gateway timeout')])('confirms a saved rating after an uncertain response without repeating the write: %s', async error => {
  vi.mocked(request).mockRejectedValueOnce(error).mockResolvedValueOnce({id: 1, knowledge_level: 4})
  await expect(updateWordKnowledgeLevel(1, 4, 'smart_review')).resolves.toMatchObject({knowledge_level: 4})
  expect(request).toHaveBeenCalledTimes(2)
  expect(vi.mocked(request).mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal)
  expect(vi.mocked(request).mock.calls.map(([, init]) => init?.method ?? 'GET')).toEqual(['PUT', 'GET'])
  expect(vi.mocked(request).mock.calls[1][1]?.headers).toBe(vi.mocked(request).mock.calls[0][1]?.headers)
})

it('keeps a genuinely unsaved rating as an error', async () => {
  const error = new TypeError('connection dropped')
  vi.mocked(request).mockRejectedValueOnce(error).mockResolvedValueOnce({id: 1, knowledge_level: 1})
  await expect(updateWordKnowledgeLevel(1, 4)).rejects.toBe(error)
})

it.each([401, 403, 404, 409, 422])('does not reinterpret a rejected rating (%s) as a saved change', async status => {
  const error = new ApiError(status, 'Rejected')
  vi.mocked(request).mockRejectedValueOnce(error)
  await expect(updateWordKnowledgeLevel(1, 4)).rejects.toBe(error)
  expect(request).toHaveBeenCalledOnce()
})

it('does not infer that a content edit succeeded from a matching level', async () => {
  const error = new TypeError('connection dropped')
  vi.mocked(request).mockRejectedValueOnce(error)
  await expect(updateWord(1, {term: 'new term', knowledge_level: 4})).rejects.toBe(error)
  expect(vi.mocked(request).mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal)
  expect(request).toHaveBeenCalledOnce()
})

it('holds the word write queue until verification finishes', async () => {
  let resolve!: (value: unknown) => void
  vi.mocked(request).mockRejectedValueOnce(new TypeError('lost response'))
    .mockImplementationOnce(() => new Promise(done => {resolve = done}))
    .mockResolvedValueOnce({id: 1, knowledge_level: 3})
  const rating = updateWordKnowledgeLevel(1, 4)
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2))
  const edit = updateWord(1, {knowledge_level: 3})
  expect(request).toHaveBeenCalledTimes(2)
  resolve({id: 1, knowledge_level: 4})
  await rating
  await edit
  expect(request).toHaveBeenCalledTimes(3)
})

it.each([true, false])('checks a lost favorite response (%s) without repeating the PUT', async is_favorite => {
  vi.mocked(request).mockRejectedValueOnce(new ApiError(504, 'lost response')).mockResolvedValueOnce({id: 1, is_favorite})
  await expect(updateWord(1, {is_favorite})).resolves.toEqual({id: 1, is_favorite})
  expect(vi.mocked(request).mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal)
  expect(vi.mocked(request).mock.calls.map(([, init]) => init?.method ?? 'GET')).toEqual(['PUT', 'GET'])
  expect(vi.mocked(request).mock.calls[1][1]).toMatchObject({signal: expect.any(AbortSignal)})
})

it.each([{id: 1, is_favorite: false}, {id: 2, is_favorite: true}])('rejects a mismatched favorite readback', async saved => {
  const original = new TypeError('offline')
  vi.mocked(request).mockRejectedValueOnce(original).mockResolvedValueOnce(saved)
  await expect(updateWord(1, {is_favorite: true})).rejects.toBe(original)
  expect(request).toHaveBeenCalledTimes(2)
})

it('does not accept a matching favorite flag as proof that an entire edit was saved', async () => {
  const error = new TypeError('lost response')
  vi.mocked(request).mockRejectedValueOnce(error)
  await expect(updateWord(1, {term: 'new term', is_favorite: true})).rejects.toBe(error)
  expect(request).toHaveBeenCalledOnce()
})

it('bounds deletion and enrichment without automatically repeating either request', async () => {
  const error = new DOMException('Timed out', 'TimeoutError')
  vi.mocked(request).mockRejectedValue(error)
  await expect(deleteWord(1)).rejects.toBe(error)
  await expect(enrichWord('sample')).rejects.toBe(error)
  expect(request).toHaveBeenCalledTimes(2)
  for (const [, init] of vi.mocked(request).mock.calls) expect(init?.signal).toBeInstanceOf(AbortSignal)
})
