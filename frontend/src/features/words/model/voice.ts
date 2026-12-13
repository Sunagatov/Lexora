// Pick the best installed voice for the learning locale. Do this on play
// because the browser may finish discovering voices after the page loads.
export function setVoice(utterance: SpeechSynthesisUtterance, locale: string) {
  utterance.lang = locale
  const base = locale.split('-')[0].toLowerCase()
  const score = (voice: SpeechSynthesisVoice) =>
    Number(voice.lang.replace('_', '-').toLowerCase() === locale.toLowerCase()) * 8 +
    Number(/natural|enhanced|premium|neural/i.test(voice.name)) * 4 +
    Number(voice.localService) * 2 + Number(!!voice.default)
  const voices = window.speechSynthesis?.getVoices?.() ?? []
  const best = voices.filter(voice => voice.lang.toLowerCase().split(/[-_]/)[0] === base &&
    (navigator.onLine || voice.localService)).sort((a, b) => score(b) - score(a))[0]
  if (best) utterance.voice = best
}
