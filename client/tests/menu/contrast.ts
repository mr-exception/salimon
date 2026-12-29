import type { Locator, Page } from '@playwright/test'
import { PNG } from 'pngjs'

const linear = (value: number) => { const v = value / 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4 }
const luminance = (r: number, g: number, b: number) => .2126 * linear(r) + .7152 * linear(g) + .0722 * linear(b)

/** The lowest contrast between the first words of an element and any pixel that is really behind them. */
export async function textContrast(page: Page, element: Locator) {
  await element.scrollIntoViewIfNeeded()
  const { color, box } = await element.evaluate(node => {
    const words = document.createTreeWalker(node, NodeFilter.SHOW_TEXT, text => text.textContent!.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP).nextNode()!
    const range = document.createRange()
    range.selectNodeContents(words)
    const { x, y, width, height } = range.getBoundingClientRect()
    return { color: getComputedStyle(words.parentElement!).color.match(/[\d.]+/g)!.slice(0, 3).map(Number), box: { x, y, width, height } }
  })
  const hide = await page.addStyleTag({ content: '* { color: transparent !important; transition: none !important }' })
  const { data } = PNG.sync.read(await page.screenshot({ clip: box }))
  await hide.evaluate(node => (node as Element).remove())
  const text = luminance(color[0], color[1], color[2])
  let lowest = Infinity
  for (let i = 0; i < data.length; i += 4) {
    const behind = luminance(data[i], data[i + 1], data[i + 2])
    lowest = Math.min(lowest, (Math.max(text, behind) + .05) / (Math.min(text, behind) + .05))
  }
  return lowest
}
