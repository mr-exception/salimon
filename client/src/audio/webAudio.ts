import warning from '../../assets/audio/condition-warning.mp3?no-inline'
import door from '../../assets/audio/boarding-door.mp3?no-inline'
import doorLock from '../../assets/audio/scout-door-lock.mp3?no-inline'
import core from '../../assets/audio/scout-core.flac?no-inline'
import fabricator from '../../assets/audio/scout-fabricator.flac?no-inline'
import bench from '../../assets/audio/scout-bench.flac?no-inline'
import cockpit from '../../assets/audio/scout-cockpit.flac?no-inline'
import ventilation from '../../assets/audio/scout-ventilation.flac?no-inline'
import { DEFAULT_VOLUMES, type AudioBackend, type AudioChannel, type AudioPreferences, type CueId } from './audioManager.ts'

const urls: Record<CueId, string> = {
  conditionWarning: warning, boardingDoor: door, boardingLock: doorLock,
  scoutCore: core, scoutFabricator: fabricator, scoutBench: bench,
  scoutCockpit: cockpit, scoutVentilation: ventilation,
}

export function createWebAudio(): AudioBackend<AudioBuffer> {
  let context: AudioContext | undefined
  const buses = new Map<AudioChannel, GainNode>()
  const panners = new Map<StereoPannerNode, number>()
  const buffers = new Map<CueId, Promise<AudioBuffer>>()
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
    load(id) {
      const current = context!
      const existing = buffers.get(id)
      if (existing) return existing
      const pending = fetch(urls[id], { signal: fetches.signal }).then(response => {
        if (!response.ok) throw new Error(`Audio cue ${id} could not be loaded`)
        return response.arrayBuffer()
      }).then(data => current.decodeAudioData(data)).catch(error => {
        buffers.delete(id)
        throw error
      })
      buffers.set(id, pending)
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
