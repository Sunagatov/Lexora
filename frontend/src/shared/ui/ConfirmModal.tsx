import {useId, useLayoutEffect, useRef} from 'react'
import {createPortal} from 'react-dom'
import {Button} from '@/shared/components/Button'

type Props = {
  title: string
  message: string
  error?: string | null
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
  pending?: boolean
  onConfirm: () => void
  onCancel: () => void
  onClose?: () => void
}

export function ConfirmModal({
  title,
  message,
  error = null,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
  pending = false,
  onConfirm,
  onCancel,
  onClose,
}: Props) {
  const handleClose = onClose ?? onCancel

  const ref = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const description = useId()

  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])

  return createPortal(
    <dialog
      ref={ref}
      className="modal-overlay"
      aria-labelledby={heading}
      aria-describedby={description}
      onCancel={event => {
        event.preventDefault()
        if (!pending) handleClose()
      }}
      onClick={event => {
        if (!pending && event.target === event.currentTarget) handleClose()
      }}
    >
      <div className="modal">
        <h2 id={heading} className="modal-title">{title}</h2>
        <p id={description} className="modal-message">{message}</p>
        {error && <p role="alert" className="login-error" style={{textAlign: 'left'}}>{error}</p>}
        <div className="modal-actions">
          {onClose && <Button type="button" variant="tertiary" size="sm" onClick={onClose} disabled={pending}>
            Cancel
          </Button>}
          <Button type="button" variant="secondary" size="sm" onClick={onCancel} disabled={pending}>
            {cancelLabel}
          </Button>
          <Button
            type="button"
            variant={danger ? 'danger' : 'primary'}
            size="sm"
            isLoading={pending}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </dialog>,
    document.body,
  )
}
