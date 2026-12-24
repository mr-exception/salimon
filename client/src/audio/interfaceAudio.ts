export type InterfaceCue = 'uiConfirm' | 'uiReject' | 'uiComplete' | 'uiDeposit' | 'uiWithdraw'
export type WarningLevel = 'advisory' | 'warning' | 'critical'
export type WarningEvent = { readonly id: string; readonly level: WarningLevel }

const rules = {
  advisory: { rank: 1, interval: 300, repeat: false, cue: 'uiAdvisory' },
  warning: { rank: 2, interval: 900, repeat: true, cue: 'conditionWarning' },
  critical: { rank: 3, interval: 480, repeat: true, cue: 'uiCritical' },
} as const

export class InterfaceAudio {
  private previous: WarningEvent | undefined
  private completionIds: readonly (number | undefined)[] | undefined = []
  private lastWarningTick = -Infinity
  private nextWarningTick = 0
  private lastRank = 0
  private tick = -1
  private listening = false

  warning(tick: number, events: readonly WarningEvent[], listening: boolean) {
    const strongest = events.reduce<WarningEvent | undefined>((best, event) =>
      !best || rules[event.level].rank > rules[best.level].rank ? event : best, undefined)
    const before = this.previous
    const wasListening = this.listening && tick >= this.tick
    this.tick = tick
    this.previous = strongest
    this.listening = listening
    if (!listening || !wasListening) {
      this.lastWarningTick = -Infinity
      this.nextWarningTick = strongest ? tick + rules[strongest.level].interval : tick
      this.lastRank = strongest ? rules[strongest.level].rank : 0
      return
    }
    if (!strongest) return
    const rule = rules[strongest.level]
    const changed = strongest.id !== before?.id || strongest.level !== before.level
    const escalated = rule.rank > this.lastRank && tick >= this.lastWarningTick + 45
    if ((!changed && !rule.repeat) || (tick < this.nextWarningTick && !escalated)) return
    this.nextWarningTick = tick + rule.interval
    this.lastWarningTick = tick
    this.lastRank = rule.rank
    return { event: strongest, cue: rule.cue }
  }

  /** `undefined` means that the player cannot see the trays. What finished meanwhile stays silent. */
  completed(ids: readonly (number | undefined)[] | undefined, eligible: boolean) {
    const before = this.completionIds
    this.completionIds = ids
    return eligible && !!ids && !!before && ids.some((id, index) => id !== undefined && id !== before[index])
  }
}
