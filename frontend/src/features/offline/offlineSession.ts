import {ApiError} from '@/shared/api/apiError'
import {networkRequest} from '@/shared/api/http'
import {hasOfflineAccess} from '@/shared/auth/offlineAccess'
import {CSRF_TOKEN_STORAGE_KEY} from '@/shared/auth/storage'
import {isIOSApp} from '@/shared/platform'
import {withOfflineLock} from './storage'

export const deferredLogoutKey = 'lexora-offline-logout'

export async function finishDeferredLogout() {
  await withOfflineLock(async () => {
    // Another tab may have completed the sign-out while we waited.
    if (!localStorage.getItem(deferredLogoutKey)) return
    try {
      // Native requests need a fresh CSRF token after local sign-out.
      const session = isIOSApp
        ? await networkRequest<{csrf_token: string}>('/auth/session', {signal: AbortSignal.timeout(10_000)})
        : undefined
      await networkRequest('/auth/logout', {
        method: 'POST',
        signal: AbortSignal.timeout(10_000),
        headers: session ? {'X-CSRF-Token': session.csrf_token} : undefined,
      })
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 401)) throw error
    }
    localStorage.removeItem(deferredLogoutKey)
  })
}

export function retryDeferredLogout() {
  if (navigator.onLine && localStorage.getItem(deferredLogoutKey)) {
    // A network connection need not mean Lexora is reachable. Keep the marker on failure.
    void finishDeferredLogout().catch(() => {})
  }
}

// A delayed response from before sign-out must not renew access or overwrite a new login.
export async function readCurrentSession(signal: AbortSignal) {
  const previousToken = localStorage.getItem(CSRF_TOKEN_STORAGE_KEY)
  const hadAccess = hasOfflineAccess()
  const changed = (receivedToken?: string) => {
    const current = localStorage.getItem(CSRF_TOKEN_STORAGE_KEY)
    return localStorage.getItem(deferredLogoutKey) !== null || (hadAccess && !hasOfflineAccess())
      || (current !== previousToken && current !== receivedToken)
  }
  try {
    const session = await networkRequest<{authenticated: boolean; csrf_token: string}>('/auth/session', {signal})
    return changed(session.csrf_token) ? undefined : session
  } catch (error) {
    if (changed()) return
    throw error
  }
}
