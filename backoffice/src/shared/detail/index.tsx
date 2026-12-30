import RefreshIcon from '@mui/icons-material/Refresh'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Paper from '@mui/material/Paper'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { useQuery } from '@tanstack/react-query'
import { useId, useRef, type ReactNode } from 'react'
import type { z } from 'zod'
import { useApi } from '../api'
import { Failure, Loading, Time } from '../ui'

/** One record of Core. `path` is below `/api/v1/admin/`, and every part of it from an address must be encoded.
 * With `everyMs` it reads again by itself while the page is visible, without making the session last longer. */
export function EntityDetail<Schema extends z.ZodType>({ path, name, schema, everyMs, children }: {
  path: string; name: string; schema: Schema; everyMs?: number; children: (record: z.output<Schema>) => ReactNode
}) {
  const api = useApi()
  // The first read and those that somebody asks for are theirs. All others are the page's own.
  const asked = useRef(true)
  const record = useQuery({ queryKey: ['admin', path], refetchInterval: everyMs ?? false, queryFn: async ({ signal }) => {
    const background = !asked.current
    asked.current = false
    return api.get(path, { schema, signal, background })
  } })
  const refresh = () => {
    asked.current = true
    void record.refetch()
  }
  if (record.isPending) return <Loading label={'Loading ' + name} />
  // An old record under a failed refresh would look current, so the failure takes its place.
  if (record.isError) return <Failure error={record.error} onRetry={refresh} />
  return (
    <Stack spacing={3}>
      <Stack direction="row" sx={{ alignItems: 'center', gap: 2 }}>
        <Button variant="outlined" startIcon={<RefreshIcon />} loading={record.isFetching} loadingPosition="start" onClick={refresh}>Refresh</Button>
        <Typography variant="body2" color="textSecondary">Read <Time value={new Date(record.dataUpdatedAt).toISOString()} /></Typography>
      </Stack>
      {children(record.data)}
    </Stack>
  )
}

/** Named values of a record. Each field is written out, so nothing appears that nobody chose to show. */
export function Fields({ title, fields }: { title: string; fields: readonly (readonly [label: string, value: ReactNode])[] }) {
  const id = useId()
  return (
    <Paper component="section" variant="outlined" aria-labelledby={id} sx={{ p: 2 }}>
      <Typography id={id} variant="h2" sx={{ mb: 2 }}>{title}</Typography>
      <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'minmax(10rem, max-content) 1fr' }, columnGap: 3, rowGap: { xs: 0, sm: 1 } }}>
        {fields.map(([label, value]) => (
          <Box key={label} sx={{ display: 'contents' }}>
            <Typography component="dt" variant="body2" color="textSecondary">{label}</Typography>
            <Typography component="dd" variant="body2" sx={{ m: 0, mb: { xs: 1.5, sm: 0 }, minWidth: 0 }}>{value}</Typography>
          </Box>
        ))}
      </Box>
    </Paper>
  )
}
