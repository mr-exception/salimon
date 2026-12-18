import { expect, test } from '@playwright/test'

test('fit, fund, quote, and restore one staged jump in the control panel', async ({ page }, info) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto('/tests/jump-console.html')
  const click = async (name: string) => page.getByRole('button', { name, exact: true }).click()
  const begin = page.getByRole('button', { name: 'Begin jump' })
  const status = page.getByRole('status')
  const journal = page.getByRole('region', { name: 'Ship journal' })
  await expect(begin).toBeDisabled()
  await click('Place at fixture mount')
  await click('Contribute one mineral')
  await click('Contribute one mineral')
  await click('Advance one tick')
  await click('Advance one tick')
  for (const unit of ['years', 'months', 'days', 'hours', 'minutes', 'seconds']) await expect(page.getByRole('spinbutton', { name: unit, exact: true })).toBeVisible()
  const seconds = page.getByRole('spinbutton', { name: 'seconds', exact: true })
  await seconds.fill('1')
  await expect(page.getByText('short at current charge')).toBeVisible()
  await expect(begin).toBeDisabled()
  await page.screenshot({ path: info.outputPath('insufficient-charge.png'), animations: 'disabled' })
  await seconds.fill('0.000001')
  await begin.click()
  await click('Advance one tick')
  await expect(status).toHaveText('Quantum transition · Verifying destination')
  await page.screenshot({ path: info.outputPath('staging.png'), animations: 'disabled' })
  await page.reload()
  await expect(status).toHaveText('Quantum transition · Verifying destination')
  await page.screenshot({ path: info.outputPath('staging-restored.png'), animations: 'disabled' })

  await page.evaluate(() => {
    const write = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (this !== localStorage) return write.call(this, key, value)
      Storage.prototype.setItem = write
      throw new DOMException('Injected journal save failure', 'QuotaExceededError')
    }
  })
  await click('Verify destination')
  await expect(page.getByRole('alert')).toContainText('Injected journal save failure')
  await expect(status).toHaveText('Quantum transition · Verifying destination')
  await expect(journal.getByText('arrival', { exact: true })).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('arrival-save-failure.png'), animations: 'disabled' })
  await page.reload()
  await expect(status).toHaveText('Quantum transition · Verifying destination')

  await click('Verify destination')
  await expect(status).toHaveText('Arrival committed.')
  await click('Verify destination')
  await expect(status).toHaveText('Arrival committed.')
  await page.reload()
  await expect(journal.getByText('arrival', { exact: true })).toHaveCount(1)
  await expect(journal.getByText('departure', { exact: true })).toHaveCount(1)
  expect(errors).toEqual([])
})
