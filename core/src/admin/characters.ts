import { BadRequestException, Controller, Get, Inject, Param, Query, Res } from '@nestjs/common'
import type { CharacterRun, LifecycleFrame } from '../characters/run-persistence'
import { conditionOf, placeOf, type LiveWorld } from '../online/observation'
import { Admin, adminFailure, available } from './access'
import { listQuery, missing, readOne, readPage, readRelated, recordId, startingWith, type AdminDatabase } from './read'
import { known, stored, unavailable, unknown } from './reading'

type Response = Parameters<typeof available>[0]
/** The live world, or null while the simulation is off or not ready. */
export type Live = () => LiveWorld | null
type Stored = Pick<CharacterRun<never>, '_id' | 'accountId' | 'status' | 'ownedShipId' | 'frame' | 'vitals' | 'exposure'>

/** Only the live world knows who is in it. The stored presence can outlive a crash of Core. */
const presenceOf = (live: LiveWorld | null, runId: string) => {
  if (!live) return unavailable
  const here = live.character(runId)
  return known(here ? here.connected ? 'online' : 'disconnected' : 'offline', 'live', live.observedAt)
}

export function characterReader(db: AdminDatabase, observe: Live) {
  const usernames = async (accountIds: readonly string[]) => new Map((await readRelated(db, 'accounts', '_id', [...new Set(accountIds)], ['username'])).map(({ _id, username }) => [_id, username as string]))
  const outcomes = (ids: readonly string[]) => readRelated(db, 'character_terminal_outcomes', '_id', ids, ['cause', 'podId'])
  return {
    async list(query: unknown) {
      const page = listQuery(query, 'characters', { filters: ['status', 'id'], sorts: { id: { field: '_id', direction: 1, unique: true } } })
      const { status, id } = page.filters
      if (status !== undefined && status !== 'alive' && status !== 'dead') throw new BadRequestException(adminFailure)
      const { items, nextCursor } = await readPage(db, 'characters', page, { ...(status && { status }), ...(id && { _id: startingWith(id) }) }, ['accountId', 'status', 'ownedShipId'])
      const [names, ends] = await Promise.all([usernames(items.map(({ accountId }) => accountId as string)), outcomes(items.map(({ _id }) => _id))])
      const live = observe()
      return { items: items.map(({ _id, accountId, status, ownedShipId }) => ({ id: _id, accountId, username: names.get(accountId as string) ?? null, status, shipId: ownedShipId,
        deathCause: ends.find(end => end._id === _id)?.cause ?? null, presence: presenceOf(live, _id) })), nextCursor }
    },
    async one(id: string) {
      const [run, [end], [binding], presence] = await Promise.all([
        readOne(db, 'characters', { _id: id }, ['accountId', 'status', 'ownedShipId', 'frame', 'vitals', 'exposure']) as unknown as Promise<Stored | null>,
        outcomes([id]), readRelated(db, 'spawn_bindings', 'runId', [id], ['podId'], { active: true }), readOne(db, 'presence_records', { _id: id }, ['state']),
      ])
      if (!run) return null
      const live = observe(), here = live?.character(id), alive = run.status === 'alive'
      // The stored place and condition are those of the last exit, so they say nothing about somebody who may be in the world.
      const away = !alive || !here && (!!live || presence?.state !== 'online')
      return {
        id, accountId: run.accountId, username: (await usernames([run.accountId])).get(run.accountId) ?? null, status: run.status, shipId: run.ownedShipId, podId: binding?.podId ?? null,
        death: alive ? null : { cause: end?.cause ?? null, podId: end?.podId ?? null }, presence: presenceOf(live, id),
        place: alive && here ? known(here.place, 'live', live!.observedAt) : away ? stored(placeOf(run.frame as LifecycleFrame)) : unavailable,
        condition: !alive ? unknown : here ? here.condition ? known(here.condition, 'live', live!.observedAt) : unknown
          : away ? stored(run.vitals && conditionOf(run.vitals, run.exposure)) : unavailable,
      }
    },
  }
}
export type CharacterReader = ReturnType<typeof characterReader>
export const CHARACTER_READER = Symbol('Admin character reader')

@Controller('admin/characters')
export class AdminCharactersController {
  constructor(@Inject(CHARACTER_READER) private readonly characters: CharacterReader) {}

  @Get() @Admin('characters.read')
  list(@Query() query: unknown, @Res({ passthrough: true }) response: Response) {
    return available(response, () => this.characters.list(query))
  }

  @Get(':id') @Admin('characters.read')
  async one(@Param('id') id: string, @Res({ passthrough: true }) response: Response) {
    const found = await available(response, () => this.characters.one(recordId(id)))
    if (!found) throw missing()
    return found
  }
}
