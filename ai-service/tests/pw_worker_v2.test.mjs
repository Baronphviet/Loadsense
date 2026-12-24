import test from 'node:test'
import assert from 'node:assert/strict'
import readline from 'node:readline'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, statSync, rmSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '../..')
const SERVER_PATH = resolve(ROOT, 'benchmark/target-app/server.mjs')
const WORKER_PATH = resolve(ROOT, 'ai-service/app/pw_worker.mjs')
const PORT = 4231
const BASE = `http://127.0.0.1:${PORT}`
const FIXTURE_PORT = 4232
const FIXTURE_BASE = `http://127.0.0.1:${FIXTURE_PORT}`

async function waitForServer(url, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${url}/__bench/state`)
      if (r.ok) return
    } catch {
      // retry
    }
    await new Promise(r => setTimeout(r, 80))
  }
  throw new Error('ShopBench did not start')
}

function createWorkerClient() {
  const proc = spawn(process.execPath, [WORKER_PATH], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      ...(existsSync('/usr/bin/google-chrome') ? { CHROME_EXECUTABLE: '/usr/bin/google-chrome' } : {}),
    },
  })
  const pending = new Map()
  let seq = 0
  const rl = readline.createInterface({ input: proc.stdout })
  rl.on('line', line => {
    if (!line.trim()) return
    try {
      const msg = JSON.parse(line)
      if (msg.reqId && pending.has(msg.reqId)) {
        const fn = pending.get(msg.reqId)
        pending.delete(msg.reqId)
        fn(msg)
      }
    } catch {
      // ignore non-json
    }
  })
  const call = (action, params = {}) => new Promise((resolveFn, rejectFn) => {
    const reqId = `r${++seq}`
    const timer = setTimeout(() => {
      pending.delete(reqId)
      rejectFn(new Error(`Timeout waiting for ${action}`))
    }, 120000)
    pending.set(reqId, msg => {
      clearTimeout(timer)
      resolveFn(msg)
    })
    proc.stdin.write(`${JSON.stringify({ reqId, action, ...params })}\n`)
  })
  const close = async () => {
    await call('shutdown').catch(() => {})
    proc.kill('SIGTERM')
  }
  return { call, close }
}

test('pw_worker V2 interactive engine: DSL v2, strict fail-fast, login verify, no broken selectors, traces', async t => {
  const server = spawn(process.execPath, [SERVER_PATH], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const tmpTraceDir = mkdtempSync(join(tmpdir(), 'ls-trace-'))
  t.after(() => {
    server.kill('SIGTERM')
    rmSync(tmpTraceDir, { recursive: true, force: true })
  })
  await waitForServer(BASE)

  const worker = createWorkerClient()
  t.after(() => worker.close())

  const fixtureHtml = readFileSync(resolve(__dirname, 'fixtures/login-spa.html'))
  const fixtureServer = createServer((req, res) => {
    if (req.url === '/fixture-auth' && req.method === 'POST') {
      let body = ''
      req.on('data', chunk => { body += chunk })
      req.on('end', () => {
        const ok = JSON.parse(body || '{}').account === 'fixture@example.test' && JSON.parse(body || '{}').password === 'fixture-pass'
        res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' }); res.end(ok ? '{"ok":true}' : '{"ok":false}')
      })
      return
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(fixtureHtml)
  })
  await new Promise(resolveFn => fixtureServer.listen(FIXTURE_PORT, '127.0.0.1', resolveFn))
  t.after(() => fixtureServer.close())

  const ack = await worker.call('interactive_session')
  assert.equal(ack.ok, true)

  // 1. bootstrap_roles verifies real login and rejects bad password
  const boot = await worker.call('bootstrap_roles', {
    baseUrl: BASE,
    allowedHosts: ['127.0.0.1'],
    authProfiles: [
      { roleName: 'user', username: 'buyer@demo.local', password: 'BuyerPass!123', verifyApiPath: '/api/auth/me' },
      { roleName: 'badrole', username: 'buyer@demo.local', password: 'WrongPassword!' },
    ],
  })
  assert.equal(boot.ok, true)
  assert.ok(boot.roles.includes('user'))
  assert.ok(boot.failedRoles.includes('badrole'))
  assert.ok(boot.failedRoleReasons.badrole)

  // 2. Execute DSL v2 steps + trace recording
  const tracePath = join(tmpTraceDir, 'case1.zip')
  await worker.call('open_context', { contextId: 'ctx-1', role: 'user', allowedHosts: ['127.0.0.1'], recordTrace: true })

  const sGoto = await worker.call('execute_step', { contextId: 'ctx-1', stepNumber: 1, step: { kind: 'goto', url: `${BASE}/` } })
  assert.equal(sGoto.stepLog.status, 'PASSED')

  const sAuthenticated = await worker.call('execute_step', {
    contextId: 'ctx-1', stepNumber: 2,
    step: { kind: 'api_request', method: 'GET', url: `${BASE}/api/auth/me`, expectedStatus: 200 },
  })
  assert.equal(sAuthenticated.stepLog.status, 'PASSED')

  const sNotText = await worker.call('execute_step', { contextId: 'ctx-1', stepNumber: 2, step: { kind: 'assert_not_text', value: 'FATAL_CRASH_XYZ' } })
  assert.equal(sNotText.stepLog.status, 'PASSED')

  const sApi = await worker.call('execute_step', {
    contextId: 'ctx-1',
    stepNumber: 3,
    step: { kind: 'api_request', method: 'GET', url: `${BASE}/api/products`, expectedStatus: 200 },
  })
  assert.equal(sApi.stepLog.status, 'PASSED')

  const sAssertApi = await worker.call('execute_step', {
    contextId: 'ctx-1',
    stepNumber: 4,
    step: { kind: 'assert_api_response', method: 'GET', urlPattern: '/api/products', expectedStatus: 200, jsonPath: 'total', expectedValue: 4 },
  })
  assert.equal(sAssertApi.stepLog.status, 'PASSED')

  const sCount = await worker.call('execute_step', {
    contextId: 'ctx-1',
    stepNumber: 5,
    step: { kind: 'assert_count', selector: 'article.card', expectedCount: '>=4' },
  })
  assert.equal(sCount.stepLog.status, 'PASSED')

  const sValFill = await worker.call('execute_step', {
    contextId: 'ctx-1',
    stepNumber: 6,
    step: { kind: 'fill', selector: '#search-input', value: 'Chuột' },
  })
  assert.equal(sValFill.stepLog.status, 'PASSED')

  const sAssertVal = await worker.call('execute_step', {
    contextId: 'ctx-1',
    stepNumber: 7,
    step: { kind: 'assert_value', selector: '#search-input', value: 'Chuột' },
  })
  assert.equal(sAssertVal.stepLog.status, 'PASSED')

  // 3. Unknown step kind MUST fail fast with UNSUPPORTED_STEP_KIND (never PASSED!)
  const sUnknown = await worker.call('execute_step', {
    contextId: 'ctx-1',
    stepNumber: 8,
    step: { kind: 'teleport_to_moon', label: 'Unknown step' },
  })
  assert.equal(sUnknown.stepLog.status, 'FAILED')
  assert.equal(sUnknown.stepLog.errorCode, 'UNSUPPORTED_STEP_KIND')

  const flushed = await worker.call('flush_and_close_context', { contextId: 'ctx-1', saveTracePath: tracePath })
  assert.equal(flushed.ok, true)
  assert.equal(flushed.tracePath, tracePath)
  assert.ok(existsSync(tracePath) && statSync(tracePath).size > 100)

  // 4. inspectDom must NOT emit broken global button:nth-of-type(...)
  const buttons = flushed.dom?.buttons || []
  for (const b of buttons) {
    assert.ok(!String(b.selector || '').includes('button:nth-of-type('), `Found broken selector: ${b.selector}`)
  }

  // Fixture coverage: delayed SPA, email type, label/placeholder hints, no form, ambiguity, and bad credentials.
  const fixtureBoot = await worker.call('bootstrap_roles', {
    baseUrl: FIXTURE_BASE,
    allowedHosts: ['127.0.0.1'],
    authProfiles: [
      ...['slow', 'email', 'labels', 'actual'].map(mode => ({ roleName: `fixture-${mode}`, loginUrl: `${FIXTURE_BASE}/${mode}`, username: 'fixture@example.test', password: 'fixture-pass', formTimeoutMs: 1800 })),
      { roleName: 'fixture-absent', loginUrl: `${FIXTURE_BASE}/absent`, username: 'fixture@example.test', password: 'fixture-pass', formTimeoutMs: 1200 },
      { roleName: 'fixture-many', loginUrl: `${FIXTURE_BASE}/many`, username: 'fixture@example.test', password: 'fixture-pass', formTimeoutMs: 1800 },
      { roleName: 'fixture-bad', loginUrl: `${FIXTURE_BASE}/labels`, username: 'fixture@example.test', password: 'wrong-fixture-pass', formTimeoutMs: 1800 },
      { roleName: 'fixture-mfa', loginUrl: `${FIXTURE_BASE}/mfa`, username: 'fixture@example.test', password: 'fixture-pass', formTimeoutMs: 1800 },
    ],
  })
  assert.deepEqual(fixtureBoot.roles.sort(), ['fixture-actual', 'fixture-email', 'fixture-labels', 'fixture-slow'], JSON.stringify(fixtureBoot.failedRoleReasons))
  assert.equal(fixtureBoot.failedRoleReasons['fixture-absent'], 'Không tìm thấy form đăng nhập có trường tài khoản và mật khẩu đang hiển thị, khả dụng.')
  assert.equal(fixtureBoot.failedRoleReasons['fixture-many'], 'Có nhiều form đăng nhập phù hợp; đã dừng để tránh điền nhầm form.')
  assert.match(fixtureBoot.failedRoleReasons['fixture-bad'], /từ chối credential/)
  assert.match(fixtureBoot.failedRoleReasons['fixture-mfa'], /CAPTCHA hoặc MFA/)
  assert.ok(!JSON.stringify(boot).includes('BuyerPass!123'))
  assert.ok(!JSON.stringify(boot).includes('WrongPassword!'))
})
