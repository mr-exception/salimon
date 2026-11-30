import type { Page } from '@playwright/test'

type Start = {
  op: 'start'; id: number; clip: string; loop: boolean; duration: number; channels: number
  rms: number; peak: number; seam: number; pan: number; cutoff: number; gain: number; fade: number
}
type Stop = { op: 'stop'; id: number; clip: string; fade: number }
type Disconnect = { op: 'disconnect'; id: number; clip: string }
type AudioRecord = Start | Stop | Disconnect

/** Observe real decoded buffers and the connected Web Audio graph without
 * supplying fake nodes, changing audio routing or controlling simulation. */
export async function observeAudio(page: Page) {
  await page.addInitScript(() => {
    const records: AudioRecord[] = []
    Object.defineProperty(window, 'salimonAudioRecords', { value: records })
    const encoded = new WeakMap<ArrayBuffer, string>()
    const decoded = new WeakMap<AudioBuffer, string>()
    const connections = new WeakMap<AudioNode, AudioNode>()
    const sources = new WeakMap<AudioBufferSourceNode, Start>()
    const onset = new WeakMap<AudioParam, number>()
    const fadeIn = new WeakMap<AudioParam, number>()
    let sequence = 0

    const arrayBuffer = Response.prototype.arrayBuffer
    Response.prototype.arrayBuffer = async function () {
      const data = await arrayBuffer.call(this)
      if (this.url) encoded.set(data, new URL(this.url).pathname.split('/').at(-1)!)
      return data
    }
    const decode = BaseAudioContext.prototype.decodeAudioData
    BaseAudioContext.prototype.decodeAudioData = async function (data, success, failure) {
      const name = encoded.get(data)
      const buffer = await decode.call(this, data, success, failure)
      if (name) decoded.set(buffer, name)
      return buffer
    }
    const connect = AudioNode.prototype.connect
    AudioNode.prototype.connect = function (...args: unknown[]) {
      if (args[0] instanceof AudioNode) connections.set(this, args[0])
      return Reflect.apply(connect, this, args)
    }
    const disconnect = AudioNode.prototype.disconnect
    AudioNode.prototype.disconnect = function (...args: unknown[]) {
      const result = Reflect.apply(disconnect, this, args)
      if (this instanceof AudioBufferSourceNode) {
        const start = sources.get(this)
        if (start) records.push({ op: 'disconnect', id: start.id, clip: start.clip })
      }
      return result
    }
    const setValue = AudioParam.prototype.setValueAtTime
    AudioParam.prototype.setValueAtTime = function (value, time) {
      onset.set(this, time)
      return setValue.call(this, value, time)
    }
    const linearRamp = AudioParam.prototype.linearRampToValueAtTime
    AudioParam.prototype.linearRampToValueAtTime = function (value, time) {
      const start = onset.get(this)
      if (value === 1 && start !== undefined) fadeIn.set(this, time - start)
      return linearRamp.call(this, value, time)
    }
    const start = AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start = function (...args) {
      start.apply(this, args)
      const buffer = this.buffer
      const clip = buffer && decoded.get(buffer)
      if (!buffer || !clip) return
      const filter = connections.get(this) as BiquadFilterNode
      const pan = connections.get(filter) as StereoPannerNode
      const gain = connections.get(pan) as GainNode
      const envelope = connections.get(gain) as GainNode
      const samples = buffer.getChannelData(0)
      const rms = Math.sqrt(samples.reduce((total, sample) => total + sample ** 2, 0) / samples.length)
      const peak = samples.reduce((max, sample) => Math.max(max, Math.abs(sample)), 0)
      const entry: Start = { op: 'start', id: ++sequence, clip, loop: this.loop, duration: buffer.duration,
        channels: buffer.numberOfChannels, rms, peak, seam: Math.abs(samples[0]! - samples.at(-1)!),
        pan: pan.pan.value, cutoff: filter.frequency.value, gain: gain.gain.value, fade: fadeIn.get(envelope.gain) ?? 0 }
      sources.set(this, entry)
      records.push(entry)
    }
    const stop = AudioBufferSourceNode.prototype.stop
    AudioBufferSourceNode.prototype.stop = function (when) {
      const fade = Math.max(0, (when ?? 0) - this.context.currentTime)
      stop.call(this, when)
      const entry = sources.get(this)
      if (entry) records.push({ op: 'stop', id: entry.id, clip: entry.clip, fade })
    }
  })
  return () => page.evaluate(() => Reflect.get(window, 'salimonAudioRecords') as AudioRecord[])
}
