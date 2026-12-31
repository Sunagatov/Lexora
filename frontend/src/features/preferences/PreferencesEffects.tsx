import { useCallback, useEffect, useLayoutEffect, useSyncExternalStore } from 'react'
import { routes } from '@/app/routes'
import { useMatch } from 'react-router-dom'
import { useIsMutating, useQueryClient } from '@tanstack/react-query'
import { offlineStatus, subscribeOffline } from '@/features/offline/offline'
import { guardLanguageChanges, usePreferences, loadPreferences, preferencesSnapshot } from './api'

const isOffline = () => offlineStatus().offline

export function PreferencesEffects() {
  const preferences = usePreferences()
  const editing = !!useMatch(routes.editWordPattern)
  const client = useQueryClient()
  const pending = useIsMutating() > 0
  const offline = useSyncExternalStore(subscribeOffline, isOffline)
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () =>
      document.documentElement.setAttribute(
        'color-scheme',
        preferences.theme === 'system' ? (media.matches ? 'dark' : 'light') : preferences.theme,
      )
    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [preferences.theme])
  const blocked = useCallback(() => editing || client.isMutating() > 0
    || !!document.querySelector('[role="dialog"], dialog[open]'), [editing, client])
  useLayoutEffect(() => guardLanguageChanges(blocked), [blocked])

  useEffect(() => {
    const refresh = () => {
      if (!blocked()) void loadPreferences()
    }
    // Server recovery can happen without a browser online event.
    if (!offline && preferencesSnapshot().status === 'error') refresh()
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
    }
  }, [offline, pending, blocked])
  return null
}
