import CheckIcon from '@mui/icons-material/Check'
import CopyIcon from '@mui/icons-material/ContentCopy'
import Box from '@mui/material/Box'
import IconButton from '@mui/material/IconButton'
import Link from '@mui/material/Link'
import Tooltip from '@mui/material/Tooltip'
import Typography from '@mui/material/Typography'
import { useEffect, useState, type ReactNode } from 'react'
import { Link as RouterLink } from 'react-router'
import type { Reading, Source } from '../api'
import { ago, utc } from '../lib/format'

/** A whole ID with a button that copies it. `to` makes it a link to its record. `name` says what it identifies. */
export function Id({ value, name, to }: { value: string; name: string; to?: string }) {
  const [outcome, setOutcome] = useState<'copied' | 'failed'>()
  useEffect(() => {
    if (!outcome) return
    const timer = setTimeout(() => setOutcome(undefined), 2000)
    return () => clearTimeout(timer)
  }, [outcome])
  const copy = () => navigator.clipboard.writeText(value).then(() => setOutcome('copied'), () => setOutcome('failed'))
  const text = <Box component="code" sx={{ fontSize: '0.8125rem', overflowWrap: 'anywhere' }}>{value}</Box>
  return (
    <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}>
      {to ? <Link component={RouterLink} to={to} aria-label={`${name} ${value}`}>{text}</Link> : text}
      <Tooltip title={outcome === 'copied' ? 'Copied' : outcome === 'failed' ? 'The browser did not allow it' : 'Copy'}>
        <IconButton size="small" aria-label={`Copy ${name} ${value}`} onClick={() => void copy()}>
          {outcome === 'copied' ? <CheckIcon fontSize="inherit" /> : <CopyIcon fontSize="inherit" />}
        </IconButton>
      </Tooltip>
      {outcome && <Box component="span" role="status" sx={{ position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clipPath: 'inset(50%)' }}>
        {outcome === 'copied' ? 'Copied' : 'Not copied'}
      </Box>}
    </Box>
  )
}

export function Time({ value }: { value: string }) {
  return <Tooltip title={ago(value)}><time dateTime={value}>{utc(value)}</time></Tooltip>
}

/** For a field that a record can lack. The words tell apart what an empty cell would hide. */
export function Missing({ children }: { children: ReactNode }) {
  return <Typography component="span" variant="inherit" color="textSecondary" sx={{ fontStyle: 'italic' }}>{children}</Typography>
}

const sourceTexts: Record<Source, string> = { live: 'Live', durable: 'Stored', checkpoint: 'Checkpoint', catalog: 'Catalog' }

/** A value with its source and time, or the reason why there is none. `block` is for values that are more than text. */
export function ReadingValue<Value>({ reading, block, children }: { reading: Reading<Value>; block?: boolean; children: (value: Value) => ReactNode }) {
  if (reading.state !== 'known') return <Missing>{reading.state === 'unknown' ? 'Unknown' : 'Not available right now'}</Missing>
  return (
    <Box component={block ? 'div' : 'span'}>
      {children(reading.value)}
      <Typography component="span" variant="caption" color="textSecondary" sx={{ display: 'block' }}>
        {sourceTexts[reading.source]}, <Time value={reading.observedAt} />
      </Typography>
    </Box>
  )
}
