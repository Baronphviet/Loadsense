import { useEffect, useLayoutEffect, useRef, useState } from 'react'

const STORAGE_KEY = 'loadsense-workspace-chat-width'
// Preserve space for the chat header/composer and the panel's forms and tab controls.
const CHAT_MIN = 350
const PANEL_MIN = 360
const HANDLE_WIDTH = 12

export default function useWorkspaceSplit() {
  const containerRef = useRef(null)
  const dragRef = useRef(null)
  const [containerWidth, setContainerWidth] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [preferredWidth, setPreferredWidth] = useState(() => {
    try {
      const stored = Number(localStorage.getItem(STORAGE_KEY))
      return Number.isFinite(stored) && stored >= CHAT_MIN ? stored : null
    } catch {
      return null
    }
  })

  const maxWidth = Math.max(CHAT_MIN, containerWidth - HANDLE_WIDTH - PANEL_MIN)
  const clamp = width => Math.round(Math.max(CHAT_MIN, Math.min(width, maxWidth)))
  const width = clamp(preferredWidth ?? Math.min(450, Math.max(CHAT_MIN, containerWidth * 0.38)))

  useLayoutEffect(() => {
    const container = containerRef.current
    const observer = new ResizeObserver(([entry]) => {
      setContainerWidth(entry.contentRect.width)
    })
    observer.observe(container)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    try {
      if (preferredWidth === null) localStorage.removeItem(STORAGE_KEY)
      else localStorage.setItem(STORAGE_KEY, String(preferredWidth))
    } catch {
      // Resizing remains usable when browser storage is unavailable.
    }
  }, [preferredWidth])

  useEffect(() => {
    if (!dragging) return
    document.body.classList.add('workspace-resizing')
    const stop = () => {
      dragRef.current = null
      setDragging(false)
    }
    window.addEventListener('blur', stop)
    window.addEventListener('resize', stop)
    return () => {
      document.body.classList.remove('workspace-resizing')
      window.removeEventListener('blur', stop)
      window.removeEventListener('resize', stop)
    }
  }, [dragging])

  const stopDrag = event => {
    dragRef.current = null
    setDragging(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  return {
    containerRef,
    width,
    separatorProps: {
      role: 'separator',
      tabIndex: 0,
      'aria-label': 'Độ rộng khung Agent Chat',
      'aria-orientation': 'vertical',
      'aria-valuemin': CHAT_MIN,
      'aria-valuemax': maxWidth,
      'aria-valuenow': width,
      'aria-valuetext': `${width} pixel`,
      onPointerDown: event => {
        if (event.button !== 0 || !event.isPrimary) return
        event.preventDefault()
        event.currentTarget.focus()
        event.currentTarget.setPointerCapture(event.pointerId)
        dragRef.current = { id: event.pointerId, x: event.clientX, width }
        setDragging(true)
      },
      onPointerMove: event => {
        const drag = dragRef.current
        if (drag?.id === event.pointerId) {
          setPreferredWidth(clamp(drag.width + event.clientX - drag.x))
        }
      },
      onPointerUp: stopDrag,
      onPointerCancel: stopDrag,
      onLostPointerCapture: () => {
        dragRef.current = null
        setDragging(false)
      },
      onDoubleClick: () => setPreferredWidth(null),
      onKeyDown: event => {
        const step = event.shiftKey ? 50 : 20
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault()
          setPreferredWidth(clamp(width + (event.key === 'ArrowRight' ? step : -step)))
        } else if (event.key === 'Home' || event.key === 'End') {
          event.preventDefault()
          setPreferredWidth(event.key === 'Home' ? CHAT_MIN : maxWidth)
        }
      },
    },
  }
}
