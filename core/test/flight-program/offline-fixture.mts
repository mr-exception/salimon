import { createRequire } from 'node:module'
import { MongoClient } from 'mongodb'
import { OfflineFlightFixture, type OfflinePublication } from './offline.mts'
import { vacuumFixture, vacuumReference } from '../../../client/src/flightPhysics/fixtures.ts'

const require = createRequire(import.meta.url)
export const { QualificationRegion, seedQualificationRegion } =
  require('../../dist/checkpoint-qualification/region.js') as typeof import('../../src/checkpoint-qualification/region.ts')

export const uri = process.env.CORE_TEST_MONGODB_URI ?? 'mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true'

export function localClient(monitorCommands = false) {
  const address = new URL(uri)
  if (address.protocol !== 'mongodb:' || !['127.0.0.1', 'localhost', '[::1]'].includes(address.hostname)) {
    throw new Error('Offline fixture requires loopback MongoDB')
  }
  return new MongoClient(uri, { serverSelectionTimeoutMS: 1000, readPreference: 'primary', directConnection: true, monitorCommands })
}

export const vacuum: OfflinePublication = {
  source: vacuumFixture, expected: vacuumReference, offlineAuthorized: true,
}

export function openOffline(db: ReturnType<MongoClient['db']>, region: string, clock: { ms: number },
  publication = vacuum) {
  const authority = new QualificationRegion(db, region, () => clock.ms)
  return { authority, ship: new OfflineFlightFixture(db, region, authority, publication) }
}
