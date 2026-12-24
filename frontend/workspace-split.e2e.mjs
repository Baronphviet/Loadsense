// Run against Vite: BASE_URL=http://127.0.0.1:5175 node workspace-split.e2e.mjs
// All API requests are fulfilled locally; no backend or account is needed.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { setTimeout } from 'node:timers/promises'
import { chromium } from 'playwright'

const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROME_EXECUTABLE ? { executablePath: process.env.CHROME_EXECUTABLE } : {}),
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
page.setDefaultTimeout(10000)
const errors = []
page.on('pageerror', error => errors.push(error.message))
const project = {
  id: 1, name: 'Workspace split fixture', baseUrl: 'https://fixture.example',
  onboardingStatus: 'READY', projectType: 'UI', environmentType: 'STAGING',
  runs: [], committedCases: [], proposedPlan: [], sessions: [],
  messages: Array.from({ length: 30 }, (_, i) => ({
    id: i + 1, role: i % 2 ? 'USER' : 'ASSISTANT',
    content: `Fixture message ${i + 1}: Nội dung kiểm tra cuộn độc lập và giữ bản nháp chat.`,
  })),
}
await page.route('**/api/**', route => {
  const path = new URL(route.request().url()).pathname.replace('/api', '')
  let data = []
  if (path === '/projects') data = [project]
  else if (path === '/projects/1') data = project
  else if (path === '/projects/1/state-graph') data = { nodes: [], edges: [] }
  else if (path.endsWith('/browser-checks')) data = { contexts: [], revisions: [] }
  else if (path.endsWith('/browser-checks/runs')) data = { items: [], hasMore: false }
  else if (path === '/capabilities' || path === '/settings' || path.endsWith('/config')) data = {}
  return route.fulfill({ json: data })
})
await page.addInitScript(() => sessionStorage.setItem('loadsense-session', JSON.stringify({
  token: 'local-fixture', username: 'fixture', expiresAt: '2099-01-01T00:00:00Z',
})))

const separator = page.getByRole('separator', { name: 'Độ rộng khung Agent Chat' })
const chat = page.locator('.agent-chat-rail')
const panel = page.locator('.right-fixed-panel')
const input = page.getByRole('textbox', { name: 'Tin nhắn cho Project Testing Agent' })
const width = async () => Math.round((await chat.boundingBox()).width)
async function check(condition, message) {
  const deadline = Date.now() + 2000
  while (Date.now() < deadline) {
    if (await condition()) return
    await setTimeout(20)
  }
  assert.ok(await condition(), message)
}
const noOverflow = () => check(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Page must not scroll horizontally')
const selectedTab = async name => assert.equal(await panel.getByRole('tab', { name, exact: true }).getAttribute('aria-selected'), 'true')
async function openWorkspace() {
  await page.getByRole('button', { name: 'Mở Workspace', exact: true }).first().click()
  await separator.waitFor()
}
async function drag(delta) {
  const rect = await separator.boundingBox()
  const x = rect.x + rect.width / 2
  await page.mouse.move(x, rect.y + 60)
  await page.mouse.down()
  await page.mouse.move(x + delta, rect.y + 250, { steps: 8 })
  const during = await width()
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).userSelect), 'none')
  await page.mouse.up()
  assert.equal(await page.evaluate(() => document.body.classList.contains('workspace-resizing')), false)
  return during
}

try {
  await page.goto(process.env.BASE_URL || 'http://127.0.0.1:5175')
  await openWorkspace()
  const initial = await width()
  assert.equal(await separator.evaluate(el => getComputedStyle(el).cursor), 'col-resize')
  await input.fill('Bản nháp phải còn nguyên')
  await selectedTab('Tài liệu')
  assert.equal(await drag(180), initial + 180, 'Dragging right expands chat immediately outside handle')
  assert.equal(await drag(-100), initial + 80, 'Dragging left expands panel immediately outside handle')
  assert.equal(await input.inputValue(), 'Bản nháp phải còn nguyên')
  await selectedTab('Tài liệu')

  for (const name of ['Thiết lập', 'Khám phá', 'Kế hoạch', 'Tài liệu']) {
    await panel.getByRole('tab', { name, exact: true }).click()
    await selectedTab(name)
    assert.equal(await width(), initial + 80)
    assert.equal(await input.inputValue(), 'Bản nháp phải còn nguyên')
  }
  const resourceNav = page.getByRole('navigation', { name: 'Tài nguyên Dự án' })
  for (const name of ['Test Runs', 'Insights', 'Test Cases', 'Kiểm thử trình duyệt', 'Bộ nhớ AI', 'Yêu cầu (PRD)', 'Nguồn ngữ cảnh', 'Bug Tickets']) {
    await resourceNav.getByTitle(name, { exact: true }).click()
    assert.equal(await width(), initial + 80)
    assert.equal(await input.inputValue(), 'Bản nháp phải còn nguyên')
    await noOverflow()
  }
  // Native Tab navigation reaches the separator and shows a focus ring.
  await separator.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  assert.equal(await separator.evaluate(el => el === document.activeElement), true)
  assert.equal(await separator.evaluate(el => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none'), true)
  await page.keyboard.press('ArrowRight')
  assert.equal(await width(), initial + 100)
  await page.keyboard.press('ArrowLeft')
  assert.equal(await width(), initial + 80)
  await page.keyboard.press('End')
  assert.ok((await panel.boundingBox()).width >= 360)
  await page.keyboard.press('Home')
  assert.equal(await width(), 350)
  await drag(230)
  const stored = await width()
  await page.reload()
  await openWorkspace()
  assert.equal(await width(), stored, 'Width survives reload and workspace remount')
  await page.setViewportSize({ width: 1100, height: 900 })
  await check(async () => (await width()) < stored, 'Saved width clamps to smaller viewport')
  assert.ok((await panel.boundingBox()).width >= 360)
  await noOverflow()
  await page.reload()
  await openWorkspace()
  assert.ok((await panel.boundingBox()).width >= 360)
  await noOverflow()
  await page.setViewportSize({ width: 1440, height: 900 })
  await check(async () => (await width()) === stored, 'Original preference restores when space returns')
  await separator.dblclick()
  assert.equal(await width(), initial, 'Double click restores current default')
  assert.equal(await page.evaluate(() => localStorage.getItem('loadsense-workspace-chat-width')), null)

  // Panel visibility controls retain their existing behavior and chosen width.
  await drag(60)
  const chosen = await width()
  await input.fill('Bản nháp khi mở rộng')
  await page.getByRole('button', { name: 'Mở rộng khung phải', exact: true }).click()
  assert.equal(await separator.count(), 0)
  assert.equal(await chat.isVisible(), false)
  await page.getByRole('button', { name: 'Thu nhỏ khung phải', exact: true }).click()
  assert.equal(await width(), chosen)
  assert.equal(await input.inputValue(), 'Bản nháp khi mở rộng')
  await input.fill('Bản nháp khi đóng khung phải')
  await page.getByRole('button', { name: 'Ẩn khung bên phải', exact: true }).click()
  assert.equal(await separator.count(), 0)
  assert.equal(await input.inputValue(), 'Bản nháp khi đóng khung phải')
  await page.getByRole('button', { name: 'Mở khung phải', exact: true }).click()
  assert.equal(await width(), chosen)

  await panel.getByRole('tab', { name: 'Thiết lập', exact: true }).click()
  await page.setViewportSize({ width: 1440, height: 600 })
  const scrollState = await page.evaluate(() => {
    const chatBody = document.querySelector('.agent-chat-body')
    const panelBody = document.querySelector('.right-panel-body')
    chatBody.scrollTop = 0
    panelBody.scrollTop = 80
    const panelScrolled = panelBody.scrollTop
    const chatBefore = chatBody.scrollTop
    chatBody.scrollTop = 80
    return { panelScrolled, chatBefore, chatAfter: chatBody.scrollTop, panelAfter: panelBody.scrollTop }
  })
  assert.ok(scrollState.panelScrolled > 0 && scrollState.chatAfter > 0)
  assert.equal(scrollState.chatBefore, 0)
  assert.equal(scrollState.panelAfter, scrollState.panelScrolled)
  await page.setViewportSize({ width: 1440, height: 900 })
  await mkdir('../output/screenshots', { recursive: true })
  await page.screenshot({ path: '../output/screenshots/workspace-split-desktop.png', fullPage: true })

  for (const viewportWidth of [1280, 1024, 1023, 900, 768, 390]) {
    await page.setViewportSize({ width: viewportWidth, height: 900 })
    await noOverflow()
    if (viewportWidth <= 1023) {
      assert.equal(await separator.isVisible(), false)
      await page.locator('.mobile-pane-switch').getByRole('button', { name: 'Agent Chat' }).click()
      assert.equal(await input.isVisible(), true)
      assert.equal(await input.inputValue(), 'Bản nháp khi đóng khung phải')
      await input.fill('Bản nháp khi đóng khung phải')
      await page.locator('.mobile-pane-switch').getByRole('button', { name: 'Thiết lập' }).click()
      assert.equal(await panel.isVisible(), true)
      await noOverflow()
    } else {
      assert.ok((await panel.boundingBox()).width >= 360)
    }
  }
  await page.screenshot({ path: '../output/screenshots/workspace-split-mobile.png', fullPage: true })
  assert.deepEqual(errors, [])
  console.log('PASS: drag both ways outside handle, release, minima, draft/tab retention, all shared tabs, reload, smaller-window clamp, reset, keyboard/focus, expand/hide, independent scrolling, responsive 1024–390px; no runtime errors.')
} catch (error) {
  console.error('Browser runtime errors:', errors)
  await mkdir('../output/screenshots', { recursive: true })
  await page.screenshot({ path: '../output/screenshots/workspace-split-failure.png', fullPage: true })
  throw error
} finally {
  await browser.close()
}
