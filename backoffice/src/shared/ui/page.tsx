import Box from '@mui/material/Box'
import Typography from '@mui/material/Typography'
import { useEffect, useRef, type ReactNode } from 'react'

/** The heading and the name in the browser tab. It takes the focus, so that a screen reader says where a link led. */
export function Page({ title, children }: { title: string; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    document.title = title + ' · Salimon Backoffice'
    heading.current?.focus()
  }, [title])
  return (
    <Box>
      <Typography variant="h1" ref={heading} tabIndex={-1} sx={{ mb: 3, outline: 'none' }}>{title}</Typography>
      {children}
    </Box>
  )
}
