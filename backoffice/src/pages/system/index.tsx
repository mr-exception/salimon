import { HealthStatus, systemSchema } from '@/entities/health'
import { EntityDetail, Fields } from '@/shared/detail'
import { quantity } from '@/shared/lib/format'
import { Missing, Page, Time } from '@/shared/ui'

/** Often enough to follow a fault, and far below what Core allows one member. */
const everyMs = 30_000

function duration(seconds: number) {
  const days = Math.floor(seconds / 86_400), hours = Math.floor(seconds % 86_400 / 3600), minutes = Math.floor(seconds % 3600 / 60)
  return [[days, 'd'], [hours, 'h'], [minutes, 'min']].flatMap(([value, unit]) => value ? [`${value} ${unit}`] : []).join(' ') || 'Less than a minute'
}
const measured = (value: number | null, unit: string) => value === null ? <Missing>Not measured</Missing> : quantity(value, unit)

export default function SystemPage() {
  return (
    <Page title="System health">
      <EntityDetail path="system/health" name="health" schema={systemSchema} everyMs={everyMs}>
        {({ observedAt, uptimeSeconds, database, simulation, mail }) => <>
          <Fields title="Core" fields={[
            ['Core', <HealthStatus status="healthy" />], ['Running for', duration(uptimeSeconds)], ['Database', <HealthStatus status={database.status} />], ['Game world', <HealthStatus status={simulation.status} />],
            ['Mail worker', <HealthStatus status={mail.worker.status} />], ['Mail events', <HealthStatus status={mail.sqs.status} />], ['As of', <Time value={observedAt} />],
          ]} />
          {(mail.worker.state === null || mail.sqs.state === null) && <Missing>Unknown mail roles do not run inside this Core. They may run elsewhere, where Core cannot see them.</Missing>}
          {simulation.regions.map(region => <Fields key={region.id} title={`Region ${region.id}`} fields={[
            ['Status', <HealthStatus status={region.status} />], ...region.reason ? [['Stopped because of', region.reason] as const] : [], ['Tick', region.tick], ['Behind by', measured(region.lagTicks, 'ticks')],
            ['Waiting commands', measured(region.queuedCommands, '')], ['Last saved', region.checkpointAgeMs === null ? measured(null, '') : `${quantity(region.checkpointAgeMs / 1000, 's')} ago`],
            ['Saving took', measured(region.checkpointWriteMs, 'ms')], ['Failed saves since the start', measured(region.checkpointFailures, '')],
          ]} />)}
        </>}
      </EntityDetail>
    </Page>
  )
}
