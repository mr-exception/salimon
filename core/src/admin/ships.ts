import { BadRequestException, Controller, Get, Inject, Param, Query, Res } from '@nestjs/common'
import { FABRICATOR_TICKS } from '../crafting/scoutFabricator'
import { gearJobTicks } from '../crafting/gear-bench'
import { placeOf } from '../online/observation'
import { validatePowerLedger } from '../power/powerLedger'
import { scoutFuelCatalog } from '../power/scoutFuelCatalog'
import { committedMachines, type MachineShip } from '../ship/machine-custody'
import type { ShipMachines } from '../ship/machines'
import { moduleView, upgradeView } from '../ship/scout-modules'
import { UTILITY_LOCKER } from '../ship/utility-locker'
import type { LifecycleFrame } from '../characters/run-persistence'
import { Admin, adminFailure, available } from './access'
import type { Live } from './characters'
import { listQuery, missing, readOne, readPage, readRelated, recordId, startingWith, type AdminDatabase } from './read'
import { known, stored, unavailable, unknown } from './reading'

type Response = Parameters<typeof available>[0]

const job = (work: { readonly recipeId: string; readonly remainingTicks: number; readonly powerPaused: boolean } | null, ticks: number) =>
  work && { recipeId: work.recipeId, progress: 1 - work.remainingTicks / ticks, paused: work.powerPaused }

/** What the ship's own panels show, by the same rules. Energy is in joules. */
function systems({ power, fuel, fabricator, bench, modules, locker }: ShipMachines) {
  return {
    chargeJ: Math.floor(validatePowerLedger(power) / 60), capacityJ: Math.floor(power.capacityQ / 60),
    fuel: fuel.queue.map(slot => slot && { itemId: slot.itemId, remaining: 1 - Number(slot.generatedJ60) / (60 * scoutFuelCatalog(fuel.catalogVersion).get(slot.itemId).yieldJoules) }),
    fabricator: job(fabricator.job, FABRICATOR_TICKS), bench: job(bench.job, bench.job ? gearJobTicks(bench.job) : 1),
    modules: { core: moduleView(modules, 'core'), thruster: moduleView(modules, 'thruster'), storage: upgradeView(modules, 'storage') },
    locker: locker ? locker.completedTicks / UTILITY_LOCKER.ticks : null,
  }
}

/** A stored record that Core itself would refuse gives no values, instead of wrong ones or an error for the whole page. */
function storedSystems(ship: MachineShip) {
  try { return systems(committedMachines(ship).machines) } catch { return undefined }
}

/** Every ship that a character ever got has an owner record. A flying or landed one has a custody record, a lost one an outcome. */
const bases = {
  all: { collection: 'character_ship_ownership', field: '_id', unique: true },
  active: { collection: 'ship_custody', field: 'shipId' },
  lost: { collection: 'ship_terminal_outcomes', field: '_id', unique: true },
} as const

export function shipReader(db: AdminDatabase, observe: Live) {
  return {
    async list(query: unknown) {
      const status = (query as { status?: unknown } | undefined)?.status ?? 'all'
      if (status !== 'all' && status !== 'active' && status !== 'lost') throw new BadRequestException(adminFailure)
      const { collection, field, ...rest } = bases[status]
      const page = listQuery(query, 'ships', { filters: ['status', 'id'], sorts: { id: { field, direction: 1, ...rest } } })
      const { id } = page.filters
      const { items, nextCursor } = await readPage(db, collection, page, id ? { [field]: startingWith(id) } : {}, [])
      const ids = items.map(item => item[field] as string)
      const [owners, active, lost] = await Promise.all([readRelated(db, 'character_ship_ownership', '_id', ids, ['runId']), readRelated(db, 'ship_custody', 'shipId', ids, []),
        readRelated(db, 'ship_terminal_outcomes', '_id', ids, ['wreckId'])])
      const live = observe()
      return { items: ids.map(id => {
        const end = lost.find(({ _id }) => _id === id), here = live?.ship(id)
        const status = end ? 'lost' : active.some(({ shipId }) => shipId === id) ? 'active' : 'missing'
        return { id, characterId: owners.find(({ _id }) => _id === id)?.runId ?? null, status, wreckId: end?.wreckId ?? null,
          motion: status !== 'active' ? null : live ? here ? known(here.motion.status, 'live', live.observedAt) : unknown : unavailable }
      }), nextCursor }
    },
    async one(id: string) {
      const [owner, ship, end, pods, wreck] = await Promise.all([
        readOne(db, 'character_ship_ownership', { _id: id }, ['runId']),
        readOne(db, 'ship_custody', { shipId: id }, ['shipId', 'regionId', 'state.funding', 'state.fabricator', 'state.bench', 'state.modules', 'state.locker']) as unknown as Promise<MachineShip & { regionId: string } | null>,
        readOne(db, 'ship_terminal_outcomes', { _id: id }, ['wreckId', 'regionId', 'materialGrams']),
        readRelated(db, 'stasis_pods', 'shipId', [id], []),
        readOne(db, 'wreck_custody', { shipId: id }, ['pose', 'expiry.tick']),
      ])
      if (!owner && !ship && !end) return null
      const live = observe(), here = ship ? live?.ship(id) : undefined
      const missingNow = live ? unknown : unavailable
      const machines = here?.machines
      return {
        id, characterId: owner?.runId ?? null, status: end ? 'lost' : ship ? 'active' : 'missing', regionId: ship?.regionId ?? end?.regionId ?? null, podIds: pods.map(({ _id }) => _id).sort(),
        // Between two stops only the live world knows where a ship is. Its checkpoints are not read here.
        ...(ship ? { place: here ? known(here.place, 'live', live!.observedAt) : missingNow, motion: here ? known(here.motion, 'live', live!.observedAt) : missingNow,
          door: here ? known(here.door, 'live', live!.observedAt) : missingNow, systems: machines ? known(systems(machines), 'live', live!.observedAt) : stored(storedSystems(ship)) }
          : { place: null, motion: null, door: null, systems: null }),
        wreck: wreck && end ? { id: wreck._id, place: placeOf(wreck.pose as LifecycleFrame), removed: !!wreck.expiry } : null,
      }
    },
  }
}
export type ShipReader = ReturnType<typeof shipReader>
export const SHIP_READER = Symbol('Admin ship reader')

@Controller('admin/ships')
export class AdminShipsController {
  constructor(@Inject(SHIP_READER) private readonly ships: ShipReader) {}

  @Get() @Admin('ships.read')
  list(@Query() query: unknown, @Res({ passthrough: true }) response: Response) {
    return available(response, () => this.ships.list(query))
  }

  @Get(':id') @Admin('ships.read')
  async one(@Param('id') id: string, @Res({ passthrough: true }) response: Response) {
    const found = await available(response, () => this.ships.one(recordId(id)))
    if (!found) throw missing()
    return found
  }
}
