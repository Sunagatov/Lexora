import {request} from '@/shared/api/http'
import {ApiError} from '@/shared/api/apiError'
import {CSRF_TOKEN_STORAGE_KEY} from '@/shared/auth/storage'
import {rememberOfflineAccess, revokeOfflineAccess} from '@/shared/auth/offlineAccess'

export async function login(password: string): Promise<void> {
  const data = await request<{ok: boolean; csrf_token: string}>('/auth/login', {method: 'POST', body: JSON.stringify({password})})
  localStorage.setItem(CSRF_TOKEN_STORAGE_KEY, data.csrf_token)
  rememberOfflineAccess()
}

async function endSession(path: string): Promise<boolean> {
  try { await request<{ok: boolean}>(path, {method: 'POST'}) }
  catch (error) { if (error instanceof ApiError && error.status === 499) return false; throw error }
  localStorage.removeItem(CSRF_TOKEN_STORAGE_KEY)
  revokeOfflineAccess()
  return true
}

export function logout(): Promise<boolean> { return endSession('/auth/logout') }
export function logoutAll(): Promise<boolean> { return endSession('/auth/logout-all') }

export async function bootstrapSession(): Promise<boolean> {
  try {
    const data = await request<{authenticated: boolean; csrf_token: string}>('/auth/session')
    if (data.csrf_token) localStorage.setItem(CSRF_TOKEN_STORAGE_KEY, data.csrf_token)
    if (data.authenticated && data.csrf_token) rememberOfflineAccess()
    return data.authenticated
  } catch (error) {
    if (!(error instanceof ApiError) || (error.status === 401 || error.status === 403)) {
      localStorage.removeItem(CSRF_TOKEN_STORAGE_KEY)
    }
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) revokeOfflineAccess()
    return false
  }
}
