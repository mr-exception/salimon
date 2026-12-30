import Link from '@mui/material/Link'
import type { ReactNode } from 'react'
import { Link as RouterLink, useParams } from 'react-router'
import { z } from 'zod'
import { bodyTypeNames, bodyTypes } from '@/entities/celestial-body'
import { timeSchema } from '@/shared/api'
import { EntityDetail, Fields } from '@/shared/detail'
import { exact } from '@/shared/lib/format'
import { Id, Missing, Page, Time } from '@/shared/ui'

const vector = z.array(z.number()).length(3)
const schema = z.object({
  id: z.string(), type: z.enum(bodyTypes), parentId: z.string().nullable(), revision: z.string(), massKg: z.number().nullable(), radiusM: z.number().nullable(),
  orbit: z.object({ radiusM: z.number(), periodS: z.number(), eccentricity: z.number(), phaseRadians: z.number(), axes: z.array(vector).length(2), epoch: z.object({ day: z.number(), nanos: z.number(), scale: z.literal('tt') }) }).nullable(),
  spinRadPerS: z.number().nullable(), surfacePressurePa: z.number().nullable(), earthDistanceLy: z.array(z.number()).length(2).nullable(),
  climate: z.object({ equatorC: z.number(), poleC: z.number(), radiation: z.number(), toxicity: z.number() }).nullable(), outcrops: z.number().nullable(), landingSites: z.number().nullable(), ports: z.array(z.string()).nullable(),
  publications: z.array(z.object({ kind: z.string(), digest: z.string() })), loadedAt: timeSchema,
})
const address = (id: string) => '/celestial-bodies/' + encodeURIComponent(id)

export default function CelestialBodyPage() {
  const id = useParams().id!
  return (
    <Page title="Celestial body">
      <EntityDetail key={id} path={'celestial-bodies/' + encodeURIComponent(id)} name="body" schema={schema}>
        {body => {
          const { orbit, climate } = body
          /** A field appears only where this type of body publishes it. */
          const field = <Value,>(label: string, value: Value | null, text: (value: Value) => ReactNode): (readonly [string, ReactNode])[] => value === null ? [] : [[label, text(value)]]
          return <>
            <Fields title="Record" fields={[
              ['ID', <Id value={body.id} name="body" />], ['Type', bodyTypeNames[body.type]],
              ['Moves around', body.parentId ? <Id value={body.parentId} name="body" to={address(body.parentId)} /> : <Missing>Nothing published</Missing>],
              ['Around it', <Link component={RouterLink} to={'/celestial-bodies?parent=' + encodeURIComponent(body.id)}>Bodies that move around it</Link>],
              ['Publication', body.revision], ...body.publications.map(({ kind, digest }) => [`SHA-256 of ${kind}`, <Id value={digest} name="digest" />] as const),
              ['Read by Core', <>Catalog, <Time value={body.loadedAt} /></>],
            ]} />
            <Fields title="Physical values" fields={[
              ['Mass', body.massKg === null ? <Missing>Not published</Missing> : exact(body.massKg, 'kg')], ['Radius', body.radiusM === null ? <Missing>Not published</Missing> : exact(body.radiusM, 'm')],
              ...field('Rotation', body.spinRadPerS, value => exact(value, 'rad/s')), ...field('Pressure at the surface', body.surfacePressurePa, value => exact(value, 'Pa')),
              ...field('Temperature', climate, ({ equatorC, poleC }) => `${exact(equatorC, '°C')} at the equator, ${exact(poleC, '°C')} at the poles`),
              ...field('Radiation', climate, ({ radiation }) => exact(radiation, 'health/s without protection')), ...field('Poison', climate, ({ toxicity }) => exact(toxicity, 'health/s without protection')),
              ...field('Resource sites', body.outcrops, String), ...field('Landing sites', body.landingSites, String), ...field('Ports', body.ports, ports => ports.join(', ')),
              ...field('Distance from Earth', body.earthDistanceLy, ([near, far]) => `${near} to ${far} light years`),
            ]} />
            {orbit && <Fields title="Orbit" fields={[
              ['Distance of the centres', exact(orbit.radiusM, 'm')], ['Period', exact(orbit.periodS, 's')], ['Eccentricity', String(orbit.eccentricity)], ['Phase', exact(orbit.phaseRadians, 'rad')],
              ['First axis', orbit.axes[0]!.join(', ')], ['Second axis', orbit.axes[1]!.join(', ')], ['Reference epoch', `Day ${orbit.epoch.day} and ${orbit.epoch.nanos} ns since 1970, Terrestrial Time`],
            ]} />}
          </>
        }}
      </EntityDetail>
    </Page>
  )
}
