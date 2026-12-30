import Chip from '@mui/material/Chip'
import { z } from 'zod'
import { timeSchema } from '@/shared/api'

export const healthStatusSchema = z.enum(['healthy', 'degraded', 'unavailable', 'unknown', 'off'])
const role = z.object({ status: healthStatusSchema, state: z.string().nullable() })
export const systemSchema = z.object({
  observedAt: timeSchema, uptimeSeconds: z.number(), database: z.object({ status: healthStatusSchema }), mail: z.object({ worker: role, sqs: role }),
  simulation: z.object({ status: healthStatusSchema, regions: z.array(z.object({
    id: z.string(), status: healthStatusSchema, reason: z.string().nullable(), tick: z.string(), lagTicks: z.number().nullable(), queuedCommands: z.number().nullable(),
    checkpointAgeMs: z.number().nullable(), checkpointWriteMs: z.number().nullable(), checkpointFailures: z.number().nullable(),
  })) }),
})

const texts = { healthy: ['Healthy', 'success'], degraded: ['Has a problem', 'warning'], unavailable: ['Does not work', 'error'], unknown: ['Unknown', 'default'], off: ['Not part of this Core', 'default'] } as const

export function HealthStatus({ status }: { status: z.output<typeof healthStatusSchema> }) {
  const [text, color] = texts[status]
  return <Chip component="span" size="small" variant="outlined" label={text} color={color} />
}
