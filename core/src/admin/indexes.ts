import type { IndexDefinition, IndexOptions } from 'mongoose'

/** Indexes for the lists of the administration on records of other owners. Only `migrate:admin` adds them, and only a Core with administration needs them. */
const listIndexes: Readonly<Record<string, readonly [IndexDefinition, IndexOptions][]>> = {
  accounts: [
    [{ createdAt: 1, _id: 1 }, { name: 'v1_admin_created' }],
    [{ status: 1, createdAt: 1, _id: 1 }, { name: 'v1_admin_status_created' }],
    [{ emailVerifiedAt: 1, createdAt: 1, _id: 1 }, { name: 'v1_admin_verified_created' }],
  ],
  sessions: [[{ accountId: 1, createdAt: 1, _id: 1 }, { name: 'v1_admin_account_created' }]],
  characters: [[{ accountId: 1, status: 1, _id: 1 }, { name: 'v1_admin_account_runs' }], [{ status: 1, _id: 1 }, { name: 'v1_admin_status' }]],
  ship_custody: [[{ shipId: 1, _id: 1 }, { name: 'v1_admin_ship' }]],
  mail_outbox: [[{ createdAt: 1, _id: 1 }, { name: 'v1_admin_created' }], [{ status: 1, createdAt: 1, _id: 1 }, { name: 'v1_admin_status_created' }]],
  stasis_pods: [[{ status: 1, _id: 1 }, { name: 'v1_admin_status' }]],
  universe_records: [[{ layer: 1, 'record.basis': 1 }, { name: 'v1_admin_layer_basis' }]],
  universe_import_jobs: [[{ status: 1, _id: 1 }, { name: 'v1_admin_status' }], [{ adapter: 1, _id: 1 }, { name: 'v1_admin_source' }], [{ adapter: 1, updatedAt: 1 }, { name: 'v1_admin_adapter' }]],
  universe_quarantine: [[{ outcome: 1, _id: 1 }, { name: 'v1_admin_outcome' }], [{ job: 1, _id: 1 }, { name: 'v1_admin_job' }]],
  universe_starter_places: [[{ regionId: 1, place: 1, state: 1 }, { name: 'v1_admin_region' }]],
  universe_starter_preparations: [[{ state: 1, _id: 1 }, { name: 'v1_admin_state' }]],
  wreck_custody: [[{ shipId: 1 }, { name: 'v1_admin_ship' }]],
}

/** In the shape of a model, which the shared index functions read. */
export const adminListIndexes = Object.entries(listIndexes).map(([collectionName, indexes]) => ({ collection: { collectionName }, schema: { indexes: () => [...indexes] } }))
