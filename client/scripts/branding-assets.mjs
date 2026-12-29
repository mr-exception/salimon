// Makes every logo file of the client from one trace of the approved artwork. Run from client/ with Node.
import { readFile, writeFile } from 'node:fs/promises'
import sharp from 'sharp'

const art = '../art/sources/branding/', out = 'public/branding/'
const source = await readFile(art + 'logo.svg', 'utf8')
const [symbol, wordmark, subtitle] = ['symbol', 'wordmark', 'subtitle'].map(id =>
  source.match(new RegExp(`id="${id}" d="([^"]+)"`))[1])
const name = 'Salimon: Echoes of Absenat'
const path = (d, more = '') => `<path fill-rule="evenodd" d="${d}"${more}/>`
const svg = ([x, y, width, height], size, body, fill = '#fff', title = name) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${Math.round(size * height / width)}" viewBox="${x} ${y} ${width} ${height}"><title>${title}</title><g fill="${fill}">${body}</g></svg>\n`

const whole = path(symbol + wordmark + subtitle), box = [244, 222, 1054, 568]
await writeFile(out + 'logo.svg', svg(box, 1054, whole))
await writeFile(out + 'logo-mono.svg', svg(box, 1054, whole, '#09141c'))
// The same three parts beside each other, for windows without the height for the whole logo.
await writeFile(out + 'logo-wide.svg', svg([244, 0, 1642, 292], 1642,
  `<g transform="translate(-117 -180) scale(.805)">${path(symbol)}</g><g transform="translate(590 -583)">${path(wordmark + subtitle)}</g>`))
await writeFile(out + 'symbol.svg', svg([448, 222, 644, 365], 644, path(symbol), '#fff', 'Salimon'))

// The orbit is thinner than a pixel at these sizes, so an outline of the same color carries it.
const icon = (radius, room, stroke) => {
  const x = 770 - room / 2, y = 404.5 - room / 2
  return svg([x, y, room, room], 512, `<rect x="${x}" y="${y}" width="${room}" height="${room}" rx="${room * radius}" fill="#05070f"/>`
    + path(symbol, stroke ? ` stroke="#fff" stroke-width="${stroke}" stroke-linejoin="round"` : ''), '#fff', 'Salimon')
}
const favicon = icon(.16, 690, 8), app = icon(0, 800, 0)
await writeFile(out + 'favicon.svg', favicon)
await writeFile(out + 'app-icon.svg', app)
await sharp(Buffer.from(app)).resize(180).flatten({ background: '#05070f' }).png().toFile(out + 'apple-touch-icon.png')
const sizes = [16, 32, 48]
const pictures = await Promise.all(sizes.map(size => sharp(Buffer.from(favicon)).resize(size).png().toBuffer()))
const head = Buffer.alloc(6 + 16 * sizes.length)
head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4)
let offset = head.length
sizes.forEach((size, index) => {
  const at = 6 + 16 * index
  head.writeUInt8(size, at); head.writeUInt8(size, at + 1)
  head.writeUInt16LE(1, at + 4); head.writeUInt16LE(32, at + 6)
  head.writeUInt32LE(pictures[index].length, at + 8); head.writeUInt32LE(offset, at + 12)
  offset += pictures[index].length
})
await writeFile('public/favicon.ico', Buffer.concat([head, ...pictures]))

const social = await readFile(art + 'social.svg', 'utf8')
const composed = social.replace(/(<g id="logo"[^>]*>).*?(<\/g>)/s, (_, open, close) => open + whole + close)
await writeFile(art + 'social.svg', composed)
await sharp(Buffer.from(composed)).png({ compressionLevel: 9 }).toFile(out + 'social.png')
