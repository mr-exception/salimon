import Button from '@mui/material/Button'
import MenuItem from '@mui/material/MenuItem'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import { useEffect, useRef, useState } from 'react'
import { fits, isFiltered, type Filter } from './state'

const pauseMs = 300

/** Keeps what is typed at once and hands it on after a pause. A change from outside, such as Back, replaces it. */
function TextFilter({ filter, value, onChange }: { filter: Extract<Filter, { kind: 'text' }>; value: string; onChange: (value: string) => void }) {
  const [text, setText] = useState(value)
  const sent = useRef(value)
  if (sent.current !== value) {
    sent.current = value
    setText(value)
  }
  const typed = text.trim(), wrong = !!typed && !fits(typed, filter)
  const change = useRef(onChange)
  change.current = onChange
  useEffect(() => {
    const next = wrong ? '' : typed
    if (next === sent.current) return
    const timer = setTimeout(() => {
      sent.current = next
      change.current(next)
    }, pauseMs)
    return () => clearTimeout(timer)
  }, [typed, wrong])
  return (
    <TextField size="small" type="search" label={filter.label} error={wrong} helperText={filter.help} value={text} onChange={event => setText(event.target.value)}
      autoComplete="off" slotProps={{ htmlInput: { maxLength: filter.maxLength ?? 100, spellCheck: false } }} />
  )
}

export function Filters({ filters, values, onChange, onClear }: {
  filters: readonly Filter[]; values: Readonly<Record<string, string>>; onChange: (name: string, value: string) => void; onClear: () => void
}) {
  if (!filters.length) return null
  return (
    <Stack role="search" aria-label="Filters" direction="row" useFlexGap sx={{ flexWrap: 'wrap', gap: 2, mb: 2, alignItems: 'flex-start' }}>
      {filters.map(filter => filter.kind === 'text'
        ? <TextFilter key={filter.name} filter={filter} value={values[filter.name] ?? ''} onChange={value => onChange(filter.name, value)} />
        : (
          <TextField key={filter.name} select size="small" label={filter.label} value={values[filter.name] ?? ''} sx={{ minWidth: 160 }}
            onChange={event => onChange(filter.name, event.target.value)} slotProps={{ inputLabel: { shrink: true }, select: { displayEmpty: true } }}>
            {!filter.required && <MenuItem value="">All</MenuItem>}
            {filter.options.map(({ value, label }) => <MenuItem key={value} value={value}>{label}</MenuItem>)}
          </TextField>
        ))}
      {isFiltered(filters, values) && <Button onClick={onClear}>Clear filters</Button>}
    </Stack>
  )
}
