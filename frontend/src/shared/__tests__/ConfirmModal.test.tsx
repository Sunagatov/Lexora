import {fireEvent, render, screen} from '@testing-library/react'
import {describe, expect, it, vi} from 'vitest'

import {ConfirmModal} from '@/shared/ui/ConfirmModal'

describe('ConfirmModal', () => {
  it('disables actions while pending', () => {
    const onConfirm = vi.fn()
    const onCancel = vi.fn()

    render(
      <ConfirmModal
        title="Delete?"
        message="This cannot be undone."
        confirmLabel="Delete"
        danger
        pending
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    )

    expect((screen.getByRole('button', {name: 'Cancel'}) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', {name: 'Delete'}) as HTMLButtonElement).disabled).toBe(true)

    fireEvent.click(screen.getByText('This cannot be undone.').closest('.modal-overlay') as Element)
    const dialog = screen.getByRole('dialog')
    fireEvent(dialog, new Event('cancel', {cancelable: true}))
    expect(dialog.hasAttribute('open')).toBe(true)

    expect(onConfirm).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('still allows closing when not pending', () => {
    const onConfirm = vi.fn()
    const onCancel = vi.fn()

    render(
      <ConfirmModal
        title="Delete?"
        message="This cannot be undone."
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    )

    fireEvent.click(screen.getByText('This cannot be undone.').closest('.modal-overlay') as Element)
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
})

it('labels the modal and dismisses without choosing either restore action', () => {
  const restore = vi.fn()
  const close = vi.fn()
  render(<ConfirmModal title="Restore?" message="Choose what to restore." onClose={close}
    onConfirm={restore} onCancel={restore} cancelLabel="Restore topic only" />)
  const dialog = screen.getByRole('dialog', {name: 'Restore?'})
  expect(dialog.getAttribute('aria-describedby')).toBe(screen.getByText('Choose what to restore.').id)
  fireEvent(dialog, new Event('cancel', {cancelable: true}))
  expect(close).toHaveBeenCalledOnce()
  expect(restore).not.toHaveBeenCalled()
})
