import {setVoice} from '../model/voice'

it('selects natural voices by locale and avoids network-only voices offline', () => {
  const voices = [
    {name: 'Claire Premium', lang: 'fr-FR', localService: true},
    {name: 'Alex', lang: 'en-GB', localService: true},
    {name: 'Ava Natural', lang: 'en_GB', localService: false},
  ]
  vi.stubGlobal('speechSynthesis', {getVoices: () => voices})
  try {
    vi.stubGlobal('navigator', {onLine: true})
    const sample = {} as SpeechSynthesisUtterance
    setVoice(sample, 'en-GB')
    expect(sample.voice).toBe(voices[2])
    vi.stubGlobal('navigator', {onLine: false})
    setVoice(sample, 'en-GB')
    expect(sample.voice).toBe(voices[1])
  } finally {
    vi.unstubAllGlobals()
  }
})
