import { useParams } from 'react-router'
import { z } from 'zod'
import { bases, basisNames, kindNames, kinds, UniversePlaces } from '@/entities/universe'
import { EntityDetail, Fields } from '@/shared/detail'
import { Id, Missing, Page } from '@/shared/ui'

const origin = z.object({ basis: z.enum(bases), from: z.string() })
const schema = z.object({ id: z.string(), kind: z.enum(kinds), systemId: z.string(), parentId: z.string().nullable(), layer: z.string(), basis: z.enum(bases), name: z.string().nullable(), digest: z.string(),
  aliases: z.array(z.object({ source: z.string(), release: z.string(), id: z.string() })), state: origin.nullable(), orbit: origin.nullable(),
  quantities: z.array(origin.extend({ name: z.string(), value: z.number(), interval: z.tuple([z.number(), z.number()]).nullable() })), documents: z.array(z.object({ kind: z.string(), revision: z.string(), digest: z.string() })) })
const address = (id: string) => '/universe/bodies/' + encodeURIComponent(id)
const known = (value: z.output<typeof origin> | null) => value ? `${basisNames[value.basis]}, from ${value.from}` : <Missing>Not known</Missing>

export default function UniverseBodyPage() {
  const { id = '' } = useParams()
  return (
    <Page title="Body of the universe">
      <UniversePlaces />
      <EntityDetail path={'universe/bodies/' + encodeURIComponent(id)} name="body" schema={schema}>
        {body => <>
          <Fields title="Body" fields={[['ID', <Id value={body.id} name="body" />], ['Name', body.name ?? <Missing>None</Missing>], ['Kind', kindNames[body.kind]], ['Known by', basisNames[body.basis]], ['System', <Id value={body.systemId} name="system" to={address(body.systemId)} />],
            ['Moves around', body.parentId ? <Id value={body.parentId} name="body" to={address(body.parentId)} /> : <Missing>Nothing</Missing>], ['Place in the galaxy', known(body.state)], ['Orbit', known(body.orbit)], ['Layer', body.layer], ['Digest', <Id value={body.digest} name="digest" />]]} />
          {body.quantities.length > 0 && <Fields title="Values" fields={body.quantities.map(({ name, value, basis, from, interval }) => [name, <>{String(value)}{interval && ` (${interval[0]} to ${interval[1]})`}. {basisNames[basis]}, from {from}</>] as const)} />}
          {body.aliases.length > 0 && <Fields title="Names in the sources" fields={body.aliases.map(({ source, release, id }) => [`${source}, ${release}`, <Id value={id} name="name" />] as const)} />}
          {body.documents.length > 0 && <Fields title="Documents" fields={body.documents.map(({ kind, revision, digest }) => [`${kind}, ${revision}`, <Id value={digest} name="digest" />] as const)} />}
        </>}
      </EntityDetail>
    </Page>
  )
}
