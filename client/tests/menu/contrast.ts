import type { Locator, Page } from '@playwright/test'
import { PNG } from 'pngjs'

const linear = (value: number) => { const v = value / 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4 }
const luminance = (r: number, g: number, b: number) => .2126 * linear(r) + .7152 * linear(g) + .0722 * linear(b)

/** The lowest contrast between the text color of an element and any pixel that is really behind it. */
export async function textContrast(page: Page, element: Locator) {
  await element.scrollIntoViewIfNeeded()
  const color = await element.evaluate(node => getComputedStyle(node).color.match(/[\d.]+/g)!.slice(0, 3).map(Number))
  const box = (await element.boundingBox())!
  const hide = await page.addStyleTag({ content: '* { color: transparent !important; transition: none !important }' })
  const { data, width, height } = PNG.sync.read(await page.screenshot({ clip: box }))
  await hide.evaluate(node => (node as Element).remove())
  const text = luminance(color[0], color[1], color[2])
  let lowest = Infinity
  // The frame of a control is not behind its text.
  for (let y = 6; y < height - 6; y++) for (let x = 6; x < width - 6; x++) {
    const i = (y * width + x) * 4, behind = luminance(data[i], data[i + 1], data[i + 2])
    lowest = Math.min(lowest, (Math.max(text, behind) + .05) / (Math.min(text, behind) + .05))
  }
  return lowest
}
