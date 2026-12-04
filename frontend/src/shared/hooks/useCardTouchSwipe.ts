import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react'
import {HORIZONTAL_SWIPE_DISTANCE} from '@/shared/lib/cardSwipe'

type Axis = 'horizontal' | 'vertical' | 'scroll'
type Options = {
  disabled: boolean
  exclude: string
  allowVertical?: (target: Element) => boolean
  onStart: () => void
  onMove: (x: number, y: number) => void
  onReset: () => void
  onCommit: (x: number, y: number) => void
}

/** Native, non-passive horizontal ownership is needed in iOS WebViews too.
 * Pointer capture alone can be cancelled by the browser's scroll recognition. */
export function useCardTouchSwipe(options: Options) {
  const [element, ref] = useState<HTMLElement | null>(null)
  const latest = useRef(options)
  const seenTouch = useRef(false)
  const suppressUntil = useRef(0)
  const blockCurrent = useRef<(() => void) | null>(null)
  useLayoutEffect(() => {
    latest.current = options
    if (options.disabled) blockCurrent.current?.()
  })
  useEffect(() => {
    if (!element) return
    let active: {id: number; x: number; y: number; axis: Axis | null; vertical: boolean; blocked: boolean} | null = null
    const point = (list: TouchList, id: number) => Array.from(list).find(t => t.identifier === id)
    const reset = () => { active = null; latest.current.onReset() }
    blockCurrent.current = () => { if (active) active.blocked = true }
    function intent(x: number, y: number) {
      if (!active || active.axis) return
      const ax = Math.abs(x), ay = Math.abs(y)
      if (ay >= 8 && ay >= ax) active.axis = active.vertical ? 'vertical' : 'scroll'
      else if (ax >= 8 && ax >= ay * 1.25) active.axis = 'horizontal'
    }
    function start(event: TouchEvent) {
      seenTouch.current = true
      latest.current.onStart()
      if (event.touches.length !== 1) { if (active) suppressUntil.current = performance.now() + 450; reset(); return }
      reset()
      suppressUntil.current = 0
      const target = event.target
      if (!(target instanceof Element) || !element?.contains(target) || target.closest(latest.current.exclude)) return
      const touch = event.touches[0]
      if (touch.clientX < 24 || touch.clientX > window.innerWidth - 24) return
      active = {id: touch.identifier, x: touch.clientX, y: touch.clientY, axis: null,
        vertical: !latest.current.disabled && !!latest.current.allowVertical?.(target), blocked: latest.current.disabled}
    }
    function move(event: TouchEvent) {
      if (!active) return
      if (event.touches.length !== 1) { suppressUntil.current = performance.now() + 450; reset(); return }
      const touch = point(event.touches, active.id)
      if (!touch) return
      active.blocked ||= latest.current.disabled
      const x = touch.clientX - active.x, y = touch.clientY - active.y
      intent(x, y)
      if (!active.blocked && (active.axis === 'horizontal' || active.axis === 'vertical')) {
        if (event.cancelable) event.preventDefault()
        latest.current.onMove(x, y)
      }
    }
    function end(event: TouchEvent) {
      if (!active) return
      const touch = point(event.changedTouches, active.id)
      if (!touch) return
      const x = touch.clientX - active.x, y = touch.clientY - active.y
      intent(x, y)
      const previous = active
      reset()
      const dragged = Math.max(Math.abs(x), Math.abs(y)) >= 8
      if (dragged) suppressUntil.current = performance.now() + 450
      const horizontal = previous.axis === 'horizontal'
        && Math.abs(x) >= HORIZONTAL_SWIPE_DISTANCE && Math.abs(x) > Math.abs(y) * 1.15
      const vertical = previous.axis === 'vertical' && Math.abs(y) > Math.abs(x) * 1.25
      if (!previous.blocked && !latest.current.disabled && (horizontal || vertical)) {
        if (event.cancelable) event.preventDefault()
        latest.current.onCommit(x, y)
      }
    }
    function cancel() { if (active) suppressUntil.current = performance.now() + 450; reset() }
    function click(event: MouseEvent) {
      if (event.detail > 0 && performance.now() < suppressUntil.current) {
        event.preventDefault(); event.stopImmediatePropagation()
      }
    }
    element.addEventListener('touchstart', start, {passive: true})
    element.addEventListener('touchmove', move, {passive: false})
    element.addEventListener('touchend', end, {passive: false})
    element.addEventListener('touchcancel', cancel, {passive: true})
    element.addEventListener('click', click, true)
    return () => {
      blockCurrent.current = null
      element.removeEventListener('touchstart', start)
      element.removeEventListener('touchmove', move)
      element.removeEventListener('touchend', end)
      element.removeEventListener('touchcancel', cancel)
      element.removeEventListener('click', click, true)
    }
  }, [element])
  return {ref, ownsTouch: useCallback(() => seenTouch.current, [])}
}
