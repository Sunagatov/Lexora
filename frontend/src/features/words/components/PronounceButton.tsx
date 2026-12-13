import {useEffect, useRef, useState} from 'react'
import {languageProfile} from '@/features/languages/api'
import {setVoice} from '../model/voice'
import type {Word} from '../types/wordTypes'

export function PronounceButton({word, hiddenTerm = false}: {word: Word; hiddenTerm?: boolean}) {
  const audio = useRef<HTMLAudioElement | null>(null)
  const [error, setError] = useState(false)
  useEffect(() => () => {
    audio.current?.pause()
    audio.current = null
    window.speechSynthesis?.cancel()
  }, [word.id])
  function speak() {
    if (!window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') {
      setError(true)
      return
    }
    const utterance = new SpeechSynthesisUtterance(word.term)
    setVoice(utterance, languageProfile(word.language).locale)
    utterance.rate = .92
    utterance.onerror = (event) => {
      if (event.error !== 'interrupted' && event.error !== 'canceled') setError(true)
    }
    window.speechSynthesis.speak(utterance)
  }
  function play() {
    setError(false)
    audio.current?.pause()
    audio.current = null
    window.speechSynthesis?.cancel()
    if (!word.pronunciation_audio_url || !navigator.onLine) {
      speak()
      return
    }
    const recording = new Audio(word.pronunciation_audio_url)
    audio.current = recording
    const fallBack = () => {
      if (audio.current !== recording) return
      audio.current = null
      recording.pause()
      speak()
    }
    recording.addEventListener('error', fallBack, {once: true})
    void recording.play().catch(fallBack)
  }
  return <div className="mix-audio">
    <button type="button" onClick={play} aria-label={hiddenTerm ? 'Play word' : `Pronounce ${word.term}`}>
      <svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
        <path d="M4 9h4l5-5v16l-5-5H4zM16 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14" />
      </svg>
    </button>
    {error && <span role="status">Audio unavailable</span>}
  </div>
}
