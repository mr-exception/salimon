import { expect, test } from '@playwright/test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { compareUIReference, type UIManifest } from '../scripts/ui-reference.ts'
import { compareImages, POLICY, sha256 } from '../scripts/visual-comparison.ts'
import { screens, settle } from './menu/screens.ts'

const directory = 'tests/menu-baselines'
const candidate = process.env.SALIMON_MENU_CANDIDATES
if (candidate && (process.env.CI || !isAbsolute(candidate) || !resolve(candidate).startsWith(resolve('test-results') + '/'))) {
  throw Error('Menu candidates require an absolute ignored client/test-results directory outside CI')
}
/** One page per picture is compared with it. The others are compared without, which keeps the files small. */
const withPicture = ['sign-in', 'lobby', 'credits']

for (const [name, { open }] of Object.entries(screens)) {
  test(`MENU-1420 ${name} looks like its reference`, async ({ page }, info) => {
    const environment = { browser: page.context().browser()!.version(), playwright: JSON.parse(await readFile('node_modules/@playwright/test/package.json', 'utf8')).version,
      platform: process.platform, arch: process.arch, viewport: page.viewportSize(), dpr: 1, locale: 'en-US', timezone: 'UTC', reducedMotion: 'reduce',
      fonts: Object.fromEntries(await Promise.all(['DejaVuSans.ttf', 'DejaVuSans-Bold.ttf', 'fonts.conf'].map(async file => [file, sha256(await readFile(`tests/assets/${file}`))]))), policy: POLICY }
    const file = `${name}.png`
    if (!withPicture.includes(name)) await page.route('**/assets/menu/**', route => route.abort())
    await open(page)
    await settle(page)
    if (process.env.SALIMON_MENU_MUTATION === 'visual') await page.addStyleTag({ content: '.expedition-ui.menu-page .ui-button--primary { background: #f00 !important }' })
    const actual = await page.screenshot({ caret: 'hide', animations: 'disabled' })
    const again = await page.screenshot({ caret: 'hide', animations: 'disabled' })
    await writeFile(info.outputPath(file), actual)
    expect(compareImages(actual, again).pass, `MENU_REPEAT ${name}`).toBe(true)
    if (candidate) {
      await mkdir(candidate, { recursive: true })
      const path = `${candidate}/manifest.json`
      const manifest: UIManifest = JSON.parse(await readFile(path, 'utf8').catch(() => 'null')) ?? { schema: 1, review: 'PENDING_OWNER_REVIEW', environment, images: {} }
      await writeFile(`${candidate}/${file}`, actual)
      await writeFile(path, JSON.stringify({ ...manifest, environment, images: { ...manifest.images, [file]: sha256(actual) } }, null, 2) + '\n')
      return
    }
    const manifest: UIManifest = JSON.parse(await readFile(`${directory}/manifest.json`, 'utf8'))
    expect(environment, 'UI_ENVIRONMENT_DRIFT: propose reviewed references separately').toEqual(manifest.environment)
    expect(Object.keys(manifest.images).sort()).toEqual(Object.keys(screens).map(key => key + '.png').sort())
    await compareUIReference(directory, manifest, file, actual, info.outputDir)
  })
}
