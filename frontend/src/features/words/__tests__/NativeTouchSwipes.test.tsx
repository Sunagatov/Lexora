import {fireEvent, render, screen, waitFor} from '@testing-library/react'
import {useWordSwipe} from '@/features/words/hooks/useWordSwipe'
import {useMixSwipe} from '@/features/smart-review/hooks/useMixSwipe'

function Card({save, disabled = false, click = () => {}}: {save: (level: 4 | 5) => void; disabled?: boolean; click?: () => void}) {
  const {offset, ready, dragging, ...events} = useWordSwipe(save, disabled)
  return <article {...events} data-testid="card" data-offset={offset} data-ready={ready} data-dragging={dragging}>
    <a onClick={click}>word</a><button onClick={click}>Favorite</button><input aria-label="excluded" /><button>Pronounce</button><button>Level</button><button>Menu</button><a href="/settings">Settings</a>
  </article>
}
function finger(target: Element, x: number, y: number, id = 1): Touch {
  return {identifier: id, target, clientX: x, clientY: y, pageX: x, pageY: y, screenX: x, screenY: y,
    force: 1, radiusX: 1, radiusY: 1, rotationAngle: 0}
}
function touch(target: Element, type: string, x: number, y = 100, id = 1, second = false) {
  const point = finger(target, x, y, id)
  const event = new TouchEvent(type, {bubbles: true, cancelable: true,
    touches: type === 'touchend' || type === 'touchcancel' ? [] : second ? [point, finger(target, x + 30, y, 2)] : [point], changedTouches: [point]})
  fireEvent(target, event)
  return event
}
function pointer(target: Element, type: string, x: number, kind = 'touch') {
  const event = new Event(type, {bubbles: true})
  Object.assign(event, {pointerId: 1, pointerType: kind, isPrimary: true, clientX: x, clientY: 100, button: 0, buttons: type === 'pointerup' ? 0 : 1})
  fireEvent(target, event)
}

it.each([[144, 4], [56, 5]] as const)('uses genuine TouchEvents and the 44px release threshold (%s)', (end, level) => {
  const save = vi.fn(), click = vi.fn()
  render(<Card save={save} click={click} />)
  const card = screen.getByTestId('card'), link = screen.getByText('word')
  pointer(link, 'pointerdown', 100)
  touch(link, 'touchstart', 100)
  pointer(link, 'pointermove', end)
  expect(touch(link, 'touchmove', end).defaultPrevented).toBe(true)
  pointer(card, 'pointerup', end)
  touch(link, 'touchend', end)
  expect(save).toHaveBeenCalledExactlyOnceWith(level)
  expect(card.getAttribute('data-offset')).toBe('0')
  fireEvent.click(link, {detail: 1})
  expect(click).not.toHaveBeenCalled()
  fireEvent.click(link, {detail: 0})
  expect(click).toHaveBeenCalledOnce()
  touch(link, 'touchstart', 100); touch(link, 'touchend', 100)
  fireEvent.click(link, {detail: 1})
  expect(click).toHaveBeenCalledTimes(2)
})

it('leaves tap and vertical-first scrolling native, even when the finger turns sideways', () => {
  const save = vi.fn(), click = vi.fn()
  render(<Card save={save} click={click} />)
  const link = screen.getByText('word')
  touch(link, 'touchstart', 100)
  expect(touch(link, 'touchmove', 101, 120).defaultPrevented).toBe(false)
  expect(touch(link, 'touchmove', 180, 120).defaultPrevented).toBe(false)
  touch(link, 'touchend', 180, 120)
  expect(save).not.toHaveBeenCalled()
  touch(link, 'touchstart', 100); touch(link, 'touchend', 100)
  fireEvent.click(link, {detail: 1})
  expect(click).toHaveBeenCalledOnce()
})

it.each(['short', 'cancel', 'pinch', 'edge', 'excluded', 'pending'] as const)('discards %s gestures', reason => {
  const save = vi.fn(), click = vi.fn()
  render(<Card save={save} click={click} disabled={reason === 'pending'} />)
  const target = reason === 'excluded' ? screen.getByRole('textbox') : screen.getByText('word')
  touch(target, 'touchstart', reason === 'edge' ? 10 : 100)
  touch(target, 'touchmove', reason === 'short' ? 143 : 150)
  if (reason === 'pinch') touch(target, 'touchstart', 150, 100, 1, true)
  touch(target, reason === 'cancel' ? 'touchcancel' : 'touchend', reason === 'short' ? 143 : 150)
  expect(save).not.toHaveBeenCalled()
  expect(screen.getByTestId('card').getAttribute('data-offset')).toBe('0')
})

it('uses final release coordinates, tracks the initiating finger and commits once', () => {
  const save = vi.fn()
  render(<Card save={save} />)
  const target = screen.getByText('word')
  touch(target, 'touchstart', 100)
  touch(target, 'touchmove', 120)
  touch(target, 'touchend', 144, 100, 2)
  expect(save).not.toHaveBeenCalled()
  touch(target, 'touchend', 144)
  touch(target, 'touchend', 144)
  expect(save).toHaveBeenCalledExactlyOnceWith(4)
})

it('discards a gesture interrupted by a pending save, even if saving finishes before release', () => {
  const save = vi.fn()
  const view = render(<Card save={save} />)
  const target = screen.getByText('word')
  touch(target, 'touchstart', 100); touch(target, 'touchmove', 145)
  view.rerender(<Card save={save} disabled />)
  view.rerender(<Card save={save} />)
  touch(target, 'touchend', 150)
  expect(save).not.toHaveBeenCalled()
})

it('keeps controls tappable and mouse fallback available after a real touch', () => {
  const save = vi.fn(), click = vi.fn()
  render(<Card save={save} click={click} />)
  const button = screen.getByRole('button', {name: 'Favorite'}), card = screen.getByTestId('card')
  touch(button, 'touchstart', 100); touch(button, 'touchend', 100)
  fireEvent.click(button, {detail: 1})
  expect(click).toHaveBeenCalledOnce()
  card.setPointerCapture = vi.fn()
  pointer(card, 'pointerdown', 100, 'mouse'); pointer(card, 'pointermove', 160, 'mouse'); pointer(card, 'pointerup', 160, 'mouse')
  expect(save).toHaveBeenCalledExactlyOnceWith(4)
})

function Mix({save, scrollable = false}: {save: (action: 3 | 4 | 5 | 'skip') => void; scrollable?: boolean}) {
  const {events} = useMixSwipe(save, false)
  return <article {...events}><div data-mix-scrollable={scrollable ? 'true' : undefined}>review text</div></article>
}
it.each([[144, 100, 4], [56, 100, 5], [100, 20, 3], [100, 180, 'skip']] as const)('retains Daily Mix action (%s,%s)', (x, y, action) => {
  const save = vi.fn()
  render(<Mix save={save} />)
  const target = screen.getByText('review text')
  touch(target, 'touchstart', 100); touch(target, 'touchmove', x, y); touch(target, 'touchend', x, y)
  expect(save).toHaveBeenCalledExactlyOnceWith(action)
})
it('preserves native long-example scrolling and allows horizontal review ratings', () => {
  const save = vi.fn()
  render(<Mix save={save} scrollable />)
  const target = screen.getByText('review text')
  touch(target, 'touchstart', 100)
  expect(touch(target, 'touchmove', 100, 180).defaultPrevented).toBe(false)
  touch(target, 'touchend', 100, 180)
  expect(save).not.toHaveBeenCalled()
  touch(target, 'touchstart', 100); touch(target, 'touchmove', 144); touch(target, 'touchend', 144)
  expect(save).toHaveBeenCalledExactlyOnceWith(4)
})


it.each([['right', 180], ['left', 40]] as const)('previews and cancels a native %s drag without opening', async (_, end) => {
  const save = vi.fn(), click = vi.fn()
  render(<Card save={save} click={click} />)
  const card = screen.getByTestId('card'), link = screen.getByText('word')
  touch(link, 'touchstart', 100)
  touch(link, 'touchmove', end)
  await waitFor(() => expect(card.dataset.dragging).toBe('true'))
  expect(card.dataset.offset).toBe(String(end - 100))
  touch(link, 'touchcancel', end)
  touch(link, 'touchend', end)
  pointer(card, 'pointerup', end)
  fireEvent.click(link, {detail: 1})
  expect(save).not.toHaveBeenCalled()
  expect(click).not.toHaveBeenCalled()
  expect(card.dataset.dragging).toBe('false')
  expect(card.dataset.offset).toBe('0')
})

it.each(['Favorite', 'Pronounce', 'Level', 'Menu', 'Settings'])('leaves native drags and subsequent taps on %s alone', label => {
  const save = vi.fn()
  render(<Card save={save} />)
  const control = screen.getByText(label)
  for (const end of [180, 40]) {
    pointer(control, 'pointerdown', 100)
    touch(control, 'touchstart', 100)
    expect(touch(control, 'touchmove', end).defaultPrevented).toBe(false)
    touch(control, 'touchend', end)
    pointer(control, 'pointerup', end)
    expect(screen.getByTestId('card').dataset.dragging).toBe('false')
  }
  expect(save).not.toHaveBeenCalled()
  touch(control, 'touchstart', 100); touch(control, 'touchend', 100)
  expect(fireEvent.click(control, {detail: 1})).toBe(true)
})

it.each([143, 57])('does not save or open after a native short drag ending at %s', end => {
  const save = vi.fn(), click = vi.fn()
  render(<Card save={save} click={click} />)
  const link = screen.getByText('word')
  touch(link, 'touchstart', 100); touch(link, 'touchmove', end); touch(link, 'touchend', end)
  fireEvent.click(link, {detail: 1})
  expect(save).not.toHaveBeenCalled()
  expect(click).not.toHaveBeenCalled()
})
