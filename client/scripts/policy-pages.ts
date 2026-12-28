import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import type { Plugin } from 'vite'

/** The published version of each policy. The text of a version lives in `policies/<name>/<version>.html` and keeps that name,
 * because accounts record the version that they accepted. */
export const currentPolicies = { terms: 'private-1', privacy: 'private-1' } as const
export type PolicyName = keyof typeof currentPolicies

const slot = '<!-- policy -->'

export function renderPolicy(shell: string, name: PolicyName) {
  const version = currentPolicies[name]
  if (shell.split(slot).length !== 2) throw new Error(`${name}.html needs one place for its text`)
  const text = readFileSync(new URL(`../policies/${name}/${version}.html`, import.meta.url), 'utf8')
  return shell.replace(slot, () => `<p class="policy-version">Version <strong data-policy-version>${version}</strong></p>\n${text}`)
}

/** Registration sends the configured version, so it must be the one that the linked page shows. Policies on other addresses are not checked. */
export function checkPolicyVersions(env: Readonly<Record<string, string | undefined>>) {
  for (const name of Object.keys(currentPolicies) as PolicyName[]) {
    const prefix = 'VITE_B1_' + name.toUpperCase(), url = env[prefix + '_URL'], version = env[prefix + '_VERSION']
    if (!url || !version || !URL.canParse(url) || new URL(url).pathname.replace(/\/$/, '') !== '/' + name) continue
    if (version !== currentPolicies[name]) {
      throw new Error(`${prefix}_VERSION is "${version}", but ${url} shows version "${currentPolicies[name]}". Set both this and Core's version to "${currentPolicies[name]}"`)
    }
  }
}

export function policyPages(): Plugin {
  return {
    name: 'policy-pages',
    configResolved(config) { checkPolicyVersions(config.env) },
    transformIndexHtml: {
      order: 'pre',
      handler(html, { filename }) {
        const name = basename(filename, '.html')
        return Object.hasOwn(currentPolicies, name) ? renderPolicy(html, name as PolicyName) : html
      },
    },
  }
}
