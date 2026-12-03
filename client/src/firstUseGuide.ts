export const FIRST_USE_KEY = 'salimon:first-use-guide:v1'

export const GUIDE_TOPICS = {
  hazards: { category: 'Survival', title: 'Environmental hazards', text: 'Read the survival warning for the source of exposure. Check your suit and modules, then move toward shelter if protection is insufficient.' },
  flight: { category: 'Flight', title: 'Takeoff and landing', text: 'Close the aft door and use the powered cockpit. When Take off becomes available, it starts automatic lift. In flight, select a detected contact to check whether landing is available.' },
  cockpit: { category: 'Flight', title: 'Cockpit', text: 'Approach the cockpit chair and press E or choose Use cockpit. Drag or use W A S D to look. Arrow keys steer the ship in flight. Use Exit cockpit to stand up.' },
  crafting: { category: 'Scout', title: 'Fabricator and Gear Crafting Bench', text: 'Open the Fabricator or Gear Crafting Bench to review the available jobs, material costs, power draw and output. Start an available job and collect its output after it completes.' },
  core: { category: 'Scout', title: 'Energy Core and storage', text: 'Use the Energy Core to review reserve, conversion and fuel capacity. Transfer compatible resources from your inventory and confirm the amount. Use the storage container to leave resources aboard.' },
  gathering: { category: 'Surface', title: 'Gathering', text: 'Equip the gathering tool, approach a source, then use E or choose Gather. Moving, stowing the tool or pressing Escape stops work and keeps the committed material.' },
  inventory: { category: 'Survival', title: 'Inventory and equipment', text: 'Press I for field inventory. Review weight, slots and equipment before gathering. Open equipment to inspect the suit and installed modules.' },
  context: { category: 'Surface', title: 'Object actions', text: 'Right-click an object to see its actions. Choose an enabled action with the pointer or with the arrow keys and Enter. Escape closes the menu.' },
  movement: { category: 'Surface', title: 'Movement', text: 'Walk with W A S D or right-click reachable ground. Use the wheel to zoom, middle-drag to pan, Space to resume follow and 0 to reset zoom while the scene has focus.' },
} as const

export type GuideTopic = keyof typeof GUIDE_TOPICS
export type GuideProgress = Partial<Record<GuideTopic, 'dismissed' | 'complete'>>
export const GUIDE_ORDER = Object.keys(GUIDE_TOPICS) as GuideTopic[]

export function readGuideProgress(storage: Pick<Storage, 'getItem'>): GuideProgress | null {
  try {
    const raw = JSON.parse(storage.getItem(FIRST_USE_KEY) ?? 'null')
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const progress: GuideProgress = {}
    for (const id of GUIDE_ORDER) {
      if (raw[id] === 'dismissed' || raw[id] === 'complete') progress[id] = raw[id]
    }
    return progress
  } catch {
    return null
  }
}

export function recordGuideProgress(progress: GuideProgress, id: GuideTopic, result: 'dismissed' | 'complete'): GuideProgress {
  if (progress[id] === 'complete' || progress[id] === result) return progress
  return { ...progress, [id]: result }
}

export function nextGuideTopic(progress: GuideProgress, eligible: Partial<Record<GuideTopic, boolean>>): GuideTopic | undefined {
  return GUIDE_ORDER.find(id => eligible[id] && !progress[id])
}
