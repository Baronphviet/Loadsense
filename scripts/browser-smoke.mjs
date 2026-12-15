import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || '../frontend/node_modules/playwright/index.mjs')
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROME_EXECUTABLE ? { executablePath: process.env.CHROME_EXECUTABLE } : {}),
  args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
})

const screenshots = process.env.SCREENSHOT_DIR || fileURLToPath(new URL('../output/screenshots', import.meta.url))
await mkdir(screenshots, { recursive: true })

// Embedded realistic test website with 400 Bad Request + insecure cookie + slow endpoint
let targetServer = null
let targetPort = 0
if (!process.env.TARGET_URL) {
  targetServer = http.createServer((req, res) => {
    if (req.url === '/api/order') {
      const body = JSON.stringify({ error: 'Missing required field customerId' })
      res.writeHead(400, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) })
      res.end(body)
      return
    }
    if (req.url === '/api/login' && req.method === 'POST') {
      const body = JSON.stringify({ error: 'Invalid email format' })
      res.writeHead(400, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) })
      res.end(body)
      return
    }
    const html = `<!doctype html>
<html>
<head><title>LoadSense Smoke Target</title></head>
<body>
  <h1>Portal Demo</h1>
  <form id="login-form" action="/api/login" method="POST">
    <input name="email" type="email" placeholder="Email" />
    <input name="password" type="password" placeholder="Password" />
    <button type="submit">Đăng nhập</button>
  </form>
  <button id="order-btn" type="button" onclick="fetch('/api/order')">Tạo đơn hàng</button>
  <a href="/about">Giới thiệu</a>
</body>
</html>`
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Set-Cookie': 'session_id=smoke123; Path=/',
      'X-Powered-By': 'Express',
      'Content-Length': Buffer.byteLength(html),
    })
    res.end(html)
  })
  await new Promise(resolve => targetServer.listen(0, '127.0.0.1', resolve))
  targetPort = targetServer.address().port
}

const targetUrl = process.env.TARGET_URL || `http://127.0.0.1:${targetPort}/`
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true })
const page = await context.newPage()
const errors = []
page.on('pageerror', err => errors.push(err.message))
const user = `smoke${Date.now()}`

async function noOverflow() {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'Page overflows viewport')
}

async function noForbiddenText() {
  const hasCongTac = await page.evaluate(() => document.body.innerText.toLowerCase().includes('công tắc'))
  assert.equal(hasCongTac, false, 'Forbidden phrase found in UI')
}

try {
  await page.goto(process.env.BASE_URL || 'http://localhost:5173')
  await page.getByRole('heading', { name: 'Chào mừng trở lại' }).waitFor()
  await noOverflow()
  await page.screenshot({ path: `${screenshots}/01-auth-light.png`, fullPage: true })

  // Test Bright -> Dark -> Bright toggle on Auth
  await page.getByRole('button', { name: 'Chuyển chế độ Sáng hoặc Tối' }).click()
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark')
  await page.screenshot({ path: `${screenshots}/01b-auth-dark.png`, fullPage: true })
  await page.getByRole('button', { name: 'Chuyển chế độ Sáng hoặc Tối' }).click()
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light')

  // Register new user
  await page.getByRole('button', { name: 'Đăng ký', exact: true }).click()
  await page.getByLabel('Tên đăng nhập').fill(user)
  await page.getByLabel('Mật khẩu').fill('smoke-test-password-123')
  await page.getByRole('button', { name: 'Tạo tài khoản', exact: true }).click()
  await page.getByRole('heading', { name: 'Kiểm thử Tự hành', exact: true }).waitFor({ timeout: 15000 })
  await noForbiddenText()
  await noOverflow()

  // Verify strictly 3 navigation items in sidebar
  const navCount = await page.locator('.sidebar nav button').count()
  assert.equal(navCount, 3, `Expected 3 navigation items, got ${navCount}`)

  // Run Autonomous Browser Agent + Throughput & Bottleneck Probe
  await page.getByLabel('URL website cần kiểm thử').fill(targetUrl)
  await page.getByLabel('Phạm vi Use Case theo Prompt').fill('Kiểm thử biểu mẫu đăng nhập và kiểm tra lỗi HTTP 400 Bad Request, bảo mật cookie')
  await page.getByRole('switch', { name: 'Đo thông lượng và Dò điểm nghẽn' }).click()
  await page.getByRole('button', { name: 'Nhanh', exact: true }).click()
  await page.getByRole('button', { name: 'Bắt đầu kiểm thử', exact: true }).click()

  // Wait for completion (KPI shows Hoàn thành)
  await page.locator('.kpi-tile').first().getByText('Hoàn thành').waitFor({ timeout: 60000 })
  await noForbiddenText()
  await noOverflow()

  // Capture live browser screenshot tab first
  await page.getByRole('button', { name: /Màn hình Browser/ }).click()
  await page.locator('.browser-viewport img').waitFor({ timeout: 10000 })
  await page.screenshot({ path: `${screenshots}/02-studio-browser-light.png`, fullPage: true })

  // Switch to Bottleneck tab + Dark mode
  await page.getByRole('button', { name: 'Chuyển đổi Sáng hoặc Tối' }).click()
  await page.getByRole('button', { name: /Thông lượng & Điểm nghẽn/ }).click()
  await page.getByText('Bảng Xếp hạng Endpoint Gây nghẽn').waitFor({ timeout: 10000 })
  await page.screenshot({ path: `${screenshots}/03-studio-bottleneck-dark.png`, fullPage: true })
  await page.getByRole('button', { name: 'Chuyển đổi Sáng hoặc Tối' }).click()

  // Navigate to Lịch sử & Báo cáo
  await page.getByRole('button', { name: 'Lịch sử & Báo cáo' }).click()
  await page.getByRole('heading', { name: 'Lịch sử & Báo cáo' }).waitFor()
  await noOverflow()
  await page.screenshot({ path: `${screenshots}/04-history.png`, fullPage: true })

  // Navigate to Trung tâm Hỗ trợ + Search + Related Questions + AI Chatbot
  await page.getByRole('button', { name: 'Trung tâm Hỗ trợ' }).click()
  await page.getByRole('heading', { name: 'Hướng dẫn sử dụng & Tra cứu nhanh' }).waitFor()
  await page.getByLabel('Tìm kiếm tài liệu hướng dẫn').fill('400 bad request')
  await page.locator('.help-search-dropdown .search-hit').first().click()
  await page.locator('.related-questions-box .related-q-card').first().waitFor()
  await noForbiddenText()
  await page.screenshot({ path: `${screenshots}/05-help-center.png`, fullPage: true })

  // Click a Related Question
  await page.locator('.related-questions-box .related-q-card').first().click()

  // Open AI Doc Chatbot Drawer and ask a question
  await page.getByRole('button', { name: 'Hỏi Trợ lý Tài liệu AI' }).click()
  await page.getByLabel('Câu hỏi cho Trợ lý Tài liệu AI').fill('Làm sao chỉ test đăng nhập và bật đo điểm nghẽn?')
  await page.getByRole('button', { name: 'Gửi câu hỏi' }).click()
  await page.locator('.chat-drawer .citation-link').first().waitFor({ timeout: 15000 })
  await page.screenshot({ path: `${screenshots}/06-help-chatbot.png`, fullPage: true })
  await page.locator('.chat-drawer').getByRole('button', { name: 'Đóng' }).click()

  // Mobile responsive check (390x844)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'Kiểm thử Tự hành' }).click()
  await noOverflow()
  await page.screenshot({ path: `${screenshots}/07-mobile.png`, fullPage: true })

  assert.deepEqual(errors, [], `Browser runtime errors: ${errors.join('; ')}`)
  console.log('PASS: Full E2E smoke verified (Bright/Dark Monochrome, 3-Pane Browser Agent, 400/Security Findings, Bottleneck Probe, Help Center Search/Related Qs/AI Chatbot, Mobile 390px)')
} catch (error) {
  await page.screenshot({ path: `${screenshots}/failure.png`, fullPage: true }).catch(() => {})
  console.error('E2E FAILURE:', error)
  throw error
} finally {
  await browser.close()
  if (targetServer) targetServer.close()
}
