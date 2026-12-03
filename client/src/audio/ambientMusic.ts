import type { CueId } from './audioManager.ts'

export const MUSIC_FADE_SECONDS = 1.2
const TRACK_TICKS = 14 * 60
const SILENCE_TICKS = 52 * 60
const FIRST_ROUTINE_TICKS = 24 * 60

const tracks = {
  calm: 'musicRefuge',
  discovery: 'musicDiscovery',
  travel: 'musicDiscovery',
  danger: 'musicTension',
  safe: 'musicRefuge',
} as const satisfies Record<string, CueId>
type MusicContext = keyof typeof tracks
export type MusicCue = typeof tracks[MusicContext]

export interface MusicSample {
  tick: number
  audible: boolean
  inside: boolean
  travelling: boolean
  knownDanger: boolean
  selectedContact: string | null
  inspectedLandmarks: readonly { readonly landmarkId: string | null }[]
}

/** Presentation scheduling uses committed ticks and player-visible knowledge only. */
export class AmbientMusic {
  private before?: MusicSample
  private seen = new Set<string>()
  private cue?: MusicCue
  private finish = 0
  private available = 0
  private insideSince?: number
  private returningFromDanger = false

  update(next: MusicSample): MusicCue | undefined {
    const before = this.before
    this.before = next
    const reset = !before || next.tick < before.tick
    if (reset) {
      this.seen.clear()
      this.cue = undefined
      this.available = next.tick
      this.insideSince = undefined
      this.returningFromDanger = false
    }

    if (!next.inside || next.knownDanger) this.insideSince = undefined
    else this.insideSince ??= next.tick
    if (!next.inside && next.knownDanger) this.returningFromDanger = true
    const recoveredAboard = next.inside && !next.knownDanger && (this.returningFromDanger || before?.knownDanger)
    if (recoveredAboard) this.returningFromDanger = false

    let discovery = false
    const discover = (key: string) => {
      if (!this.seen.has(key)) discovery = true
      this.seen.add(key)
    }
    if (next.selectedContact) discover(`contact:${next.selectedContact}`)
    if (reset || next.inspectedLandmarks !== before.inspectedLandmarks) {
      for (const { landmarkId } of next.inspectedLandmarks) if (landmarkId) discover(`landmark:${landmarkId}`)
    }

    if (!next.audible || next.tick >= this.finish) this.cue = undefined
    if (!next.audible || this.cue || next.tick < this.available) return this.cue
    if (reset || !before.audible) return

    let context: MusicContext | undefined
    if (next.knownDanger && !before.knownDanger) context = 'danger'
    else if (discovery && !next.knownDanger) context = 'discovery'
    else if (recoveredAboard) context = 'safe'
    else if (next.travelling && !before.travelling && !next.knownDanger) context = 'travel'
    else if (this.insideSince !== undefined && next.tick - this.insideSince >= FIRST_ROUTINE_TICKS) context = 'calm'
    if (!context) return

    this.cue = tracks[context]
    this.finish = next.tick + TRACK_TICKS
    this.available = this.finish + SILENCE_TICKS
    return this.cue
  }
}
