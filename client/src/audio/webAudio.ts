import flightStart from '../../assets/audio/flight-start.mp3?no-inline'
import flightDrive from '../../assets/audio/flight-drive.flac?no-inline'
import flightLanding from '../../assets/audio/flight-landing.flac?no-inline'
import flightTouchdown from '../../assets/audio/flight-touchdown.mp3?no-inline'
import uiConfirm from '../../assets/audio/ui-confirm.mp3?no-inline'
import uiReject from '../../assets/audio/ui-reject.mp3?no-inline'
import uiComplete from '../../assets/audio/ui-complete.mp3?no-inline'
import uiDeposit from '../../assets/audio/ui-deposit.mp3?no-inline'
import uiWithdraw from '../../assets/audio/ui-withdraw.mp3?no-inline'
import uiAdvisory from '../../assets/audio/ui-advisory.mp3?no-inline'
import uiCritical from '../../assets/audio/ui-critical.mp3?no-inline'
import musicRefuge from '../../assets/audio/music-refuge.mp3?no-inline'
import musicDiscovery from '../../assets/audio/music-discovery.mp3?no-inline'
import musicTension from '../../assets/audio/music-tension.mp3?no-inline'
import warning from '../../assets/audio/condition-warning.mp3?no-inline'
import door from '../../assets/audio/boarding-door.mp3?no-inline'
import doorLock from '../../assets/audio/scout-door-lock.mp3?no-inline'
import core from '../../assets/audio/scout-core.flac?no-inline'
import fabricator from '../../assets/audio/scout-fabricator.flac?no-inline'
import bench from '../../assets/audio/scout-bench.flac?no-inline'
import cockpit from '../../assets/audio/scout-cockpit.flac?no-inline'
import ventilation from '../../assets/audio/scout-ventilation.flac?no-inline'
import { DEFAULT_VOLUMES, FIELD_CLIPS, type AudioBackend, type AudioChannel, type AudioPreferences, type CueId } from './audioManager.ts'

const urls: Record<Exclude<CueId, keyof typeof FIELD_CLIPS>, string> = {
  musicRefuge, musicDiscovery, musicTension,
  flightStart, flightDrive, flightLanding, flightTouchdown,
  uiConfirm, uiReject, uiComplete, uiDeposit, uiWithdraw, uiAdvisory, uiCritical,
  conditionWarning: warning, boardingDoor: door, boardingLock: doorLock,
  scoutCore: core, scoutFabricator: fabricator, scoutBench: bench,
  scoutCockpit: cockpit, scoutVentilation: ventilation,
}

const fieldClips = import.meta.glob<string>('../../assets/audio/{step,mine}-*.mp3', {
  eager: true, query: '?no-inline', import: 'default',
})
function cueUrl(id: CueId, variant: number): string {
  const bank = FIELD_CLIPS[id as keyof typeof FIELD_CLIPS]
  return bank ? fieldClips[`../../assets/audio/${bank.filename}-${variant + 1}.mp3`]! : urls[id as keyof typeof urls]
}

export function createWebAudio(): AudioBackend<AudioBuffer> {
  let context: AudioContext | undefined
  const buses = new Map<AudioChannel, GainNode>()
  const panners = new Map<StereoPannerNode, number>()
  const buffers = new Map<string, Promise<AudioBuffer>>()
  const fetches = new AbortController()
  let preferences: AudioPreferences = { volumes: DEFAULT_VOLUMES, mono: false }

  function applyPreferences() {
    if (!context) return
    for (const [key, gain] of buses) gain.gain.setTargetAtTime(preferences.volumes[key] / 100, context.currentTime, .025)
    for (const [panner, pan] of panners) panner.pan.setTargetAtTime(preferences.mono ? 0 : pan, context.currentTime, .025)
  }

  return {
    async unlock() {
      if (!context) {
        context = new AudioContext()
        const master = context.createGain()
        master.gain.value = preferences.volumes.master / 100
        master.connect(context.destination)
        buses.set('master', master)
        for (const key of Object.keys(DEFAULT_VOLUMES) as AudioChannel[]) {
          if (key === 'master') continue
          const gain = context.createGain()
          gain.gain.value = preferences.volumes[key] / 100
          gain.connect(master)
          buses.set(key, gain)
        }
      }
      await context.resume()
    },
    setHidden(hidden) {
      if (!context || context.state === 'closed') return
      void (hidden ? context.suspend() : context.resume()).catch(() => {})
    },
    setPreferences(next) {
      preferences = next
      applyPreferences()
    },
    load(id, variant) {
      const current = context!, url = cueUrl(id, variant)
      const existing = buffers.get(url)
      if (existing) return existing
      const pending = fetch(url, { signal: fetches.signal }).then(response => {
        if (!response.ok) throw new Error(`Audio cue ${id} could not be loaded`)
        return response.arrayBuffer()
      }).then(data => current.decodeAudioData(data)).catch(error => {
        buffers.delete(url)
        throw error
      })
      buffers.set(url, pending)
      return pending
    },
    start(buffer, channel, mix, loop, ended, fadeSeconds = .018) {
      const current = context!
      const voice = current.createBufferSource()
      voice.buffer = buffer
      voice.loop = loop
      const positionGain = current.createGain()
      const envelope = current.createGain()
      const filter = current.createBiquadFilter()
      filter.type = 'lowpass'
      filter.frequency.value = mix.lowpassHz
      const panner = current.createStereoPanner()
      panners.set(panner, mix.pan)
      panner.pan.value = preferences.mono ? 0 : mix.pan
      positionGain.gain.value = mix.gain
      voice.connect(filter).connect(panner).connect(positionGain).connect(envelope).connect(buses.get(channel)!)
      const now = current.currentTime
      envelope.gain.setValueAtTime(0, now)
      envelope.gain.linearRampToValueAtTime(1, now + fadeSeconds)
      voice.onended = () => {
        panners.delete(panner)
        voice.disconnect()
        filter.disconnect()
        panner.disconnect()
        positionGain.disconnect()
        envelope.disconnect()
        ended()
      }
      voice.start()
      const retarget = (parameter: AudioParam, value: number, at: number) => {
        parameter.cancelScheduledValues(at)
        parameter.setTargetAtTime(value, at, .025)
      }
      return {
        update(next) {
          const at = current.currentTime
          panners.set(panner, next.pan)
          retarget(panner.pan, preferences.mono ? 0 : next.pan, at)
          retarget(positionGain.gain, next.gain, at)
          retarget(filter.frequency, next.lowpassHz, at)
        },
        stop(seconds) {
          const at = current.currentTime
          if (typeof envelope.gain.cancelAndHoldAtTime === 'function') envelope.gain.cancelAndHoldAtTime(at)
          else envelope.gain.cancelScheduledValues(at)
          envelope.gain.linearRampToValueAtTime(0, at + seconds)
          voice.stop(at + seconds)
        },
      }
    },
    dispose() {
      fetches.abort()
      buffers.clear()
      panners.clear()
      for (const gain of buses.values()) gain.disconnect()
      buses.clear()
      if (context && context.state !== 'closed') void context.close().catch(() => {})
    },
  }
}
