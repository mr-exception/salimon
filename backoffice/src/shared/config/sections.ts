/** Every place of the site. The sidebar and the routes both come from here, so neither can name one that the other lacks.
 * The permission is the one of Core's route. Here it only decides what is offered. */
export const sectionGroups = [
  { title: 'Overview', sections: [{ path: '/', title: 'Dashboard', permission: 'dashboard.read' }] },
  { title: 'Players', sections: [
    { path: '/accounts', title: 'Accounts', permission: 'accounts.read' },
    { path: '/characters', title: 'Characters', permission: 'characters.read' },
  ] },
  { title: 'World', sections: [
    { path: '/ships', title: 'Ships', permission: 'ships.read' },
    { path: '/inventories', title: 'Inventories', permission: 'inventories.read' },
    { path: '/stasis-pods', title: 'Stasis Pods', permission: 'pods.read' },
    { path: '/celestial-bodies', title: 'Celestial bodies', permission: 'world.read' },
    { path: '/universe', title: 'Universe', permission: 'world.read' },
  ] },
  { title: 'Operations', sections: [
    { path: '/system', title: 'System health', permission: 'system.read' },
    { path: '/mail', title: 'Mail', permission: 'mail.read' },
  ] },
  { title: 'Administration', sections: [
    { path: '/audit-logs', title: 'Audit log', permission: 'audit.read' },
    { path: '/staff', title: 'Staff', permission: 'staff.manage' },
  ] },
] as const

export type SectionPath = (typeof sectionGroups)[number]['sections'][number]['path']
export const sections: readonly { path: SectionPath; title: string; permission: string }[] = sectionGroups.flatMap(group => [...group.sections])
