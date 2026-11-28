import {useEffect, useId, useRef, useState} from 'react'
import {createPortal} from 'react-dom'
import {MAX_BACKUP_PASSWORD_LENGTH, MIN_BACKUP_PASSWORD_LENGTH} from './backupCrypto'

export function BackupPasswordDialog({mode, onSubmit, onClose}: {
  mode: 'export' | 'restore'
  onSubmit: (password: string) => Promise<void>
  onClose: () => void
}) {
  const title = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const exporting = mode === 'export'

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  async function submit() {
    if (busy) return
    if (exporting && password !== confirmation) {
      setError('The passwords do not match.')
      return
    }
    setError('')
    setBusy(true)
    try {
      await onSubmit(password)
      onClose()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not open the offline backup.')
    } finally { setBusy(false) }
  }

  return createPortal(
    <dialog ref={dialog} className="offline-dialog" aria-labelledby={title} onCancel={event => {
      event.stopPropagation()
      event.preventDefault()
      if (!busy) onClose()
    }}>
      <h2 id={title}>{exporting ? 'Protect offline backup' : 'Unlock offline backup'}</h2>
      <p>{exporting ? 'Use at least 12 characters and keep the password to restore this backup.'
        : 'Enter the password you chose when exporting this backup.'}</p>
      <form className="offline-backup-form" onSubmit={event => { event.preventDefault(); void submit() }}>
        <label>Backup password
          <input type="password" autoComplete={exporting ? 'new-password' : 'off'}
            autoCapitalize="none" spellCheck={false} required
            minLength={exporting ? MIN_BACKUP_PASSWORD_LENGTH : undefined} maxLength={MAX_BACKUP_PASSWORD_LENGTH}
            value={password} onChange={event => setPassword(event.target.value)} disabled={busy} />
        </label>
        {exporting && <label>Confirm backup password
          <input type="password" autoComplete="new-password" autoCapitalize="none" spellCheck={false} required
            minLength={MIN_BACKUP_PASSWORD_LENGTH} maxLength={MAX_BACKUP_PASSWORD_LENGTH}
            value={confirmation} onChange={event => setConfirmation(event.target.value)} disabled={busy} />
        </label>}
        {error && <p className="offline-error" role="alert">{error}</p>}
        <div className="offline-dialog-actions">
          <button type="submit" disabled={busy}>{busy ? (exporting ? 'Encrypting…' : 'Unlocking…')
            : (exporting ? 'Export backup' : 'Preview backup')}</button>
          <button type="button" onClick={onClose} disabled={busy}>Cancel</button>
        </div>
      </form>
    </dialog>, document.body)
}
