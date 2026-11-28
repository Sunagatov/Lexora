import {fireEvent, render, screen, waitFor} from '@testing-library/react'
import {BackupPasswordDialog} from '../BackupPasswordDialog'

const password = 'fixture backup password'

it('requires matching confirmation before starting an export', async () => {
  const submit = vi.fn(async () => {})
  const close = vi.fn()
  render(<BackupPasswordDialog mode="export" onSubmit={submit} onClose={close} />)
  fireEvent.change(screen.getByLabelText('Backup password'), {target: {value: password}})
  fireEvent.change(screen.getByLabelText('Confirm backup password'), {target: {value: 'a different passphrase'}})
  fireEvent.click(screen.getByRole('button', {name: 'Export backup'}))
  expect(screen.getByRole('alert').textContent).toBe('The passwords do not match.')
  expect(submit).not.toHaveBeenCalled()

  fireEvent.change(screen.getByLabelText('Confirm backup password'), {target: {value: password}})
  fireEvent.click(screen.getByRole('button', {name: 'Export backup'}))
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1))
  expect(submit).toHaveBeenCalledExactlyOnceWith(password)
})

it('keeps the restore dialog open so an incorrect password can be retried', async () => {
  const submit = vi.fn().mockRejectedValueOnce(new Error('Incorrect password or damaged backup.')).mockResolvedValueOnce(undefined)
  const close = vi.fn()
  render(<BackupPasswordDialog mode="restore" onSubmit={submit} onClose={close} />)
  const input = screen.getByLabelText('Backup password')
  fireEvent.change(input, {target: {value: 'incorrect password'}})
  fireEvent.click(screen.getByRole('button', {name: 'Preview backup'}))
  expect((await screen.findByRole('alert')).textContent).toBe('Incorrect password or damaged backup.')
  expect(close).not.toHaveBeenCalled()

  fireEvent.change(input, {target: {value: password}})
  fireEvent.click(screen.getByRole('button', {name: 'Preview backup'}))
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1))
  expect(submit).toHaveBeenLastCalledWith(password)
})
