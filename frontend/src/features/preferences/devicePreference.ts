import {useSyncExternalStore} from 'react'

// Device-only choices must outlive a settings screen even if storage is full.
export function createDevicePreference<T extends string>(key: string, parse: (raw: string | null) => T) {
  const listeners = new Set<() => void>()
  let unsaved: T | undefined

  function snapshot() {
    if (unsaved !== undefined) return parse(unsaved)
    try { return parse(localStorage.getItem(key)) }
    catch { return parse(null) }
  }

  function notify() {
    listeners.forEach(listener => listener())
  }

  function storageChanged(event: StorageEvent) {
    if (event.key !== key && event.key !== null) return
    unsaved = undefined
    notify()
  }

  function subscribe(listener: () => void) {
    if (!listeners.size) window.addEventListener('storage', storageChanged)
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (!listeners.size) window.removeEventListener('storage', storageChanged)
    }
  }

  function set(value: T) {
    try {
      localStorage.setItem(key, value)
      unsaved = undefined
    } catch { unsaved = value }
    notify()
  }

  function usePreference() {
    return [useSyncExternalStore(subscribe, snapshot), set] as const
  }

  return {usePreference, set}
}
