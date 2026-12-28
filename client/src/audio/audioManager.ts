import { MUSIC_FADE_SECONDS } from './ambientMusic.ts'
import { report } from '../clientLog.ts'

export const DEFAULT_VOLUMES = {
  master: 100,
  music: 35,
  environment: 75,
  machinery: 65,
  character: 80,
  interface: 50,
  warnings: 85,
} as const

export type AudioChannel = keyof typeof DEFAULT_VOLUMES
type Channel = Exclude<AudioChannel, 'master'>
export type AudioPreferences = {
  readonly volumes: Readonly<Record<AudioChannel, number>>
  readonly mono: boolean
}
export const AUDIO_PREFERENCES_KEY = 'salimon:audio:v1'
type AudioStorage = Pick<Storage, 'getItem' | 'setItem'>

export function readAudioPreferences(storage: AudioStorage): AudioPreferences {
  const defaults = { volumes: { ...DEFAULT_VOLUMES }, mono: false }
  try {
    const json = JSON.parse(storage.getItem(AUDIO_PREFERENCES_KEY) ?? 'null')
    if (!json || typeof json !== 'object') return defaults
    const volumes = { ...DEFAULT_VOLUMES } as Record<AudioChannel, number>
    for (const key of Object.keys(volumes) as AudioChannel[]) {
      const value = json.volumes?.[key]
      if (typeof value === 'number' && Number.isFinite(value)) volumes[key] = Math.round(Math.max(0, Math.min(100, value)))
    }
    return { volumes, mono: json.mono === true }
  } catch {
    return defaults
  }
}

export function storeAudioPreferences(storage: AudioStorage, preferences: AudioPreferences) {
  try {
    storage.setItem(AUDIO_PREFERENCES_KEY, JSON.stringify(preferences))
  } catch {
    // Presentation settings still apply for this document if storage is denied.
  }
}

export const FIELD_CLIPS = {
  stepDeck: { filename: 'step-deck', count: 6 },
  stepRegolith: { filename: 'step-regolith', count: 6 },
  stepSand: { filename: 'step-sand', count: 6 },
  stepRock: { filename: 'step-rock', count: 6 },
  stepIce: { filename: 'step-ice', count: 6 },
  mineMineral: { filename: 'mine-mineral', count: 4 },
  mineBiomass: { filename: 'mine-biomass', count: 4 },
} as const
const footstep = { channel: 'character', instances: 2, cooldownMs: 140, loop: false } as const
const toolStrike = { channel: 'character', instances: 2, cooldownMs: 110, loop: false } as const

const interfaceCue = { channel: 'interface', instances: 1, cooldownMs: 180, loop: false } as const
const warningCue = { channel: 'warnings', instances: 1, cooldownMs: 1500, loop: false } as const
const musicTrack = { channel: 'music', instances: 1, cooldownMs: 0, loop: true } as const

export const CUES = {
  musicRefuge: musicTrack, musicDiscovery: musicTrack, musicTension: musicTrack,
  stepDeck: footstep, stepRegolith: footstep, stepSand: footstep, stepRock: footstep, stepIce: footstep,
  mineMineral: toolStrike, mineBiomass: toolStrike,
  flightStart: { channel: 'machinery', instances: 1, cooldownMs: 400, loop: false },
  flightDrive: { channel: 'machinery', instances: 1, cooldownMs: 0, loop: true },
  flightLanding: { channel: 'machinery', instances: 1, cooldownMs: 0, loop: true },
  flightTouchdown: { channel: 'machinery', instances: 1, cooldownMs: 400, loop: false },
  uiConfirm: interfaceCue, uiReject: interfaceCue, uiComplete: interfaceCue, uiDeposit: interfaceCue, uiWithdraw: interfaceCue,
  conditionWarning: warningCue, uiAdvisory: warningCue, uiCritical: warningCue,
  boardingDoor: { channel: 'machinery', instances: 1, cooldownMs: 150, loop: false },
  boardingLock: { channel: 'machinery', instances: 1, cooldownMs: 150, loop: false },
  scoutCore: { channel: 'machinery', instances: 1, cooldownMs: 0, loop: true },
  scoutFabricator: { channel: 'machinery', instances: 1, cooldownMs: 0, loop: true },
  scoutBench: { channel: 'machinery', instances: 1, cooldownMs: 0, loop: true },
  scoutCockpit: { channel: 'machinery', instances: 1, cooldownMs: 0, loop: true },
  scoutVentilation: { channel: 'environment', instances: 1, cooldownMs: 0, loop: true },
} as const
export type CueId = keyof typeof CUES
type LoopId = { [Id in CueId]: typeof CUES[Id]['loop'] extends true ? Id : never }[CueId]
export type LoopSources = Readonly<Partial<Record<LoopId, SoundPosition>>>
export interface SoundPosition {
  readonly rightM: number
  readonly distanceM: number
  /** 0 is unobstructed and 1 is maximally obstructed. */
  readonly obstruction?: number
  readonly level?: number
  readonly cutoffHz?: number
}

export function spatialMix(position?: SoundPosition) {
  if (!position) return { gain: 1, pan: 0, lowpassHz: 20_000 }
  const distance = Math.max(0, position.distanceM)
  const obstruction = Math.min(1, Math.max(0, position.obstruction ?? 0))
  return {
    gain: (position.level ?? 1) * (1 - obstruction * .7) / (1 + (distance / 4) ** 2),
    pan: Math.min(1, Math.max(-1, position.rightM / Math.max(2, distance))),
    lowpassHz: Math.min(position.cutoffHz ?? 20_000, 20_000 * (1 - obstruction) + 750 * obstruction),
  }
}

type Mix = ReturnType<typeof spatialMix>
export interface Voice {
  stop(fadeSeconds: number): void
  update(mix: Mix): void
}
export interface AudioBackend<Buffer> {
  unlock(): Promise<void>
  setHidden(hidden: boolean): void
  setPreferences(preferences: AudioPreferences): void
  load(id: CueId, variant: number): Promise<Buffer>
  start(buffer: Buffer, channel: Channel, mix: Mix, loop: boolean, ended: () => void, fadeSeconds?: number): Voice
  dispose(): void
}

type Scope = { active: boolean; hidden: boolean; view: string }
type Instance = { id: CueId; voice?: Voice; mix?: Mix }
export class AudioManager<Buffer> {
  private scope: Scope = { active: false, hidden: false, view: '' }
  private readonly failed = new Set<CueId>()
  private readonly instances = new Set<Instance>()
  private readonly nextVariant = new Map<CueId, number>()
  private readonly lastPlayed = new Map<CueId, number>()
  private loops: LoopSources = {}
  private readonly retryAfter = new Map<LoopId, number>()
  private unlocked = false
  private unlocking?: Promise<void>
  private disposed = false

  private readonly backend: AudioBackend<Buffer>
  private preferences: AudioPreferences
  private readonly now: () => number

  constructor(backend: AudioBackend<Buffer>, preferences: AudioPreferences, now: () => number) {
    this.backend = backend
    this.preferences = preferences
    this.now = now
    backend.setPreferences(preferences)
  }

  activeCueIds(): readonly CueId[] {
    return [...new Set([...this.instances].filter(instance => instance.voice).map(instance => instance.id))]
  }

  setPreferences(preferences: AudioPreferences) {
    if (this.disposed) return
    this.preferences = preferences
    this.backend.setPreferences(preferences)
    this.reconcileLoops(.12)
  }

  async unlock() {
    if (this.disposed || this.scope.hidden || this.unlocked) return
    this.unlocking ??= this.backend.unlock().then(() => {
      if (this.disposed) return
      this.unlocked = true
      this.backend.setHidden(this.scope.hidden)
      this.reconcileLoops(.12)
    }).catch((error: unknown) => {
      // Another trusted interaction can retry a failed browser unlock.
      report('warn', 'sound not unlocked', {}, error)
    }).finally(() => { this.unlocking = undefined })
    await this.unlocking
  }

  setScope(scope: Scope) {
    if (this.disposed) return
    const before = this.scope
    this.scope = scope
    if (!scope.active || scope.hidden || scope.view === 'ended') {
      this.stopAll(scope.hidden || scope.view === 'ended' ? 0 : .12)
    } else if (before.view !== scope.view) {
      for (const instance of this.instances) if (!CUES[instance.id].loop) this.stop(instance, .12)
      this.lastPlayed.clear()
    }
    if (before.hidden !== scope.hidden && this.unlocked) this.backend.setHidden(scope.hidden)
  }

  audible(id: CueId) {
    return !this.disposed && this.unlocked && this.scope.active && !this.scope.hidden && this.scope.view !== 'ended' &&
      this.preferences.volumes.master > 0 && this.preferences.volumes[CUES[id].channel] > 0
  }

  setLoops(sources: LoopSources, fadeSeconds = .12) {
    if (this.disposed) return
    this.loops = sources
    this.reconcileLoops(fadeSeconds)
  }

  private reconcileLoops(fadeSeconds: number) {
    for (const instance of this.instances) {
      if (!CUES[instance.id].loop) continue
      const position = this.loops[instance.id as LoopId]
      if (!position || !this.audible(instance.id)) this.stop(instance, fadeSeconds)
      else if (instance.voice) {
        const mix = spatialMix(position)
        const before = instance.mix!
        if (mix.gain !== before.gain || mix.pan !== before.pan || mix.lowpassHz !== before.lowpassHz) {
          instance.mix = mix
          instance.voice.update(mix)
        }
      }
    }
    for (const id of Object.keys(this.loops) as LoopId[]) {
      if (!this.loops[id] || !this.audible(id) || this.now() < (this.retryAfter.get(id) ?? 0) ||
        this.instances.size >= 8 || [...this.instances].some(instance => instance.id === id)) continue
      void this.start(id, () => this.loops[id], CUES[id].channel === 'music' ? MUSIC_FADE_SECONDS : fadeSeconds)
    }
  }

  async play(id: CueId, position?: SoundPosition, stillCurrent = () => true): Promise<boolean> {
    if (CUES[id].loop || !this.audible(id)) return false
    const cue = CUES[id]
    if (this.instances.size >= 8 || [...this.instances].filter(instance => instance.id === id).length >= cue.instances ||
      this.now() - (this.lastPlayed.get(id) ?? -Infinity) < cue.cooldownMs) return false
    return this.start(id, () => position, undefined, stillCurrent)
  }

  private async start(id: CueId, position: () => SoundPosition | undefined, fadeSeconds?: number, stillCurrent = () => true) {
    const cue = CUES[id]
    const instance: Instance = { id }
    this.instances.add(instance)
    try {
      const bank = FIELD_CLIPS[id as keyof typeof FIELD_CLIPS]
      const variant = this.nextVariant.get(id) ?? 0
      if (bank) this.nextVariant.set(id, (variant + 1) % bank.count)
      const buffer = await this.backend.load(id, variant)
      if (!this.instances.has(instance) || !this.audible(id) || !stillCurrent()) {
        this.instances.delete(instance)
        return false
      }
      instance.mix = spatialMix(position())
      instance.voice = this.backend.start(buffer, cue.channel, instance.mix, cue.loop, () => this.instances.delete(instance), fadeSeconds)
      if (!cue.loop) this.lastPlayed.set(id, this.now())
      return true
    } catch (error) {
      this.instances.delete(instance)
      // Loops try again and again.
      if (!this.failed.has(id)) report('warn', 'sound not played', { id }, error)
      this.failed.add(id)
      if (cue.loop) this.retryAfter.set(id as LoopId, this.now() + 1500)
      return false
    }
  }

  private stop(instance: Instance, fadeSeconds: number) {
    this.instances.delete(instance)
    instance.voice?.stop(fadeSeconds > 0 && CUES[instance.id].channel === 'music' ? MUSIC_FADE_SECONDS : fadeSeconds)
  }

  private stopAll(fadeSeconds: number) {
    for (const instance of this.instances) this.stop(instance, fadeSeconds)
    this.lastPlayed.clear()
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.stopAll(0)
    this.backend.dispose()
  }
}
