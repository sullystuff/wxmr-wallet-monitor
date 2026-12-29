import { chromium } from 'playwright'
import assert from 'node:assert/strict'
const browser = await chromium.launch()
const page = await browser.newPage()
page.setDefaultTimeout(5000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
try {
  await page.goto(process.env.VIEWER_URL || 'http://127.0.0.1:3210')
  await page.waitForSelector('tr.out', { timeout: 90000 })
  await page.locator('tr.out td:last-child button').first().click()
  assert.match(await page.locator('dialog').innerText(), /Withdrawal request/)
  await page.click('#close')
  await page.selectOption('#filter', 'Outgoing')
  assert.equal(await page.locator('tr.in').count(), 0)
  await page.fill('#search', 'no-match-for-this')
  assert.equal(await page.locator('tr.out').count(), 0)
  await page.fill('#search', '')
  const download = page.waitForEvent('download')
  await page.click('#export')
  assert.match((await download).suggestedFilename(), /csv$/)
  await page.click('[data-tab=pending]')
  assert.equal(await page.locator('tbody .status:not(.pending)').count(), 0)
  await page.click('[data-tab=heartbeat]')
  assert.match(await page.locator('#heartbeat').innerText(), /Generation/)
  await page.click('#hide')
  assert.match(await page.locator('#balance').innerText(), /•/)
  await page.click('#hide')
  await page.click('[data-tab=history]')
  for (const width of [1440, 1024, 960, 821, 768, 651, 430, 390, 360, 320]) {
    await page.setViewportSize({ width, height: 850 })
    const wallet = page.locator('tr.out .wallet').first()
    assert.ok(await wallet.locator('a').isVisible())
    const address = await wallet.locator('.copy').getAttribute('data-copy')
    assert.equal(await wallet.locator('a').getAttribute('href'), 'https://solscan.io/account/' + address)
    assert.ok(
      await page.evaluate(
        () =>
          document.body.scrollWidth <= innerWidth &&
          document.querySelector('.panel').scrollWidth <= document.querySelector('.panel').clientWidth,
      ),
      'Overflow at ' + width,
    )
  }
  await page.locator('tr.out td:last-child button').first().click()
  assert.equal(await page.locator('dialog').isVisible(), true)
  await page.click('#close')

  // Keep the real server event stream, substituting deterministic wallet observations.
  const snapshot = await page.evaluate(async () => (await fetch('/api/wallet')).json())
  const withdrawal = snapshot.rows.find((row) => row.type === 'withdraw')
  snapshot.rows = [
    {
      ...withdrawal,
      status: 'Unconfirmed',
      txid: undefined,
      checked: undefined,
      block: undefined,
      confirmations: undefined,
    },
  ]
  await page.route('**/api/wallet', (route) => route.fulfill({ json: snapshot }))
  await page.reload()
  const status = page.locator('tbody .status')
  await status.filter({ hasText: 'Unconfirmed' }).waitFor()
  Object.assign(snapshot.rows[0], { txid: 'ab'.repeat(32), status: 'Confirming', confirmations: 0 })
  await status.filter({ hasText: '0 / 10 conf.' }).waitFor({ timeout: 25000 })
  assert.match(await status.getAttribute('title'), /awaiting explorer verification/)
  Object.assign(snapshot.rows[0], { checked: Math.floor(Date.now() / 1000), confirmations: 9 })
  await status.filter({ hasText: '9 / 10 conf.' }).waitFor({ timeout: 25000 })
  snapshot.rows[0].status = 'Confirmed'
  snapshot.rows[0].confirmations = 12
  snapshot.beat.balanceAtomic = '12345000000000000'
  await status.filter({ hasText: '12 conf.' }).waitFor({ timeout: 25000 })
  assert.equal(await page.locator('#balance').innerText(), '12,345.00')
  assert.deepEqual(errors, [])
  console.log('Browser checks passed')
} finally {
  await browser.close()
}
