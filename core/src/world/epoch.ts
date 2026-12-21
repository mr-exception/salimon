import type { openVesperMotionSource } from './vesper-motion-source'

type WorldEpoch = Parameters<Awaited<ReturnType<typeof openVesperMotionSource>>['sample']>[0]
const dayNanos = 86_400_000_000_000n
const stepHz = 60n

/** Derive TT from an authorized epoch anchor and elapsed simulation ticks, never from wall time. */
export function worldEpochAfterTicks(anchor: WorldEpoch, elapsedTicks: string): WorldEpoch {
  if (anchor.scale !== 'tt' || !Number.isSafeInteger(anchor.day) || Math.abs(anchor.day) > 3_000_000 ||
      !Number.isSafeInteger(anchor.nanos) || anchor.nanos < 0 || anchor.nanos >= Number(dayNanos) ||
      !/^(0|[1-9][0-9]{0,39})$/.test(elapsedTicks)) throw Error('Invalid world epoch anchor or tick')
  const offset = BigInt(anchor.nanos) + (BigInt(elapsedTicks) * 1_000_000_000n) / stepHz
  const day = BigInt(anchor.day) + offset / dayNanos
  if (day > 3_000_000n) throw Error('World epoch outside publication range')
  return { day: Number(day), nanos: Number(offset % dayNanos), scale: 'tt' }
}
