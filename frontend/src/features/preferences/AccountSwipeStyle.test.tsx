import {fireEvent, render, screen} from '@testing-library/react'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {MemoryRouter, Outlet, Route, Routes} from 'react-router-dom'
import {expect, it, vi} from 'vitest'
import {AccountPage} from './AccountPage'
import {updatePreferences} from './api'

vi.mock('./api', async () => ({...await vi.importActual('./api'), updatePreferences: vi.fn()}))

function setup() {
  return render(<QueryClientProvider client={new QueryClient()}><MemoryRouter initialEntries={['/account/study']}>
    <Routes><Route element={<Outlet context={{drawerOpen: false, setDrawerOpen: vi.fn()}} />}>
      <Route path="/account/:section" element={<AccountPage />} />
    </Route></Routes>
  </MemoryRouter></QueryClientProvider>)
}

it('lets users choose a vocabulary swipe style, remembers it, and restores Classic with study defaults', () => {
  const view = setup()
  expect((screen.getByRole('combobox', {name: 'Swipe style'}) as HTMLSelectElement).value).toBe('classic')
  fireEvent.change(screen.getByRole('combobox', {name: 'Swipe style'}), {target: {value: 'slide'}})
  expect(updatePreferences).not.toHaveBeenCalled()
  view.unmount()
  setup()
  expect((screen.getByRole('combobox', {name: 'Swipe style'}) as HTMLSelectElement).value).toBe('slide')
  fireEvent.click(screen.getByRole('button', {name: 'Restore study defaults'}))
  expect((screen.getByRole('combobox', {name: 'Swipe style'}) as HTMLSelectElement).value).toBe('classic')
})
