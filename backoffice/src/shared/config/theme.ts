import { createTheme } from '@mui/material/styles'

/** The one place for colors, spacing and type. Components take them from the theme and never name a color. */
export const theme = createTheme({
  cssVariables: { colorSchemeSelector: 'media' },
  colorSchemes: {
    light: { palette: { primary: { main: '#1f5f8b' }, background: { default: '#f5f7f9', paper: '#ffffff' } } },
    dark: { palette: { primary: { main: '#7cc0ea' }, background: { default: '#10161c', paper: '#182129' } } },
  },
  motion: { reducedMotion: 'system' },
  shape: { borderRadius: 6 },
  typography: {
    fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif',
    h1: { fontSize: '1.5rem', fontWeight: 600 },
    h2: { fontSize: '1.125rem', fontWeight: 600 },
  },
  components: {
    MuiButtonBase: { styleOverrides: { root: ({ theme }) => ({
      '&:focus-visible': { outline: `2px solid ${theme.vars.palette.primary.main}`, outlineOffset: -2 },
    }) } },
    MuiButton: { defaultProps: { disableElevation: true }, styleOverrides: { root: { textTransform: 'none' } } },
  },
})
