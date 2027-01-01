import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import fixture from '../test/fixtures/xmr-transaction.json' with { type: 'json' }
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
      skipProof: true,
      outcome: undefined,
      status: 'Pending',
      txid: undefined,
      checked: undefined,
      block: undefined,
      confirmations: undefined,
    },
  ]
  await page.route('**/api/wallet', (route) => route.fulfill({ json: snapshot }))
  await page.reload()
  const status = page.locator('tbody .status')
  await page.click('[data-tab=pending]')
  await status.filter({ hasText: 'Private · Pending' }).waitFor()
  await page.locator('tr.out td:last-child button').click()
  assert.match(await page.locator('dialog').innerText(), /opted out of publishing/)
  Object.assign(snapshot.rows[0], { status: 'Completed', outcome: '2'.repeat(88) })
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await page.getByText('No pending transfers').waitFor({ state: 'attached' })
  assert.equal(await page.locator('#count').innerText(), '0')
  assert.match(await page.locator('dialog').innerText(), /cannot verify Monero confirmations/)
  assert.equal(await page.locator('dialog a[href*="moneroexplorer"], #view-signed').count(), 0)
  assert.equal(await page.locator('dialog a[href$="' + snapshot.rows[0].outcome + '"]').count(), 1)
  await page.click('#close')
  await page.click('[data-tab=history]')
  await page.fill('#search', 'private')
  await status.filter({ hasText: 'Private · Completed' }).waitFor()
  for (const width of [651, 320]) {
    await page.setViewportSize({ width, height: 850 })
    assert.ok(await page.locator('.panel').evaluate((el) => el.scrollWidth <= el.clientWidth))
  }
  const csvDownload = page.waitForEvent('download')
  await page.click('#export')
  const csv = await readFile(await (await csvDownload).path(), 'utf8')
  const [, privateRow] = csv.split('\r\n')
  const columns = privateRow.split(',')
  assert.equal(columns[3], 'Completed')
  assert.equal(columns[4], '')
  assert.equal(columns[6], '')
  assert.equal(columns.at(-1), 'Private')
  Object.assign(snapshot.rows[0], { skipProof: false, status: 'Unconfirmed', outcome: undefined })
  await page.reload()
  await status.filter({ hasText: 'Unconfirmed' }).waitFor()
  await page.locator('tr.out td:last-child button').first().click()
  assert.equal(await page.locator('#view-signed').count(), 0)
  Object.assign(snapshot.rows[0], { txid: fixture.txid, status: 'Verifying' })
  await status.filter({ hasText: 'Verifying' }).waitFor({ timeout: 25000 })
  assert.match(await status.getAttribute('title'), /awaiting Monero verification/)
  let response = { status: 502, json: {} }
  await page.route('**/api/signed-xmr/**', (route) => route.fulfill(response))
  await page.click('#view-signed')
  await page.getByText('Could not load or verify', { exact: false }).waitFor()
  response = { json: { hex: fixture.hex } }
  await page.getByRole('button', { name: 'Retry' }).click()
  const hex = page.locator('#signed textarea')
  assert.equal(await hex.inputValue(), fixture.hex)
  assert.ok(await page.locator('dialog').evaluate((d) => d.scrollWidth <= d.clientWidth))
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.click('#copy-hex')
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), fixture.hex)
  Object.assign(snapshot.rows[0], {
    status: 'Confirming',
    checked: Math.floor(Date.now() / 1000),
    confirmations: 0,
  })
  await status.filter({ hasText: '0 / 10 conf.' }).waitFor({ timeout: 25000 })
  assert.equal(await status.getAttribute('title'), '0 Monero confirmations')
  assert.equal(await hex.inputValue(), fixture.hex)
  await page.click('#back')
  assert.match(await page.locator('dialog').innerText(), /0 \/ 10 conf/)
  response = { json: { hex: null } }
  await page.click('#view-signed')
  await page.getByText('No signed transaction', { exact: false }).waitFor()
  await page.click('#close')
  snapshot.rows[0].confirmations = 9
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
