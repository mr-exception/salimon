export const core = 'http://127.0.0.1:4176'

/** What Core answers about a Super Admin, for tests that are not about signing in. */
export const session = { name: 'ada', role: 'super-admin', recoveryCodesLeft: 10, endsAt: '2030-01-01T00:00:00.000Z', csrf: 'x'.repeat(43), permissions: [
  'accounts.read', 'sessions.read', 'characters.read', 'ships.read', 'inventories.read', 'pods.read', 'world.read', 'system.read', 'mail.read', 'dashboard.read', 'audit.read'] }
