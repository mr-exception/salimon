import Box from '@mui/material/Box'
import Typography from '@mui/material/Typography'
import { useEffect, useRef, type ReactNode } from 'react'

/** The heading and the name in the browser tab. It takes the focus, so that a screen reader says where a link led, unless the page puts it into its form. */
export function Page({ title, focus = true, children }: { title: string; focus?: boolean; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    document.title = title + ' · Salimon Backoffice'
    if (focus) heading.current?.focus()
  }, [title, focus])
  return (
    <Box>
      <Typography variant="h1" ref={heading} tabIndex={-1} sx={{ mb: 3, outline: 'none' }}>{title}</Typography>
      {children}
    </Box>
  )
}
