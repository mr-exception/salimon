// Original Salimon synthesis. Run offline from client/ with Node and FFmpeg.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const sampleRate = 48_000
const tau = 2 * Math.PI
const sourceDir = process.argv[2] ?? fileURLToPath(new URL('../../art/sources/audio/', import.meta.url))
const runtimeDir = process.argv[3] ?? fileURLToPath(new URL('../assets/audio/', import.meta.url))
const tone = (hz: number, t: number, phase = 0) => Math.sin(tau * hz * t + phase)

function noiseBand(seed: number, low: number, high: number, count: number) {
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 2 ** 32
  }
  // Integer frequency components repeat exactly after one second.
  const modes = Array.from({ length: count }, () => ({
    hz: Math.floor(low + (high - low) * next()),
    phase: tau * next(),
  }))
  return (t: number) => modes.reduce((sum, mode) => sum + tone(mode.hz, t, mode.phase), 0) / Math.sqrt(count)
}

function writeCue(name: string, duration: number, targetRms: number, signal: (t: number) => number, loop: boolean) {
  const samples = Float64Array.from({ length: Math.round(sampleRate * duration) }, (_, i) => signal(i / sampleRate))
  const meanSquare = samples.reduce((sum, sample) => sum + sample ** 2, 0) / samples.length
  const peak = samples.reduce((max, sample) => Math.max(max, Math.abs(sample)), 0)
  const gain = Math.min(targetRms / Math.sqrt(meanSquare), .72 / peak)
  const wav = Buffer.alloc(44 + samples.length * 2)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(sampleRate, 24)
  wav.writeUInt32LE(sampleRate * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(samples.length * 2, 40)
  samples.forEach((sample, i) => wav.writeInt16LE(Math.round(sample * gain * 32767), 44 + i * 2))
  const source = resolve(sourceDir, name + '.wav')
  writeFileSync(source, wav)
  const codec = loop ? ['-c:a', 'flac', '-compression_level', '8'] : ['-c:a', 'libmp3lame', '-b:a', '64k']
  const output = resolve(runtimeDir, name + (loop ? '.flac' : '.mp3'))
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', source, '-map_metadata', '-1', ...codec, output])
}

mkdirSync(sourceDir, { recursive: true })
mkdirSync(runtimeDir, { recursive: true })

const core = noiseBand(4201, 70, 260, 16)
const fabricator = noiseBand(3801, 190, 720, 24)
const bench = noiseBand(1009, 310, 1350, 27)
const electronics = noiseBand(7001, 130, 450, 17)
const ventilation = noiseBand(8101, 160, 1700, 76)
const latch = noiseBand(1109, 300, 3800, 59)
writeCue('scout-core', 1, .058, t => tone(49, t) + .38 * tone(98, t) + .15 * core(t), true)
writeCue('scout-fabricator', 1, .075, t =>
  (tone(99, t) + .24 * tone(198, t) + .52 * fabricator(t)) * (.61 + .26 * tone(5, t) + .13 * tone(10, t)), true)
writeCue('scout-bench', 1, .068, t =>
  (tone(146, t) + .38 * tone(292, t) + .65 * bench(t)) * (.7 + .3 * tone(11, t)), true)
writeCue('scout-cockpit', 1, .037, t => tone(122, t) + .35 * tone(183, t) + .10 * electronics(t), true)
writeCue('scout-ventilation', 1, .034, t => ventilation(t) * (.88 + .12 * tone(2, t)) + .17 * tone(84, t), true)
writeCue('scout-door-lock', .41, .077, t => {
  const motor = Math.sin(Math.PI * Math.min(1, t / .27)) ** 2 * (tone(112 - 42 * t, t) + .48 * tone(224 - 60 * t, t))
  const impact = t >= .23 ? (1 - Math.exp(-160 * (t - .23))) * Math.exp(-25 * (t - .23)) * (tone(68, t) + latch(t)) : 0
  return (motor + 1.3 * impact) * Math.min(1, (.41 - t) / .06)
}, false)

const steps = [
  { material: 'deck', fundamental: 111, low: 300, high: 1600, grit: .22, seconds: .22 },
  { material: 'regolith', fundamental: 58, low: 330, high: 2600, grit: .84, seconds: .23 },
  { material: 'sand', fundamental: 46, low: 220, high: 1500, grit: 1.05, seconds: .28 },
  { material: 'rock', fundamental: 93, low: 480, high: 3700, grit: .76, seconds: .20 },
  { material: 'ice', fundamental: 128, low: 710, high: 4700, grit: .88, seconds: .24 },
]
for (const [material, step] of steps.entries()) {
  for (let variant = 1; variant <= 6; variant++) {
    const grit = noiseBand(9101 + material * 130 + variant * 47, step.low, step.high, 52)
    const duration = step.seconds + variant * .004
    const pitch = step.fundamental + variant * 2
    writeCue(`step-${step.material}-${variant}`, duration, .058 + (variant % 3) * .003, t => {
      const heel = (1 - Math.exp(-242 * t)) * Math.exp(-(24 + variant * .7) * t)
      const toeTime = Math.max(0, t - .065 - variant * .002)
      const toe = (1 - Math.exp(-136 * toeTime)) * Math.exp(-24 * toeTime)
      return (heel * (tone(pitch, t) + step.grit * grit(t)) + .52 * step.grit * toe * grit(t + .023))
        * Math.min(1, (duration - t) / .032)
    }, false)
  }
}

for (const [material, contact] of ['mineral', 'biomass'].entries()) {
  for (let variant = 1; variant <= 4; variant++) {
    const debris = noiseBand(12011 + material * 163 + variant * 133, 420, material === 0 ? 3900 : 2200, 72)
    const duration = .23 + material * .03 + variant * .008
    writeCue(`mine-${contact}-${variant}`, duration, .073 + (variant % 3) * .002, t => {
      const attack = 1 - Math.exp(-240 * t), decay = Math.exp(-(21 - material * 5) * t)
      const strike = tone(129 + variant * 8 - material * 55, t) + .39 * tone(268 + 17 * variant, t)
      return attack * decay * (strike * (1 - .5 * material) + .9 * debris(t)) * Math.min(1, (duration - t) / .042)
    }, false)
  }
}
