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
  assert.deepEqual(errors, [])
  console.log('Browser checks passed')
} finally {
  await browser.close()
}
