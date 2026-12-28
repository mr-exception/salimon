import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { checkPolicyVersions, currentPolicies, renderPolicy, type PolicyName } from './policy-pages.ts'

const names = Object.keys(currentPolicies) as PolicyName[]
const page = (name: PolicyName) => renderPolicy(readFileSync(new URL(`../${name}.html`, import.meta.url), 'utf8'), name)

test('each policy page shows its version and text without any script', () => {
  for (const name of names) {
    const html = page(name)
    assert.ok(html.includes(`<strong data-policy-version>${currentPolicies[name]}</strong>`))
    assert.equal(html.match(/<h1[ >]/g)?.length, 1)
    assert.ok(html.match(/<h2[ >]/g)!.length > 5)
    assert.doesNotMatch(html, /<script|<!-- policy -->/)
    assert.match(html, /<a [^>]*href="\/">/)
  }
  assert.throws(() => renderPolicy('<main></main>', 'terms'), /one place/)
})

test('a draft says so and marks every open decision', () => {
  for (const name of names) {
    const html = page(name)
    const open = html.match(/<mark>To be decided: [^<]+<\/mark>/g) ?? []
    assert.equal(html.match(/<mark>/g)?.length ?? 0, open.length)
    if (open.length) assert.match(html, /class="policy-draft"/)
  }
})

test('the build refuses a version that the linked page does not show', () => {
  const env = {
    VITE_B1_TERMS_URL: 'https://salimon.test/terms', VITE_B1_TERMS_VERSION: currentPolicies.terms,
    VITE_B1_PRIVACY_URL: 'https://salimon.test/privacy/', VITE_B1_PRIVACY_VERSION: currentPolicies.privacy,
  }
  checkPolicyVersions(env)
  checkPolicyVersions({})
  checkPolicyVersions({ ...env, VITE_B1_TERMS_URL: 'https://elsewhere.test/legal', VITE_B1_TERMS_VERSION: '7' })
  assert.throws(() => checkPolicyVersions({ ...env, VITE_B1_TERMS_VERSION: 'old' }), /VITE_B1_TERMS_VERSION is "old"/)
  assert.throws(() => checkPolicyVersions({ ...env, VITE_B1_PRIVACY_VERSION: 'old' }), /VITE_B1_PRIVACY_VERSION is "old"/)
})
