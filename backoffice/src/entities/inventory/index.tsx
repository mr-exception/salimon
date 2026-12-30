import { z } from 'zod'
import { quantity } from '@/shared/lib/format'

export const loadSchema = z.object({ grams: z.number().int(), capacityGrams: z.number().int(), slots: z.number().int(), capacitySlots: z.number().int() })

const containers: Record<string, string> = { carried: 'Carried', cargo: 'Cargo', locker: 'Utility locker' }
/** A kind that this site does not know yet is shown as Core names it. */
export const containerName = (kind: string) => containers[kind] ?? kind

export function LoadText({ load: { grams, capacityGrams, slots, capacitySlots } }: { load: z.output<typeof loadSchema> }) {
  return <>{quantity(grams, 'g')} of {quantity(capacityGrams, 'g')}, {slots} of {capacitySlots} slots</>
}
