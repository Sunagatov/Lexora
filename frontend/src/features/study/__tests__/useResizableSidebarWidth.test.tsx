import {fireEvent, render, screen} from '@testing-library/react'
import {useResizableSidebarWidth} from '../hooks/useResizableSidebarWidth'

function Sidebar() {
  const {sidebarWidth, handleSidebarResizeDown} = useResizableSidebarWidth()
  return <div role="separator" onPointerDown={handleSidebarResizeDown}>{sidebarWidth}</div>
}

it('resizes only for the pointer that started the drag and restores the previous cursor', () => {
  document.body.style.cursor = 'wait'
  try {
    const {unmount} = render(<Sidebar />)
    const bar = screen.getByRole('separator')
    fireEvent.pointerDown(bar, {pointerId: 2, button: 0, clientX: 200})
    fireEvent.pointerMove(window, {pointerId: 3, clientX: 380})
    expect(bar.textContent).toBe('300')
    fireEvent.pointerUp(window, {pointerId: 3})
    fireEvent.pointerMove(window, {pointerId: 2, clientX: 240})
    expect(bar.textContent).toBe('340')
    fireEvent.pointerCancel(window, {pointerId: 2})
    expect(document.body.style.cursor).toBe('wait')
    fireEvent.pointerDown(bar, {pointerId: 2, button: 0, clientX: 200})
    unmount()
    expect(document.body.style.cursor).toBe('wait')
  } finally { document.body.style.cursor = '' }
})

it('keeps resizing usable when the browser refuses preference storage', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('Denied') })
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Full') })
  render(<Sidebar />)
  const bar = screen.getByRole('separator')
  fireEvent.pointerDown(bar, {pointerId: 1, button: 0, clientX: 200})
  fireEvent.pointerMove(window, {pointerId: 1, clientX: 900})
  fireEvent.pointerUp(window, {pointerId: 1})
  expect(bar.textContent).toBe('520')
})
