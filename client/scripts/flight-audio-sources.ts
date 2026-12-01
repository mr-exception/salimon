// Original Salimon synthesis for hull-transmitted machinery. Run offline from client/.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const rate = 24_000
const sourceDir = new URL('../../art/sources/audio/', import.meta.url)
const runtimeDir = new URL('../assets/audio/', import.meta.url)
mkdirSync(sourceDir, { recursive: true })
mkdirSync(runtimeDir, { recursive: true })
const wave = (cycles: number) => Math.sin(2 * Math.PI * cycles)
const motor = (t: number) => .58 * wave(48 * t) + .25 * wave(96 * t + .12) + .10 * wave(143 * t)
const signal = {
  'flight-start': { duration: .54, loop: false, sample: (t: number) => {
    const envelope = Math.sin(Math.PI * t / .54) ** 2
    const spin = 39 * t + 38 * t ** 2
    return envelope * (.68 * wave(spin) + .22 * wave(spin * 2.01) + .1 * wave(spin * 3.28))
  } },
  'flight-drive': { duration: 1, loop: true, sample: (t: number) => motor(t) * (.8 + .12 * wave(3 * t) + .08 * wave(5 * t)) },
  'flight-landing': { duration: 1, loop: true, sample: (t: number) =>
    (.55 * wave(65 * t) + .24 * wave(131 * t) + .20 * wave(203 * t)) * (.68 + .23 * wave(5 * t) + .09 * wave(10 * t)) },
  'flight-touchdown': { duration: .46, loop: false, sample: (t: number) =>
    (1 - Math.exp(-180 * t)) * Math.exp(-12 * t) * Math.min(1, (.46 - t) / .04)
      * (.72 * wave(70 * t - 20 * t ** 2) + .28 * wave(123 * t) + .12 * wave(205 * t)) },
}

for (const [name, { duration, sample, loop }] of Object.entries(signal)) {
  const count = Math.round(duration * rate)
  const samples = Float64Array.from({ length: count }, (_, i) => sample(i / rate))
  const energy = samples.reduce((sum, value) => sum + value ** 2, 0) / count
  const peak = samples.reduce((max, value) => Math.max(max, Math.abs(value)), 0)
  const gain = Math.min(.09 / Math.sqrt(energy), .57 / peak)
  const wav = Buffer.alloc(44 + count * 2)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(rate, 24)
  wav.writeUInt32LE(rate * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(wav.length - 44, 40)
  samples.forEach((value, i) => wav.writeInt16LE(Math.round(value * gain * 32767), 44 + i * 2))
  const source = fileURLToPath(new URL(`${name}.wav`, sourceDir))
  writeFileSync(source, wav)
  const runtime = fileURLToPath(new URL(`${name}.${loop ? 'flac' : 'mp3'}`, runtimeDir))
  const codec = loop ? ['-c:a', 'flac', '-compression_level', '8'] : ['-c:a', 'libmp3lame', '-b:a', '64k']
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', source, '-map_metadata', '-1', ...codec, runtime])
}
