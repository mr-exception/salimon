// Original Salimon compositions. Run offline from client/ with Node and FFmpeg.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const rate = 24_000
const duration = 18
const samples = rate * duration
const sourceDir = new URL('../../art/sources/audio/', import.meta.url)
const runtimeDir = new URL('../assets/audio/', import.meta.url)
mkdirSync(sourceDir, { recursive: true })
mkdirSync(runtimeDir, { recursive: true })

const tracks = {
  refuge: [[45, 52, 59, 62], [43, 50, 57, 62], [45, 52, 57, 64]],
  discovery: [[48, 55, 62, 64], [50, 57, 64, 69], [45, 52, 60, 67]],
  tension: [[38, 45, 56, 57], [36, 43, 51, 57], [38, 45, 53, 56]],
}
const wave = (cycles: number) => Math.sin(2 * Math.PI * cycles)
const smooth = (fraction: number) => Math.sin(Math.PI * Math.max(0, Math.min(1, fraction)) / 2) ** 2

for (const [name, chords] of Object.entries(tracks)) {
  const pcm = [new Float64Array(samples), new Float64Array(samples)]
  for (const [chord, notes] of chords.entries()) {
    for (const [voice, note] of notes.entries()) {
      const start = chord * 4.65 + voice * .29
      const length = 7.8 - voice * .47
      const hz = 440 * 2 ** ((note - 69) / 12)
      for (let i = Math.floor(start * rate); i < Math.min(samples, (start + length) * rate); i++) {
        const t = i / rate - start
        const envelope = smooth(t / (1.45 + voice * .32)) * smooth((length - t) / 2.7)
        const shimmer = .81 + .19 * wave(t * (.21 + voice * .032) + chord * .2)
        for (const [side, channel] of pcm.entries()) {
          const detune = 1 + (side ? 1 : -1) * (voice + 1) * .00053
          const phase = hz * t * detune
          channel[i] += envelope * shimmer / (1 + voice * .41) * (.8 * wave(phase) + .17 * wave(phase * 2) + .03 * wave(phase * 3))
        }
      }
    }
  }
  let energy = 0, peak = 0
  for (let i = 0; i < samples; i++) {
    const tail = smooth((duration - i / rate) / 2)
    for (const channel of pcm) {
      channel[i] *= tail
      energy += channel[i] ** 2
      peak = Math.max(peak, Math.abs(channel[i]))
    }
  }
  const gain = Math.min(.09 / Math.sqrt(energy / (2 * samples)), .55 / peak)
  const wav = Buffer.alloc(44 + samples * 4)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(2, 22)
  wav.writeUInt32LE(rate, 24)
  wav.writeUInt32LE(rate * 4, 28)
  wav.writeUInt16LE(4, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(wav.length - 44, 40)
  for (let i = 0; i < samples; i++) {
    for (const [side, channel] of pcm.entries()) wav.writeInt16LE(Math.round(channel[i] * gain * 32767), 44 + i * 4 + side * 2)
  }
  const source = fileURLToPath(new URL(`music-${name}.wav`, sourceDir))
  writeFileSync(source, wav)
  const runtime = fileURLToPath(new URL(`music-${name}.mp3`, runtimeDir))
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', source, '-map_metadata', '-1', '-c:a', 'libmp3lame', '-b:a', '96k', runtime])
}
