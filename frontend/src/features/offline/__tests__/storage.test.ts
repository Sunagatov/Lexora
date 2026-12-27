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
