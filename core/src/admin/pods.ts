import { BadRequestException, Controller, Get, Inject, Param, Query, Res } from '@nestjs/common'
import type { PodModule } from '../characters/run-persistence'
import { placeOf } from '../online/observation'
import { installedPod, podView, type LivePod } from '../ship/live-pod'
import { Admin, adminFailure, available } from './access'
import type { Live } from './characters'
import { listQuery, missing, readOne, readPage, readRelated, recordId, startingWith, type AdminDatabase } from './read'
import { known, stored, unavailable, unknown } from './reading'

type Response = Parameters<typeof available>[0]
const statuses = ['functional', 'disabled', 'destroyed']

/** What the ship's panel shows of a pod. `powered` means that it could keep somebody alive. */
function conditionOf(pod: LivePod) {
  const { levels, upgrading, condition, maximum, status } = podView(pod), { rating, operational, failure } = pod.power
  return { condition, maximum, status, levels, upgrading: upgrading ?? null, powered: operational, watts: rating.watts, failure: failure ? { characterId: failure.runId, cause: failure.cause } : null }
}
/** A stored record that Core itself would refuse gives no values. */
function storedCondition({ power, upgrade }: PodModule) {
  if (!power) return undefined
  try { return conditionOf(installedPod({ power, ...(upgrade && { upgrade }) })) } catch { return undefined }
}

/** Only the pod itself and who may use it. Codes, proposals and limits of a transfer are never read here. */
export function podReader(db: AdminDatabase, observe: Live) {
  const bindings = async (ids: readonly string[]) => new Map((await readRelated(db, 'spawn_bindings', 'podId', ids, ['runId'], { active: true })).map(({ podId, runId }) => [podId, runId as string]))
  return {
    async list(query: unknown) {
      const page = listQuery(query, 'stasis-pods', { filters: ['status', 'id'], sorts: { id: { field: '_id', direction: 1, unique: true } } })
      const { status, id } = page.filters
      if (status !== undefined && !statuses.includes(status)) throw new BadRequestException(adminFailure)
      const { items, nextCursor } = await readPage(db, 'stasis_pods', page, { ...(status && { status }), ...(id && { _id: startingWith(id) }) }, ['shipId', 'status'])
      const assigned = await bindings(items.map(({ _id }) => _id))
      return { items: items.map(({ _id, shipId, status }) => ({ id: _id, shipId, status, characterId: assigned.get(_id) ?? null })), nextCursor }
    },
    async one(id: string) {
      const [pod, assigned] = await Promise.all([readOne(db, 'stasis_pods', { _id: id }, ['shipId', 'status', 'frame', 'power', 'upgrade']) as unknown as Promise<PodModule | null>, bindings([id])])
      if (!pod) return null
      const characterId = assigned.get(id) ?? null, destroyed = pod.status === 'destroyed'
      const run = characterId ? await readOne(db, 'characters', { _id: characterId }, ['accountId']) : null
      const world = observe(), live = world?.ship(pod.shipId)?.machines?.pod, here = live?.power.podId === id ? live : undefined
      return {
        id, shipId: pod.shipId, status: pod.status, place: stored(placeOf(pod.frame)), characterId, accountId: run?.accountId ?? null,
        // A destroyed pod has neither. While a ship is live, its owner runs the pod, and the record is that of its last commit.
        occupant: destroyed ? null : here ? known(here.occupant && { characterId: here.occupant.runId, presence: here.occupant.presence }, 'live', world!.observedAt) : world ? unknown : unavailable,
        condition: destroyed ? null : here ? known(conditionOf(here), 'live', world!.observedAt) : stored(storedCondition(pod)),
      }
    },
  }
}
export type PodReader = ReturnType<typeof podReader>
export const POD_READER = Symbol('Admin pod reader')

@Controller('admin/stasis-pods')
export class AdminPodsController {
  constructor(@Inject(POD_READER) private readonly pods: PodReader) {}

  @Get() @Admin('pods.read')
  list(@Query() query: unknown, @Res({ passthrough: true }) response: Response) {
    return available(response, () => this.pods.list(query))
  }

  @Get(':id') @Admin('pods.read')
  async one(@Param('id') id: string, @Res({ passthrough: true }) response: Response) {
    const found = await available(response, () => this.pods.one(recordId(id)))
    if (!found) throw missing()
    return found
  }
}
