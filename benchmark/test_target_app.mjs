import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SERVER_PATH = resolve(__dirname, 'target-app/server.mjs')
const PORT = 4217
const BASE = `http://127.0.0.1:${PORT}`

async function waitForServer(url, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/__bench/state`)
      if (res.ok) return
    } catch {
      // retry
    }
    await new Promise(r => setTimeout(r, 80))
  }
  throw new Error('ShopBench server did not start in time')
}

async function login(email, password) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  })
  assert.equal(res.status, 200)
  return res.headers.get('set-cookie').split(';')[0]
}

test('ShopBench reproduces all 12 planted bugs deterministically', async t => {
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  t.after(() => child.kill('SIGTERM'))
  await waitForServer(BASE)

  const reset = async () => {
    const r = await fetch(`${BASE}/__bench/reset`, { method: 'POST' })
    assert.equal(r.status, 200)
  }

  await t.test('BUG-01 (REQ-001): user can PATCH admin product price', async () => {
    await reset()
    const cookie = await login('buyer@demo.local', 'BuyerPass!123')
    const r = await fetch(`${BASE}/api/admin/products/P-101`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ price: 1000 }),
    })
    assert.equal(r.status, 200)
    const data = await r.json()
    assert.equal(data.product.price, 1000)
  })

  await t.test('BUG-02 & BUG-03 (REQ-002, REQ-003): cart accepts qty 11 (> stock 10) and qty -1', async () => {
    await reset()
    const cookie = await login('buyer@demo.local', 'BuyerPass!123')
    const over = await fetch(`${BASE}/api/cart/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ productId: 'P-101', quantity: 11 }),
    })
    assert.equal(over.status, 200)
    const neg = await fetch(`${BASE}/api/cart/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ productId: 'P-102', quantity: -1 }),
    })
    assert.equal(neg.status, 200)
  })

  await t.test('BUG-04 (REQ-004): submitting order twice creates duplicate orders', async () => {
    await reset()
    const cookie = await login('buyer@demo.local', 'BuyerPass!123')
    await fetch(`${BASE}/api/cart/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ productId: 'P-101', quantity: 1 }),
    })
    const o1 = await fetch(`${BASE}/api/orders`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: '{}' })
    const o2 = await fetch(`${BASE}/api/orders`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: '{}' })
    assert.equal(o1.status, 201)
    assert.equal(o2.status, 201)
    const state = await (await fetch(`${BASE}/__bench/state`)).json()
    assert.equal(state.orders.length, 3) // 1 seeded + 2 duplicates
    assert.equal(state.products.find(p => p.id === 'P-101').stock, 8)
  })

  await t.test('BUG-05 (REQ-005): coupon SAVE20 stacks infinitely and allows negative total', async () => {
    await reset()
    const cookie = await login('buyer@demo.local', 'BuyerPass!123')
    await fetch(`${BASE}/api/cart/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ productId: 'P-101', quantity: 1 }),
    })
    for (let i = 0; i < 4; i++) {
      const c = await fetch(`${BASE}/api/cart/coupon`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ code: 'SAVE20' }),
      })
      assert.equal(c.status, 200)
    }
    const cart = await (await fetch(`${BASE}/api/cart`, { headers: { Cookie: cookie } })).json()
    assert.ok(cart.total < 0)
  })

  await t.test('BUG-06 (REQ-006): guest accesses /checkout and /orders with HTTP 200', async () => {
    await reset()
    const rCheckout = await fetch(`${BASE}/checkout`, { redirect: 'manual' })
    const rOrders = await fetch(`${BASE}/orders`, { redirect: 'manual' })
    assert.equal(rCheckout.status, 200)
    assert.equal(rOrders.status, 200)
  })

  await t.test('BUG-07 (REQ-007): DELIVERED order can be cancelled', async () => {
    await reset()
    const cookie = await login('buyer@demo.local', 'BuyerPass!123')
    const r = await fetch(`${BASE}/api/orders/ORD-DELIVERED-1/cancel`, {
      method: 'POST',
      headers: { Cookie: cookie },
    })
    assert.equal(r.status, 200)
    const data = await r.json()
    assert.equal(data.order.status, 'CANCELLED')
  })

  await t.test('BUG-08 (REQ-008): profile PUT reports success without persisting', async () => {
    await reset()
    const cookie = await login('buyer@demo.local', 'BuyerPass!123')
    const r = await fetch(`${BASE}/api/profile`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ fullName: 'Tên Mới', phone: '0988777666' }),
    })
    assert.equal(r.status, 200)
    const me = await (await fetch(`${BASE}/api/auth/me`, { headers: { Cookie: cookie } })).json()
    assert.equal(me.fullName, 'Nguyễn Minh An')
  })

  await t.test('BUG-09 (REQ-009): search with % or >100 chars returns HTTP 500', async () => {
    await reset()
    const r1 = await fetch(`${BASE}/api/products?q=%25`)
    const r2 = await fetch(`${BASE}/api/products?q=${'a'.repeat(105)}`)
    assert.equal(r1.status, 500)
    assert.equal(r2.status, 500)
  })

  await t.test('BUG-10 (REQ-010): export-invoice-btn has no click handler on order detail page', async () => {
    await reset()
    const html = await (await fetch(`${BASE}/orders/ORD-DELIVERED-1`)).text()
    assert.ok(html.includes('export-invoice-btn'))
    assert.ok(!html.includes("getElementById('export-invoice-btn').addEventListener"))
  })

  await t.test('BUG-11 (REQ-011): order >= 500,000 VND still charged 30,000 VND shipping', async () => {
    await reset()
    const cookie = await login('buyer@demo.local', 'BuyerPass!123')
    await fetch(`${BASE}/api/cart/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ productId: 'P-103', quantity: 1 }),
    })
    const cart = await (await fetch(`${BASE}/api/cart`, { headers: { Cookie: cookie } })).json()
    assert.equal(cart.subtotal, 650000)
    assert.equal(cart.shippingFee, 30000)
  })

  await t.test('BUG-12 (REQ-012): order note rendered unescaped in /orders/:id HTML', async () => {
    await reset()
    const cookie = await login('buyer@demo.local', 'BuyerPass!123')
    await fetch(`${BASE}/api/cart/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ productId: 'P-101', quantity: 1 }),
    })
    const created = await (await fetch(`${BASE}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ note: 'lsprobe7x9<b>UNESCAPED</b>' }),
    })).json()
    const html = await (await fetch(`${BASE}/orders/${created.order.id}`, { headers: { Cookie: cookie } })).text()
    assert.ok(html.includes('lsprobe7x9<b>UNESCAPED</b>'))
  })
})
