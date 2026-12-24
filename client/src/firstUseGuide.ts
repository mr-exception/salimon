export interface GuideEntry {
  readonly category: 'Surface' | 'Survival' | 'Scout' | 'Flight'
  readonly title: string
  readonly text: string
}
/** Topics in the order in which they are offered, and where the browser keeps their progress. */
export interface Guide<Topic extends string> {
  readonly key: string
  readonly topics: Readonly<Record<Topic, GuideEntry>>
}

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

/** The guide of the local game. */
export const localGuide: Guide<GuideTopic> = { key: FIRST_USE_KEY, topics: GUIDE_TOPICS }

export type GuideTopic = keyof typeof GUIDE_TOPICS
export type GuideProgress<Topic extends string = string> = Partial<Record<Topic, 'dismissed' | 'complete'>>
export const guideOrder = <Topic extends string>({ topics }: Guide<Topic>) => Object.keys(topics) as Topic[]

export function readGuideProgress<Topic extends string>(guide: Guide<Topic>, storage: Pick<Storage, 'getItem'>): GuideProgress<Topic> | null {
  try {
    const raw = JSON.parse(storage.getItem(guide.key) ?? 'null')
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const progress: GuideProgress<Topic> = {}
    for (const id of guideOrder(guide)) {
      if (raw[id] === 'dismissed' || raw[id] === 'complete') progress[id] = raw[id]
    }
    return progress
  } catch {
    return null
  }
}

export function recordGuideProgress<Topic extends string>(progress: GuideProgress<Topic>, id: Topic, result: 'dismissed' | 'complete'): GuideProgress<Topic> {
  if (progress[id] === 'complete' || progress[id] === result) return progress
  return { ...progress, [id]: result }
}

export function nextGuideTopic<Topic extends string>(guide: Guide<Topic>, progress: GuideProgress<Topic>, eligible: Partial<Record<Topic, boolean>>): Topic | undefined {
  return guideOrder(guide).find(id => eligible[id] && !progress[id])
}
