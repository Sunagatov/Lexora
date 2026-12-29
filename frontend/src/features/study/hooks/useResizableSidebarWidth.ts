import {useEffect, useRef, useState, type PointerEvent as ReactPointerEvent} from 'react'

const SIDEBAR_WIDTH_KEY = 'study_sidebar_width'
const DEFAULT_SIDEBAR_WIDTH = 300
const MIN_SIDEBAR_WIDTH = 240
const MAX_SIDEBAR_WIDTH = 520

function clampSidebarWidth(width: number) {
  return Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, width))
}

function loadSidebarWidth() {
  try {
    const width = Number.parseInt(localStorage.getItem(SIDEBAR_WIDTH_KEY) ?? '', 10)
    return Number.isFinite(width) ? clampSidebarWidth(width) : DEFAULT_SIDEBAR_WIDTH
  } catch { return DEFAULT_SIDEBAR_WIDTH }
}

export function useResizableSidebarWidth() {
  const [sidebarWidth, setSidebarWidth] = useState(loadSidebarWidth)
  const [isResizing, setIsResizing] = useState(false)
  const releaseDrag = useRef<(() => void) | null>(null)

  useEffect(() => () => releaseDrag.current?.(), [])

  function handleSidebarResizeDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || releaseDrag.current) return
    event.preventDefault()
    const {pointerId, clientX} = event
    const {cursor, userSelect} = document.body.style
    let width = sidebarWidth
    setIsResizing(true)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'

    function move(pointer: PointerEvent) {
      if (pointer.pointerId !== pointerId) return
      width = clampSidebarWidth(sidebarWidth + pointer.clientX - clientX)
      setSidebarWidth(width)
    }

    function finish(pointer: PointerEvent) {
      if (pointer.pointerId !== pointerId) return
      releaseDrag.current?.()
      setIsResizing(false)
      try { localStorage.setItem(SIDEBAR_WIDTH_KEY, String(width)) }
      catch { /* Keep the current width for this visit. */ }
    }

    releaseDrag.current = () => {
      document.body.style.cursor = cursor
      document.body.style.userSelect = userSelect
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      releaseDrag.current = null
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
  }

  return {sidebarWidth, isResizing, handleSidebarResizeDown}
}
