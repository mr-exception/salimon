import assert from 'node:assert/strict'
import { CountedMachineFixture, type seedCountedMachineFixture } from './counted-machines.mts'
import { localClient, QualificationRegion } from '../flight-program/offline-fixture.mts'

type Profile = Parameters<typeof seedCountedMachineFixture>[2]

process.once('message', async ({ name, region, profile, aligned }: {
  name: string; region: string; profile: Profile; aligned: boolean
}) => {
  const client = localClient()
  const db = client.db(name)
  const time = { ms: 0 }
  const authority = new QualificationRegion(db, region, () => time.ms)
  assert.equal((await authority.recover()).kind, 'active')
  const machines = new CountedMachineFixture(db, region, authority, profile)
  await machines.pulse()
  for (const ms of [1000, 2000, 3000, 4000, 4999]) {
    time.ms = ms
    await machines.pulse()
  }
  const { snapshot } = await machines.read()
  assert.equal(snapshot.tick, 299)
  const claim = { operationId: 'claim:bench:1', machine: 'bench', jobId: 1,
    expectedRevision: snapshot.ledger.revision } as const
  const receipt = await machines.pulse(claim)
  time.ms = 5000
  const checkpoint = await authority.pulse()
  assert.equal(checkpoint.kind, 'active')
  assert.equal(checkpoint.publication, 'verified')
  assert.equal(checkpoint.tick, '300')
  if (aligned) await machines.publish(checkpoint)
  process.send!({ checkpoint, claim, receipt })
  // Stay alive until the parent cuts the authority process without a final checkpoint.
  process.on('message', () => {})
})
