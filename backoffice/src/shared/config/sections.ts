/** Every place of the site. The sidebar and the routes both come from here, so neither can name one that the other lacks. */
export const sectionGroups = [
  { title: 'Overview', sections: [{ path: '/', title: 'Dashboard' }] },
  { title: 'Players', sections: [{ path: '/accounts', title: 'Accounts' }, { path: '/characters', title: 'Characters' }] },
  { title: 'World', sections: [
    { path: '/ships', title: 'Ships' }, { path: '/inventories', title: 'Inventories' },
    { path: '/stasis-pods', title: 'Stasis Pods' }, { path: '/celestial-bodies', title: 'Celestial bodies' },
  ] },
  { title: 'Operations', sections: [{ path: '/system', title: 'System health' }, { path: '/mail', title: 'Mail' }] },
] as const

export type SectionPath = (typeof sectionGroups)[number]['sections'][number]['path']
export const sections: readonly { path: SectionPath; title: string }[] = sectionGroups.flatMap(group => [...group.sections])
