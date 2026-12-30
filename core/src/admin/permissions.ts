/** The roles of staff and what each may do, by the approved table of the Backoffice contract. */
export const staffRoles = ['viewer', 'operator', 'super-admin'] as const
export type StaffRole = (typeof staffRoles)[number]

const reads = ['accounts.read', 'sessions.read', 'characters.read', 'ships.read', 'inventories.read', 'pods.read', 'world.read', 'system.read', 'mail.read',
  'dashboard.read'] as const
const operator = [...reads, 'accounts.read-address'] as const
const superAdmin = [...operator, 'audit.read'] as const
export type Permission = (typeof superAdmin)[number]

const permissions: Readonly<Record<StaffRole, readonly Permission[]>> = { viewer: reads, operator, 'super-admin': superAdmin }

/** A role that this version does not know has no permission. */
export const permissionsOf = (role: string): readonly Permission[] => Object.hasOwn(permissions, role) ? permissions[role as StaffRole] : []
