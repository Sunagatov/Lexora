import {useEffect, useRef} from 'react'
import {useLocation} from 'react-router-dom'
import {recordUsageEvent, type UsageEventPayload} from '@/features/stats/api/statsApi'
import {languagePreferences} from '@/features/languages/api'
import {redirectIfUnauthorized} from '@/features/auth/lib/redirectIfUnauthorized'

const SESSION_STORAGE_KEY = 'lexora-usage-session-key'
const FLUSH_THRESHOLD_SECONDS = 15
const TICK_INTERVAL_MS = 5000
const IDLE_TIMEOUT_MS = 60_000
const ROTATE_AFTER_GAP_MS = 30 * 60_000

function newKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return `usage_${Date.now()}_${Math.random().toString(16).slice(2)}`
}

function sessionKey(rotate = false) {
  const key = newKey()
  try {
    const stored = !rotate && sessionStorage.getItem(SESSION_STORAGE_KEY)
    if (stored && stored.length >= 8 && stored.length <= 64) return stored
    sessionStorage.setItem(SESSION_STORAGE_KEY, key)
  } catch { /* Usage tracking can continue in memory. */ }
  return key
}

function usageBuffer() {
  const language = languagePreferences().language
  const queue: UsageEventPayload[] = []
  let uploading = false

  async function flush(seconds: number, session: string, route: string | null) {
    // Never change an event after its first send. A failed request may have
    // reached the server, which deduplicates retries by event key.
    if (seconds > 0) {
      const tail = queue[queue.length - 1]
      if (queue.length > 1 && tail.session_key === session && tail.route === route && tail.active_seconds + seconds <= 86_400) {
        tail.active_seconds += seconds
      } else {
        queue.push({event_key: newKey(), session_key: session, route, active_seconds: seconds})
      }
    }
    if (uploading || !queue.length) return
    uploading = true
    try {
      while (queue.length) {
        await recordUsageEvent(queue[0], language)
        queue.shift()
      }
    } catch (error) {
      redirectIfUnauthorized(error)
    } finally {
      uploading = false
    }
  }
  return flush
}

export function UsageTracker() {
  const {pathname} = useLocation()
  const changeRoute = useRef<(path: string) => void>(() => {})

  useEffect(() => {
    const send = usageBuffer()
    let session = sessionKey()
    let route: string | null = null
    let lastActivity = Date.now()
    let lastTick = lastActivity
    let activeMs = 0
    let visible = document.visibilityState === 'visible'

    function accrue(now: number) {
      const end = Math.min(now, lastActivity + IDLE_TIMEOUT_MS)
      if (visible) activeMs += Math.max(0, end - lastTick)
      lastTick = now
    }

    function flush(now = Date.now()) {
      accrue(now)
      const seconds = Math.floor(activeMs / 1000)
      activeMs -= seconds * 1000
      void send(seconds, session, route)
    }

    changeRoute.current = path => {
      flush()
      // Long encoded topic slugs exceed the API's optional route field.
      route = path.length <= 128 ? path : null
    }

    function markActivity() {
      const now = Date.now()
      accrue(now)
      if (now - lastActivity > ROTATE_AFTER_GAP_MS) {
        flush(now)
        session = sessionKey(true)
        activeMs = 0
      }
      lastActivity = now
      visible = document.visibilityState === 'visible'
    }

    function handleVisibilityChange() {
      if (document.visibilityState === 'visible') markActivity()
      else {
        flush()
        visible = false
      }
    }

    function handlePageHide() {
      flush()
      visible = false
    }

    const activityEvents = ['pointerdown', 'keydown', 'touchstart', 'scroll', 'mousemove'] as const
    activityEvents.forEach(name => window.addEventListener(name, markActivity, {passive: true}))
    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('pagehide', handlePageHide)
    window.addEventListener('pageshow', markActivity)
    const timer = window.setInterval(() => {
      const now = Date.now()
      accrue(now)
      if (activeMs >= FLUSH_THRESHOLD_SECONDS * 1000) flush(now)
    }, TICK_INTERVAL_MS)

    return () => {
      activityEvents.forEach(name => window.removeEventListener(name, markActivity))
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('pagehide', handlePageHide)
      window.removeEventListener('pageshow', markActivity)
      window.clearInterval(timer)
      flush()
    }
  }, [])

  useEffect(() => { changeRoute.current(pathname) }, [pathname])
  return null
}
