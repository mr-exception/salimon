// The menu checks with real CSS defects. Only the named failure counts.
import { spawnSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

for (const [mutation, project, grep, signature] of [
  ['visual', 'references', 'MENU-1420 sign-in looks', 'UI_PIXEL_MISMATCH: sign-in.png'],
  ['layout', 'menu', 'MENU-1420 lobby fits', 'MENU_OVERFLOW'],
]) {
  const output = resolve(`test-results/menu-negative-${mutation}`)
  const { status, stdout, stderr, error } = spawnSync(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', '--config', 'playwright.menu.config.ts', '--project', project, '--grep', grep, '--trace', 'off'], {
    env: { ...process.env, SALIMON_MENU_CANDIDATES: '', SALIMON_MENU_MUTATION: mutation, SALIMON_EVIDENCE_DIR: output }, encoding: 'utf8', timeout: 240_000, maxBuffer: 4e6 })
  await mkdir(output, { recursive: true })
  await writeFile(`${output}/command.log`, `${stdout}\n${stderr}`)
  if (error || status !== 1 || !stdout.includes(signature) || !/\n\s+1 failed/.test(stdout)) throw Error(`The menu checks did not catch the ${mutation} defect; inspect ${output}`)
  console.log(`${mutation}: caught (${signature})`)
}
