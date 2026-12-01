// Original Salimon synthesis. Run offline from client/ with Node and FFmpeg.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const sourceDir = new URL('../../art/sources/audio/', import.meta.url)
const runtimeDir = new URL('../assets/audio/', import.meta.url)
mkdirSync(sourceDir, { recursive: true })
mkdirSync(runtimeDir, { recursive: true })
const rate = 24_000
const tones = {
  'ui-confirm': [[0, 495, .12, .42], [.08, 660, .16, .6]],
  'ui-reject': [[0, 277, .11, .65], [.10, 219, .17, .54]],
  'ui-complete': [[0, 392, .15, .41], [.10, 523, .20, .58], [.24, 659, .24, .45]],
  'ui-deposit': [[0, 176, .075, .66], [.044, 111, .14, .8]],
  'ui-withdraw': [[0, 115, .085, .72], [.054, 197, .13, .67]],
  'ui-advisory': [[0, 550, .20, .58]],
  'ui-critical': [[0, 420, .19, .73], [.25, 420, .19, .73], [.50, 352, .28, .82]],
} as const

for (const [name, notes] of Object.entries(tones)) {
  const samples = Math.ceil(rate * (Math.max(...notes.map(([start, , len]) => start + len)) + .025))
  const wav = Buffer.alloc(44 + samples * 2)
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
  for (let i = 0; i < samples; i++) {
    let value = 0
    for (const [start, hz, duration, level] of notes) {
      const t = i / rate - start
      if (t < 0 || t >= duration) continue
      const envelope = Math.min(1, t / .009, (duration - t) / .025) * Math.exp(-4.2 * t)
      const phase = 2 * Math.PI * hz * t
      value += level * envelope * (.79 * Math.sin(phase) + .21 * Math.sin(phase * 2.01))
    }
    wav.writeInt16LE(Math.round(value * .38 * 32767), 44 + i * 2)
  }
  const source = fileURLToPath(new URL(`${name}.wav`, sourceDir))
  writeFileSync(source, wav)
  const runtime = fileURLToPath(new URL(`${name}.mp3`, runtimeDir))
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', source, '-map_metadata', '-1', '-c:a', 'libmp3lame', '-b:a', '64k', runtime])
}
