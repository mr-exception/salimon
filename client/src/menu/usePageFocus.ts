import { useEffect, useRef } from 'react'

/** Moves the focus to the heading of a page that the player opened, unless one of its controls took it. The first page leaves it alone. */
export function usePageFocus(page: string | undefined) {
  const heading = useRef<HTMLHeadingElement>(null)
  const settled = useRef(false)
  useEffect(() => {
    if (!page) return
    if (settled.current && document.activeElement === document.body) heading.current?.focus()
    settled.current = true
  }, [page])
  return heading
}
