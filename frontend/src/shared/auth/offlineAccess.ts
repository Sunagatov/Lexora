const KEY = 'lexora-offline-access'
const MAX_OFFLINE_AGE = 7 * 24 * 60 * 60 * 1000

export function rememberOfflineAccess() {
  localStorage.setItem(KEY, String(Date.now()))
}

export function revokeOfflineAccess() {
  localStorage.removeItem(KEY)
}

export function hasOfflineAccess() {
  const checkedAt = Number(localStorage.getItem(KEY))
  const age = Date.now() - checkedAt
  return checkedAt > 0 && age >= 0 && age < MAX_OFFLINE_AGE
}
