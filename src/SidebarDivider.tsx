import { useLayoutEffect, useRef, useState } from 'react'

const storageKey = 'form-cad-sidebar-ratio'

export function SidebarDivider() {
  const grip = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: number; x: number; width: number } | null>(null)
  const [total, setTotal] = useState(0)
  const [ratio, setRatio] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(storageKey))
      if (saved > 0 && saved < 1) return saved
    } catch { /* Storage may be disabled. */ }
    return null
  })

  // Measure the usable workspace, excluding the device's safe areas.
  useLayoutEffect(() => {
    const studio = grip.current!.parentElement!
    const observer = new ResizeObserver(() => setTotal(studio.clientWidth))
    setTotal(studio.clientWidth)
    observer.observe(studio)
    return () => observer.disconnect()
  }, [])

  const scale = matchMedia('(pointer: coarse) and (min-width: 1500px)').matches ? 1.75 : 1
  const min = Math.min(280 * scale, total * 0.45)
  const max = Math.max(min, Math.min(total * 0.65, total - 350 * scale))
  const clamp = (width: number) => Math.min(max, Math.max(min, width))
  const initial = Math.min(460 * scale, Math.max(328 * scale, total * 0.36))
  const width = clamp(ratio == null ? initial : total * ratio)

  useLayoutEffect(() => {
    if (!total) return
    const style = grip.current!.parentElement!.style
    style.setProperty('--chat-width', width + 'px')
    return () => { style.removeProperty('--chat-width') }
  }, [total, width])

  function commit(next: number | null) {
    setRatio(next)
    try {
      if (next == null) localStorage.removeItem(storageKey)
      else localStorage.setItem(storageKey, String(next))
    } catch { /* Keep the width for this session. */ }
  }

  return <div ref={grip} className="sidebar-divider" role="separator" aria-label="Resize Codex panel"
    aria-orientation="vertical" aria-valuemin={Math.round(min)} aria-valuemax={Math.round(max)}
    aria-valuenow={Math.round(width)} aria-valuetext={`${Math.round(width)} pixels wide`} tabIndex={0}
    title="Drag to resize · Double-click to reset"
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0 || !total) return
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { id: event.pointerId, x: event.clientX, width }
    }}
    onPointerMove={event => {
      const start = drag.current
      if (start?.id === event.pointerId && total) setRatio(clamp(start.width + start.x - event.clientX) / total)
    }}
    onLostPointerCapture={event => {
      if (drag.current?.id !== event.pointerId) return
      drag.current = null
      commit(ratio)
    }}
    onDoubleClick={() => commit(null)}
    onKeyDown={event => {
      if (!total) return
      const step = event.shiftKey ? 48 : 16
      const targets: Record<string, number> = { ArrowLeft: width + step, ArrowRight: width - step, Home: min, End: max }
      if (event.key === 'Enter') commit(null)
      else if (Object.hasOwn(targets, event.key)) commit(clamp(targets[event.key]) / total)
      else return
      event.preventDefault()
    }}
  />
}
