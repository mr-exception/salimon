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
  wreck_custody: [[{ shipId: 1 }, { name: 'v1_admin_ship' }]],
}

/** In the shape of a model, which the shared index functions read. */
export const adminListIndexes = Object.entries(listIndexes).map(([collectionName, indexes]) => ({ collection: { collectionName }, schema: { indexes: () => [...indexes] } }))
