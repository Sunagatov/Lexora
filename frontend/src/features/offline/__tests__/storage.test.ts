import {writeMixState} from '../storage'

it('aborts queued writes when the next IndexedDB request throws synchronously', async () => {
  const failure = new DOMException('Cannot clone the progress record', 'DataCloneError')
  const put = vi.fn().mockReturnValueOnce({}).mockImplementationOnce(() => { throw failure })
  const tx = {objectStore: () => ({put}), abort: vi.fn()}
  const request = {result: {transaction: () => tx}, onsuccess: () => {}}
  vi.stubGlobal('indexedDB', {open: () => request})
  try {
    const save = writeMixState({version: 1, nextId: -1, words: [], topics: [], changes: [], savedAt: ''})
    request.onsuccess()
    await expect(save).rejects.toBe(failure)
    expect(tx.abort).toHaveBeenCalledOnce()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('counts only active words from the matching library in device mix statistics', async () => {
  vi.resetModules()
  const storage = await import('../storage')
  const put = vi.fn()
  const tx = {objectStore: () => ({put}), oncomplete: () => {}}
  const request = {result: {transaction: () => tx}, onsuccess: () => {}}
  vi.stubGlobal('indexedDB', {open: () => request})
  try {
    const words = [{id: 1, language: 'en', is_active: true}, {id: 2, language: 'en', is_active: false},
      {id: 3, language: 'es', is_active: true}, {id: 4, language: 'en', is_active: true, deleted_at: '2026-11-01'}]
    const items = words.map(word => ({word_id: word.id, is_completed: word.id !== 1}))
    const save = storage.writeMixState({words, mixes: {en: {items}, es: {items}}} as unknown as import('../types').Replica)
    request.onsuccess()
    await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(2))
    tx.oncomplete()
    await save
    expect(put).toHaveBeenCalledWith({en: {total: 1, completed: 0}, es: {total: 1, completed: 1}}, 'mix-progress')
  } finally {
    vi.unstubAllGlobals()
  }
})
