import { BadRequestException, Controller, Get, Inject, Param, Query, Res } from '@nestjs/common'
import { openCelestialCatalog } from '../world/catalog'
import { Admin, adminFailure, available } from './access'
import { listQuery, missing, pageOf, recordId, startingWith } from './read'

type Response = Parameters<typeof available>[0]
const types = ['star', 'planet', 'station']
const byId = { id: { field: 'id', direction: 1, unique: true } } as const

/** The publications in Core's image. Lists ask for one parent, type or start of an ID at a time and give no total, so that a catalog that is too large to go through can answer the same questions. */
export function celestialReader(open = openCelestialCatalog) {
  let loading: Promise<Awaited<ReturnType<typeof open>> & { loadedAt: string }> | undefined
  /** Read and verified once. A failure is not kept. */
  const catalog = () => loading ??= open().then(content => ({ ...content, loadedAt: new Date().toISOString() })).catch(error => {
    loading = undefined
    throw error
  })
  return {
    startingPlanets: async () => (await catalog()).startingPlanets,
    async bodies(query: unknown) {
      const page = listQuery(query, 'celestial-bodies', { filters: ['type', 'parent', 'id'], sorts: byId }), { type, parent, id } = page.filters
      if (type !== undefined && !types.includes(type)) throw new BadRequestException(adminFailure)
      const range = id && startingWith(id)
      const { bodies } = await catalog()
      const { items, nextCursor } = pageOf(bodies.filter(body => (!type || body.type === type) && (!parent || body.parentId === parent) && (!range || body.id.startsWith(range.$gte))), page)
      return { items: items.map(({ id, type, parentId, revision, massKg, radiusM }) => ({ id, type, parentId, revision, massKg, radiusM })), nextCursor }
    },
    async body(id: string) {
      const { bodies, documents, loadedAt } = await catalog(), body = bodies.find(body => body.id === id)
      return body && { ...body, publications: documents.filter(({ revision }) => revision === body.revision).map(({ kind, digest }) => ({ kind, digest })), loadedAt }
    },
    async publications(query: unknown) {
      const page = listQuery(query, 'world-publications', { filters: ['status'], sorts: byId }), { status } = page.filters
      if (status !== undefined && status !== 'current' && status !== 'superseded') throw new BadRequestException(adminFailure)
      const { documents } = await catalog()
      return pageOf(documents.filter(document => !status || document.status === status).map(document => ({ id: `${document.revision}:${document.kind}`, ...document })), page)
    },
  }
}
export type CelestialReader = ReturnType<typeof celestialReader>
export const CELESTIAL_READER = Symbol('Admin celestial reader')

@Controller('admin/celestial-bodies')
export class AdminBodiesController {
  constructor(@Inject(CELESTIAL_READER) private readonly celestial: CelestialReader) {}

  @Get() @Admin('world.read')
  list(@Query() query: unknown, @Res({ passthrough: true }) response: Response) {
    return available(response, () => this.celestial.bodies(query))
  }

  @Get(':id') @Admin('world.read')
  async one(@Param('id') id: string, @Res({ passthrough: true }) response: Response) {
    const found = await available(response, () => this.celestial.body(recordId(id)))
    if (!found) throw missing()
    return found
  }
}

@Controller('admin/world-publications')
export class AdminPublicationsController {
  constructor(@Inject(CELESTIAL_READER) private readonly celestial: CelestialReader) {}

  @Get() @Admin('world.read')
  list(@Query() query: unknown, @Res({ passthrough: true }) response: Response) {
    return available(response, () => this.celestial.publications(query))
  }
}
