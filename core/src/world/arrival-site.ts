import type { openWorldCatalog, WorldPublicationReference } from './catalog'

type Catalog = Awaited<ReturnType<typeof openWorldCatalog>>
type Epoch = Parameters<ReturnType<Catalog['requireSource']>['sample']>[0]

/** The single authored arrival site in this publication. Its reference stays separate from identity so
 * a future approved catalog migration can validate compatibility rather than silently rekey the site. */
export function resolveArrivalSite(catalog: Catalog, reference: WorldPublicationReference, bodyId: string, epoch: Epoch) {
  const source = catalog.requireSource(reference)
  if (bodyId !== source.arrival.bodyId) throw Error('Unknown canonical arrival body')
  const ephemeris = source.sample(epoch)
  const buildAnchor = (tangent: readonly [number, number]) => ({
    supportId: bodyId,
    positionM: source.terrain.surfacePointM(tangent),
    tangentXZMetres: [...tangent] as readonly [number, number],
  })
  return {
    site: {
      id: `site:${bodyId}:arrival`,
      publication: catalog.publication(),
      shipSurface: buildAnchor(source.arrival.shipTangentXZMetres),
      travelerSurface: buildAnchor(source.arrival.travelerTangentXZMetres),
    },
    bodyOriginM: ephemeris.originM,
    bodyVelocityMps: ephemeris.originVelocityMps,
  }
}
