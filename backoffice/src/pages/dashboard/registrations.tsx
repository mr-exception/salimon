import Box from '@mui/material/Box'
import Table from '@mui/material/Table'
import TableBody from '@mui/material/TableBody'
import TableCell from '@mui/material/TableCell'
import TableHead from '@mui/material/TableHead'
import TableRow from '@mui/material/TableRow'
import Typography from '@mui/material/Typography'
import { useTheme } from '@mui/material/styles'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { quantity } from '@/shared/lib/format'

export interface Day { readonly date: string; readonly count: number }

const months = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const short = (date: string) => months.format(new Date(date))

/** One bar for each day. The table below has the same numbers for whoever cannot use the picture. */
export function Registrations({ days }: { days: readonly Day[] }) {
  const palette = useTheme().vars!.palette
  const ink = { fill: palette.text.secondary, fontSize: 12 }
  return <>
    <Box aria-hidden sx={{ height: 240, mx: -1 }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={[...days]} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barCategoryGap="15%" accessibilityLayer={false}>
          <CartesianGrid vertical={false} stroke={palette.divider} />
          <XAxis dataKey="date" tickFormatter={short} tick={ink} tickLine={false} axisLine={{ stroke: palette.divider }} minTickGap={32} />
          <YAxis allowDecimals={false} tick={ink} tickLine={false} axisLine={false} width={40} />
          <Tooltip cursor={{ fill: palette.action.hover }} isAnimationActive={false} content={({ active, payload }) => {
            const day = active ? payload[0]?.payload as Day | undefined : undefined
            return day && <Box sx={{ px: 1.5, py: 1, border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper' }}>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>{quantity(day.count, '')}</Typography><Typography variant="caption" color="textSecondary">{short(day.date)}, UTC</Typography>
            </Box>
          }} />
          <Bar dataKey="count" fill={palette.primary.main} radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
    </Box>
    <Box component="details" sx={{ mt: 1 }}>
      <Typography component="summary" variant="body2" sx={{ cursor: 'pointer' }}>Show the numbers</Typography>
      <Table size="small" aria-label="New accounts for each day" sx={{ maxWidth: 360 }}>
        <TableHead><TableRow><TableCell>Day, UTC</TableCell><TableCell align="right">New accounts</TableCell></TableRow></TableHead>
        <TableBody>{days.toReversed().map(({ date, count }) => <TableRow key={date}><TableCell>{date}</TableCell><TableCell align="right">{count}</TableCell></TableRow>)}</TableBody>
      </Table>
    </Box>
  </>
}
