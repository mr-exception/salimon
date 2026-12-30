import MenuIcon from '@mui/icons-material/Menu'
import AppBar from '@mui/material/AppBar'
import Box from '@mui/material/Box'
import Drawer from '@mui/material/Drawer'
import IconButton from '@mui/material/IconButton'
import Link from '@mui/material/Link'
import Toolbar from '@mui/material/Toolbar'
import Typography from '@mui/material/Typography'
import { useTheme } from '@mui/material/styles'
import useMediaQuery from '@mui/material/useMediaQuery'
import { Suspense, useState, type ReactNode } from 'react'
import { Outlet } from 'react-router'
import { Loading } from '@/shared/ui'
import { Navigation } from './navigation'

const drawerWidth = 240

/** The frame around every page. `actions` is the right end of the header. */
export function Shell({ actions }: { actions?: ReactNode }) {
  const wide = useMediaQuery(useTheme().breakpoints.up('md'), { noSsr: true })
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  return (
    <Box sx={{ display: 'flex', minHeight: '100vh' }}>
      <Link href="#content" sx={{ position: 'fixed', top: 8, left: 8, zIndex: 'tooltip', px: 2, py: 1, bgcolor: 'background.paper', borderRadius: 1,
        '&:not(:focus)': { transform: 'translateY(-200%)' } }}
        onClick={event => {
          // Not a change of the address, which belongs to the filters of a page.
          event.preventDefault()
          document.getElementById('content')?.focus()
        }}>Skip to content</Link>
      <AppBar position="fixed" color="default" elevation={0} sx={{ borderBottom: 1, borderColor: 'divider', zIndex: 'calc(var(--mui-zIndex-drawer) + 1)' }}>
        <Toolbar>
          {!wide && <IconButton edge="start" aria-label="Open the menu" aria-expanded={open} onClick={() => setOpen(true)} sx={{ mr: 1 }}><MenuIcon /></IconButton>}
          <Typography component="p" variant="h2" noWrap sx={{ flexGrow: 1 }}>Salimon Backoffice</Typography>
          {actions}
        </Toolbar>
      </AppBar>
      <Drawer variant={wide ? 'permanent' : 'temporary'} open={wide || open} onClose={close}
        sx={{ width: wide ? drawerWidth : undefined, flexShrink: 0 }} slotProps={{ paper: { sx: { width: drawerWidth } } }}>
        <Toolbar />
        <Navigation onNavigate={close} />
      </Drawer>
      <Box component="main" id="content" tabIndex={-1} sx={{ flexGrow: 1, minWidth: 0, p: { xs: 2, md: 3 }, outline: 'none' }}>
        <Toolbar />
        <Suspense fallback={<Loading />}><Outlet /></Suspense>
      </Box>
    </Box>
  )
}
