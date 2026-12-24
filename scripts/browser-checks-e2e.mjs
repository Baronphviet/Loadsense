import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { chromium } from '../frontend/node_modules/playwright/index.mjs'

const workspaceUrl = process.env.BASE_URL || 'http://localhost:5173'
const apiUrl = process.env.CORE_URL || 'http://localhost:8080'
const projectName = 'Browser checkout E2E'
const caseName = 'Danh mục chứa sản phẩm mẫu'
const expectedText = 'Sản phẩm đang có hàng'
const unexpectedText = 'Sản phẩm đã hết hàng'
let inStock = true
const targetRequests = []
const target = createServer((req, res) => {
  targetRequests.push({ method: req.method, authorization: req.headers.authorization, cookie: req.headers.cookie })
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(`<!doctype html><meta charset="utf-8"><title>Danh mục thử nghiệm</title>
    <h1>Danh mục thử nghiệm</h1><p>${inStock ? expectedText : unexpectedText}</p>`)
})

await new Promise(resolve => target.listen(0, '127.0.0.1', resolve))
let browser

try {
  browser = await chromium.launch({
    ...(process.env.CHROME_EXECUTABLE ? { executablePath: process.env.CHROME_EXECUTABLE } : {}),
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  page.setDefaultTimeout(12000)
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))

  await page.goto(workspaceUrl)
  await page.getByRole('tab', { name: 'Đăng ký', exact: true }).click()
  await page.getByLabel('Tên đăng nhập').fill(`browser_${randomUUID().slice(0, 8)}`)
  await page.getByLabel('Mật khẩu').fill('Browser-smoke-password-123')
  const [registered] = await Promise.all([
    page.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/auth/register'),
    page.getByRole('button', { name: 'Tạo tài khoản', exact: true }).click(),
  ])
  assert.equal(registered.status(), 201, await registered.text())
  const projectsLink = page.getByRole('navigation', { name: 'Điều hướng chính' })
    .getByRole('button', { name: 'Tất cả Dự án', exact: true })
  await projectsLink.waitFor()

  const session = await page.evaluate(() => JSON.parse(sessionStorage.getItem('loadsense-session')))
  const headers = { Authorization: `Bearer ${session.token}` }
  const created = await page.request.post(`${apiUrl}/api/projects`, {
    headers,
    data: { name: projectName, baseUrl: `http://127.0.0.1:${target.address().port}/catalog`, authorizedTarget: true },
  })
  assert.equal(created.status(), 201, await created.text())
  const project = await created.json()
  const endpoint = `${apiUrl}/api/projects/${project.id}/browser-checks`
  await page.reload()

  async function openWorkspace() {
    await projectsLink.click()
    await page.getByRole('button', { name: 'Mở Workspace' }).click()
    await page.getByRole('navigation', { name: 'Tài nguyên Dự án' })
      .getByRole('button', { name: 'Kiểm thử trình duyệt', exact: true }).click()
    await page.getByRole('heading', { name: 'Kiểm thử trình duyệt', exact: true }).waitFor()
  }

  async function submitAndRead(button, path, status) {
    const [response] = await Promise.all([
      page.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname.endsWith(path)),
      button.click(),
    ])
    assert.equal(response.status(), status, await response.text())
    return response.json()
  }

  async function waitForImage(alt) {
    const image = page.getByRole('img', { name: alt, exact: true })
    await image.waitFor()
    await page.waitForFunction(element => element.complete && element.naturalWidth > 0, await image.elementHandle())
  }

  await openWorkspace()
  const context = await submitAndRead(page.getByRole('button', { name: 'Ghi nhận trang' }), '/browser-checks/contexts', 201)
  assert.equal(context.httpStatus, 200)
  assert.match(context.observedText, new RegExp(expectedText))
  await waitForImage('Ảnh chụp bằng chứng Context')

  await page.getByLabel('Tên testcase').fill(caseName)
  await page.getByLabel('Nội dung cần hiển thị trên trang').fill(expectedText)
  const revision = await submitAndRead(page.getByRole('button', { name: 'Lưu bản nháp testcase' }), '/browser-checks/revisions', 201)
  assert.equal(revision.contextId, context.id)
  assert.equal(revision.approvedAt, null)
  const rejected = await page.request.post(`${endpoint}/runs`, {
    headers, data: { revisionId: revision.id, requestId: randomUUID() },
  })
  assert.equal(rejected.status(), 409, await rejected.text())

  const approved = await submitAndRead(page.getByRole('button', { name: 'Duyệt revision' }), '/approve', 200)
  assert.equal(approved.id, revision.id)
  assert.ok(approved.approvedAt)
  const runButton = page.getByRole('button', { name: 'Chạy Playwright', exact: true })
  const passed = await submitAndRead(runButton, '/browser-checks/runs', 201)
  assert.equal(passed.status, 'PASS', JSON.stringify(passed))
  assert.equal(passed.revision.id, revision.id)
  await waitForImage('Ảnh chụp khi chạy testcase')

  inStock = false
  const failed = await submitAndRead(runButton, '/browser-checks/runs', 201)
  assert.equal(failed.status, 'FAIL', JSON.stringify(failed))
  assert.equal(failed.revision.id, revision.id)
  assert.equal(failed.revision.contextId, context.id)
  assert.notEqual(failed.id, passed.id)
  assert.match(failed.observedText, new RegExp(unexpectedText))
  await waitForImage('Ảnh chụp khi chạy testcase')

  await page.reload()
  await openWorkspace()
  const passRow = page.getByRole('button', { name: new RegExp(`^PASS · ${caseName}`) })
  const failRow = page.getByRole('button', { name: new RegExp(`^FAIL · ${caseName}`) })
  await passRow.waitFor()
  await failRow.waitFor()
  await passRow.click()
  await waitForImage('Ảnh chụp khi chạy testcase')
  await failRow.click()
  await waitForImage('Ảnh chụp khi chạy testcase')
  const response = await page.request.get(`${endpoint}/runs`, { headers })
  assert.equal(response.status(), 200)
  const history = await response.json()
  assert.deepEqual(history.items.map(item => [item.id, item.status, item.revision.id]), [
    [failed.id, 'FAIL', revision.id],
    [passed.id, 'PASS', revision.id],
  ])
  assert.ok(targetRequests.length >= 3)
  assert.ok(targetRequests.every(req => req.method === 'GET' && !req.authorization && !req.cookie))
  assert.deepEqual(pageErrors, [])

  if (process.env.SCREENSHOT_PATH) {
    await page.screenshot({ path: process.env.SCREENSHOT_PATH })
  }
  console.log(JSON.stringify({ contextId: context.id, revisionId: revision.id, passed: passed.id, failed: failed.id }))
  console.log('Context evidence, approval, guest runs, and reloaded Workspace history verified.')
} finally {
  await browser?.close()
  await new Promise(resolve => target.close(resolve))
}
