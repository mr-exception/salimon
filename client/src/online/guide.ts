import { GATHERING_TOOL_ID } from '../../../core/src/crafting/scoutFabricator.ts'
import type { Guide } from '../firstUseGuide.ts'
import { conditionsOf } from './condition.ts'
import type { OnlineFrame } from './session.ts'
import type { PanelState } from './shipRequests.ts'
import type { Use } from './uses.ts'

/** What the online game offers, in the order in which a new player needs it. Progress is separate from the local game's guide. */
const topics = {
  needs: { category: 'Survival', title: 'Hunger and tiredness', text: 'Make a ration at the Fabricator and eat it from your inventory. Log out in your Stasis pod to rest. A starving character loses health, and an exhausted one cannot work.' },
  hazards: { category: 'Survival', title: 'Conditions outside', text: 'Radiation, heat and cold act on you away from the starting area. The modules in your suit absorb them and wear out. Radiation builds up to 100 and then harms you. Every Scout is a safe place.' },
  movement: { category: 'Surface', title: 'Movement', text: 'Walk with W A S D or right-click the ground. Right-click a thing to choose what to do with it. You walk there first if you need to. Escape stops you.' },
  gathering: { category: 'Surface', title: 'Gathering', text: 'Carry a gathering tool, stand next to an outcrop and press E. Your character keeps working and takes one whole item at a time. Walking away or choosing Stop gathering ends the work. The Fabricator makes a new tool from one mineral.' },
  door: { category: 'Surface', title: 'The entry door', text: 'Every Scout has one door at its stern. Stand next to it and press E to open or close it. Other travelers can walk in through an open door.' },
  pod: { category: 'Survival', title: 'Logging out safely', text: 'Enter your Stasis pod and log out there. Your character keeps everything and rests. If you leave the world anywhere else, everything it carries and wears is dropped, and without a working pod it dies.' },
  crafting: { category: 'Scout', title: 'Fabricator and Gear Crafting Bench', text: 'Choose a recipe and start it. It uses what you carry and what lies in Scout Storage. The job goes on without you while the Scout has energy. Take the output before you start the next one.' },
  core: { category: 'Scout', title: 'Energy Core and storage', text: 'Load minerals or biomass into the Energy Core to make energy. Leave things in Scout Storage to carry less.' },
  cockpit: { category: 'Flight', title: 'Cockpit', text: 'Only the owner can take the pilot chair. It shows the Scout, its planet and its star. Drag to look around, and use the wheel to zoom. The camera never moves the Scout.' },
  flight: { category: 'Flight', title: 'Takeoff and landing', text: 'Close the entry door, take the pilot chair and plan the takeoff to see what it needs. Then start it. The Scout flies by itself, also while you are away. To land, choose a site from the chair and plan the landing. The Scout can return to the site it left, or land on any suitable ground of the planet. In orbit it can also fly to another Scout that its scanner found, and wait beside it. If the other owner allows docking, the two Scouts can dock and you can walk across. Now and then an abandoned Scout circles the planet. Nobody owns it, so anyone may dock with it and take what lies there. Everybody may dock with the station and walk through its hall. If a Scout beside yours cannot stop turning, send it stabilizers from your storage once its owner allows it. A turning wreck needs them too, and there you need no permission.' },
  inventory: { category: 'Survival', title: 'Inventory and equipment', text: 'Your weight and slots are limited. Press I to see your suit and gear. You can change them inside a Scout. The same window lets you drop what you carry. It lies where you stand, and anyone may take it.' },
  trading: { category: 'Surface', title: 'Trading', text: 'Stand next to another traveler and choose Trade. Both of you offer what you carry, or one gives something away. Nothing changes hands before both confirm the same terms.' },
  notebook: { category: 'Surface', title: 'Field notebook', text: 'Press M outdoors to write down where you stand or to inspect a feature within 12 m. Only you can read your notes. A field marker kit from the Fabricator becomes a marker that everyone sees and that leads you back.' },
} as const satisfies Guide<string>['topics']

export type OnlineTopic = keyof typeof topics
export const onlineGuide: Guide<OnlineTopic> = { key: 'salimon:online-guide:v1', topics }

export interface GuideScene {
  readonly frame: OnlineFrame
  readonly state: Pick<PanelState, 'phase' | 'intent' | 'scout'>
  readonly uses: readonly Use[]
  /** The open panel. */
  readonly open: string | undefined
  readonly help: boolean
}

type Signals = Record<OnlineTopic, boolean>

/** Which tips fit where the player stands, and which topics the player has just used. */
export function guideSignals({ frame: { view: { self }, own }, state: { phase, intent, scout }, uses, open, help }: GuideScene): { readonly eligible: Signals; readonly observed: Signals } {
  const near = (...names: string[]) => uses.some(use => names.includes(use.kind === 'fixture' ? use.fixture : use.kind))
  const did = (kind: string) => phase === 'done' && !!intent && (intent.kind === 'interact' ? intent.action : intent.kind) === kind
  const needy = !!self && conditionsOf(self).some(({ id }) => id === 'hunger' || id === 'fatigue')
  const { climate, exposure } = self ?? {}, exposed = !!exposure || !!climate && (climate.radiation > 0 || climate.toxicity > 0 || climate.temperatureC !== 24)
  // Everybody starts with a tool, which needs no explanation yet.
  const { cargo } = self ?? {}, carriesMore = !!cargo && cargo.slots > (cargo.items[GATHERING_TOOL_ID] ?? 0)
  const pilot = !!scout?.owned && near('cockpit')
  return {
    eligible: { needs: needy, hazards: exposed, movement: true, gathering: near('outcrop'), door: near('door'), pod: near('pod'), crafting: near('fabricator', 'bench'),
      core: near('core', 'storage'), cockpit: pilot, flight: pilot, inventory: carriesMore, trading: near('trade'), notebook: !!self?.notebook && near('outcrop') },
    observed: { needs: did('eat') || needy && help, hazards: exposed && help, movement: own.walking, gathering: !!self?.gathering?.targetId, door: did('open') || did('close'),
      pod: open === 'pod', crafting: open === 'fabricator' || open === 'bench', core: open === 'core' || open === 'storage',
      cockpit: own.posture === 'seated', flight: did('start-flight'), inventory: open === 'equipment', trading: open === 'trade', notebook: open === 'notebook' },
  }
}
