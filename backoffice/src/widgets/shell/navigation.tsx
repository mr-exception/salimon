import BadgeIcon from '@mui/icons-material/BadgeOutlined'
import DashboardIcon from '@mui/icons-material/DashboardOutlined'
import GroupIcon from '@mui/icons-material/GroupOutlined'
import HistoryIcon from '@mui/icons-material/HistoryOutlined'
import HotelIcon from '@mui/icons-material/HotelOutlined'
import InventoryIcon from '@mui/icons-material/Inventory2Outlined'
import MailIcon from '@mui/icons-material/MailOutlined'
import MonitorHeartIcon from '@mui/icons-material/MonitorHeartOutlined'
import PersonIcon from '@mui/icons-material/PersonOutlined'
import PublicIcon from '@mui/icons-material/PublicOutlined'
import RocketIcon from '@mui/icons-material/RocketLaunchOutlined'
import UniverseIcon from '@mui/icons-material/TravelExploreOutlined'
import Box from '@mui/material/Box'
import List from '@mui/material/List'
import ListItem from '@mui/material/ListItem'
import ListItemButton from '@mui/material/ListItemButton'
import ListItemIcon from '@mui/material/ListItemIcon'
import ListItemText from '@mui/material/ListItemText'
import Typography from '@mui/material/Typography'
import { useId } from 'react'
import { NavLink, useLocation } from 'react-router'
import { useSession } from '@/entities/session'
import { sectionGroups, type SectionPath } from '@/shared/config/sections'

const icons: Record<SectionPath, typeof DashboardIcon> = {
  '/': DashboardIcon, '/accounts': GroupIcon, '/characters': PersonIcon, '/ships': RocketIcon, '/inventories': InventoryIcon,
  '/stasis-pods': HotelIcon, '/celestial-bodies': PublicIcon, '/universe': UniverseIcon, '/system': MonitorHeartIcon, '/mail': MailIcon, '/audit-logs': HistoryIcon, '/staff': BadgeIcon,
}

export function Navigation({ onNavigate }: { onNavigate?: () => void }) {
  const { pathname } = useLocation()
  const id = useId()
  const { permissions } = useSession()
  const groups = sectionGroups.map(({ title, sections }) => ({ title, sections: sections.filter(({ permission }) => permissions.includes(permission)) }))
  return (
    <Box component="nav" aria-label="Main" sx={{ py: 1 }}>
      {groups.filter(({ sections }) => sections.length).map(({ title, sections }) => (
        <Box key={title}>
          <Typography id={id + title} variant="overline" component="h2" color="textSecondary" sx={{ px: 2 }}>{title}</Typography>
          <List dense disablePadding aria-labelledby={id + title} sx={{ mb: 1 }}>
            {sections.map(({ path, title }) => {
              const Icon = icons[path]
              const active = path === '/' ? pathname === '/' : pathname === path || pathname.startsWith(path + '/')
              return (
                <ListItem key={path} disablePadding>
                  {/* NavLink sets `aria-current` by the same rule. */}
                  <ListItemButton component={NavLink} to={path} end={path === '/'} selected={active} onClick={onNavigate}>
                    <ListItemIcon sx={{ minWidth: 36 }}><Icon fontSize="small" /></ListItemIcon>
                    <ListItemText primary={title} />
                  </ListItemButton>
                </ListItem>
              )
            })}
          </List>
        </Box>
      ))}
    </Box>
  )
}
