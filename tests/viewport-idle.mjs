// Run with Playwright installed against a built preview with at least one rendered model:
// node tests/viewport-idle.mjs <preview-url>
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.addInitScript(() => {
    window.viewportFrames = 0
    const proto = WebGL2RenderingContext.prototype
    const clear = proto.clear
    proto.clear = function (mask) {
      if (this.canvas.parentElement?.classList.contains('viewport-canvas')) window.viewportFrames++
      return clear.call(this, mask)
    }
  })
  // Keep the fixture independent of the user's account and background edits.
  await page.route('**/api/codex', route => route.fulfill({
    json: { model: route.request().postDataJSON().model, account: null, messages: [], codexModels: [] },
  }))
  await page.goto(process.argv[2])
  const frames = () => page.evaluate(() => window.viewportFrames)
  const expectRedraw = async action => {
    const before = await frames()
    await action()
    await page.waitForFunction(count => window.viewportFrames > count, before, { timeout: 5000 })
  }
  const expectIdle = async () => {
    // Allow OrbitControls to settle, then watch across a catalog poll.
    await page.waitForFunction(() => {
      if (window.lastFrame !== window.viewportFrames) {
        window.lastFrame = window.viewportFrames
        window.lastChange = performance.now()
      }
      return performance.now() - window.lastChange > 250
    }, undefined, { timeout: 10000 })
    const before = await frames()
    await page.waitForTimeout(2000)
    assert.equal(await frames(), before, 'The static viewport must issue zero WebGL frames')
  }
  await page.waitForFunction(() => window.viewportFrames > 0)
  await page.waitForLoadState('networkidle')
  await expectIdle()
  await expectRedraw(() => page.getByRole('button', { name: 'Toggle grid' }).click())
  await expectIdle()
  await expectRedraw(async () => {
    await page.mouse.move(380, 470)
    await page.mouse.down()
    await page.mouse.move(530, 375, { steps: 10 })
    await page.mouse.up()
  })
  await expectIdle()
  console.log('Viewport redraws on demand and stops when idle.')
} finally {
  await browser.close()
}
