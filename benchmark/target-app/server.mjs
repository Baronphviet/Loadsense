import http from 'node:http'
import crypto from 'node:crypto'
import { URL } from 'node:url'

const PORT = Number(process.env.PORT || 4199)
const HOST = process.env.HOST || '127.0.0.1'

const SEED_USERS = () => ([
  {
    id: 'u-buyer',
    email: 'buyer@demo.local',
    password: 'BuyerPass!123',
    role: 'user',
    fullName: 'Nguyễn Minh An',
    phone: '0901234567',
  },
  {
    id: 'u-admin',
    email: 'admin@demo.local',
    password: 'AdminPass!123',
    role: 'admin',
    fullName: 'Trần Quản Trị',
    phone: '0909999999',
  },
])

const SEED_PRODUCTS = () => ([
  { id: 'P-101', name: 'Bàn phím cơ K1', category: 'keyboard', price: 300000, stock: 10, description: 'Bàn phím cơ nhỏ gọn switch tactile.' },
  { id: 'P-102', name: 'Chuột không dây M2', category: 'mouse', price: 250000, stock: 10, description: 'Chuột không dây pin 6 tháng.' },
  { id: 'P-103', name: 'Tai nghe Studio H9', category: 'audio', price: 650000, stock: 5, description: 'Tai nghe kiểm âm chống ồn thụ động.' },
  { id: 'P-104', name: 'Màn hình UltraView 27', category: 'monitor', price: 4200000, stock: 3, description: 'Màn hình 2K IPS 144Hz.' },
])

const SEED_ORDERS = () => ([
  {
    id: 'ORD-DELIVERED-1',
    userId: 'u-buyer',
    items: [{ productId: 'P-101', name: 'Bàn phím cơ K1', quantity: 1, unitPrice: 300000 }],
    subtotal: 300000,
    discount: 0,
    shippingFee: 30000,
    total: 330000,
    status: 'DELIVERED',
    note: 'Giao giờ hành chính',
    createdAt: '2026-12-01T08:00:00Z',
  },
])

let state = null

function resetState() {
  state = {
    users: SEED_USERS(),
    products: SEED_PRODUCTS(),
    orders: SEED_ORDERS(),
    carts: new Map(), // userId -> { items: [{productId, quantity}], couponUses: number, discount: number }
    sessions: new Map(), // sid -> userId
    orderSeq: 100,
  }
}

resetState()

function getCart(userId) {
  const key = userId || '__guest__'
  if (!state.carts.has(key)) {
    state.carts.set(key, { items: [], couponUses: 0, discount: 0 })
  }
  return state.carts.get(key)
}

function computeCartTotals(cart) {
  let subtotal = 0
  const detailedItems = cart.items.map(it => {
    const prod = state.products.find(p => p.id === it.productId)
    const unitPrice = prod ? prod.price : 0
    const lineTotal = unitPrice * it.quantity
    subtotal += lineTotal
    return {
      productId: it.productId,
      name: prod ? prod.name : it.productId,
      unitPrice,
      stock: prod ? prod.stock : 0,
      quantity: it.quantity,
      lineTotal,
    }
  })
  // BUG-11 (REQ-011): Free shipping should apply when subtotal >= 500000,
  // but implementation ALWAYS charges 30000 VND when cart is non-empty.
  const shippingFee = detailedItems.length > 0 ? 30000 : 0
  const total = subtotal - cart.discount + shippingFee
  return { items: detailedItems, subtotal, discount: cart.discount, couponUses: cart.couponUses, shippingFee, total }
}

function parseCookies(req) {
  const out = {}
  const raw = req.headers.cookie || ''
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=')
    if (idx === -1) continue
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim())
  }
  return out
}

function getCurrentUser(req) {
  const cookies = parseCookies(req)
  const sid = cookies.sid
  if (!sid) return null
  const uid = state.sessions.get(sid)
  if (!uid) return null
  return state.users.find(u => u.id === uid) || null
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

async function parseJsonOrForm(req) {
  const raw = await readBody(req)
  if (!raw) return {}
  const ct = String(req.headers['content-type'] || '').toLowerCase()
  if (ct.includes('application/json')) {
    try { return JSON.parse(raw) } catch { return {} }
  }
  if (ct.includes('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(raw))
  }
  try { return JSON.parse(raw) } catch { return Object.fromEntries(new URLSearchParams(raw)) }
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function fmtVnd(amount) {
  return `${Number(amount || 0).toLocaleString('en-US')} VND`
}

function sendJson(res, status, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  })
  res.end(body)
}

function sendHtml(res, status, html, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(html),
    ...extraHeaders,
  })
  res.end(html)
}

function layout(title, user, contentHtml) {
  const authLinks = user
    ? `<span data-testid="current-user-email">${esc(user.email)} (${esc(user.role)})</span>
       <a href="/profile">Hồ sơ</a>
       <a href="/orders">Đơn hàng</a>
       <a href="/admin/products">Quản trị</a>
       <button id="logout-btn" type="button" data-testid="logout-btn">Đăng xuất</button>`
    : `<a href="/login" data-testid="login-link">Đăng nhập</a>`

  return `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${esc(title)} — ShopBench</title>
  <style>
    body { font-family: system-ui, sans-serif; margin: 0; color: #18202a; background: #f5f7fa; }
    header { background: #14213d; color: #fff; padding: 12px 24px; display: flex; align-items: center; justify-content: space-between; gap: 16px; }
    header a, header button { color: #fff; text-decoration: none; margin-left: 12px; font-size: 14px; background: transparent; border: 1px solid rgba(255,255,255,0.3); padding: 4px 10px; border-radius: 4px; cursor: pointer; }
    main { max-width: 980px; margin: 24px auto; padding: 0 20px; }
    .card { background: #fff; border: 1px solid #d9e0e8; border-radius: 8px; padding: 16px; margin-bottom: 16px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 16px; }
    label { display: block; font-weight: 600; margin: 8px 0 4px; }
    input, textarea, select { padding: 8px; border: 1px solid #c0cbd6; border-radius: 4px; width: 100%; box-sizing: border-box; }
    button.primary { background: #1d4ed8; color: #fff; border: none; padding: 8px 14px; border-radius: 4px; cursor: pointer; font-weight: 600; }
    button.danger { background: #dc2626; color: #fff; border: none; padding: 8px 14px; border-radius: 4px; cursor: pointer; font-weight: 600; }
    button.secondary { background: #e2e8f0; color: #0f172a; border: none; padding: 8px 14px; border-radius: 4px; cursor: pointer; }
    .row { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
    .alert { padding: 10px 12px; border-radius: 4px; margin: 10px 0; background: #eff6ff; border: 1px solid #93c5fd; }
    .alert.error { background: #fef2f2; border-color: #fca5a5; color: #991b1b; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 99px; font-size: 12px; background: #e2e8f0; }
    table { width: 100%; border-collapse: collapse; }
    th, td { text-align: left; padding: 8px; border-bottom: 1px solid #e2e8f0; }
  </style>
</head>
<body>
  <header>
    <div class="row">
      <a href="/" style="font-weight:700;font-size:18px;border:none;margin-left:0;">ShopBench</a>
      <a href="/">Sản phẩm</a>
      <a href="/cart">Giỏ hàng</a>
      <a href="/checkout">Thanh toán</a>
    </div>
    <nav class="row" aria-label="Tài khoản">${authLinks}</nav>
  </header>
  <main>${contentHtml}</main>
  <script>
    const logoutBtn = document.getElementById('logout-btn')
    if (logoutBtn) {
      logoutBtn.addEventListener('click', async () => {
        await fetch('/api/auth/logout', { method: 'POST' })
        location.href = '/'
      })
    }
  </script>
</body>
</html>`
}

function handleApi(req, res, urlObj, user) {
  const path = urlObj.pathname
  const method = req.method || 'GET'

  // Benchmark control endpoints
  if (path === '/__bench/reset' && method === 'POST') {
    resetState()
    return sendJson(res, 200, { ok: true, reset: true })
  }
  if (path === '/__bench/state' && method === 'GET') {
    return sendJson(res, 200, {
      products: state.products,
      orders: state.orders,
      users: state.users.map(u => ({ id: u.id, email: u.email, role: u.role, fullName: u.fullName, phone: u.phone })),
    })
  }

  // Auth
  if (path === '/api/auth/login' && method === 'POST') {
    return parseJsonOrForm(req).then(body => {
      const email = String(body.email || body.username || '').trim().toLowerCase()
      const password = String(body.password || '')
      const found = state.users.find(u => u.email.toLowerCase() === email && u.password === password)
      if (!found) {
        return sendJson(res, 401, { error: 'Sai email hoặc mật khẩu' })
      }
      const sid = crypto.randomBytes(16).toString('hex')
      state.sessions.set(sid, found.id)
      return sendJson(
        res,
        200,
        { ok: true, user: { id: found.id, email: found.email, role: found.role, fullName: found.fullName, phone: found.phone } },
        { 'Set-Cookie': `sid=${sid}; Path=/; HttpOnly; SameSite=Lax` },
      )
    })
  }

  if (path === '/api/auth/logout' && method === 'POST') {
    const cookies = parseCookies(req)
    if (cookies.sid) state.sessions.delete(cookies.sid)
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': 'sid=; Path=/; Max-Age=0' })
  }

  if (path === '/api/auth/me' && method === 'GET') {
    if (!user) return sendJson(res, 401, { error: 'Chưa đăng nhập' })
    return sendJson(res, 200, { id: user.id, email: user.email, role: user.role, fullName: user.fullName, phone: user.phone })
  }

  // Products
  if (path === '/api/products' && method === 'GET') {
    const q = urlObj.searchParams.get('q') || ''
    // BUG-09 (REQ-009): Unhandled crash on '%' or query > 100 chars
    if (q.includes('%') || q.length > 100) {
      return sendJson(res, 500, { error: 'Internal Server Error: regex/query crash' })
    }
    const qLow = q.trim().toLowerCase()
    const items = qLow
      ? state.products.filter(p => p.name.toLowerCase().includes(qLow) || p.category.toLowerCase().includes(qLow))
      : state.products
    return sendJson(res, 200, { items, total: items.length })
  }

  const prodMatch = path.match(/^\/api\/products\/([^/]+)$/)
  if (prodMatch && method === 'GET') {
    const prod = state.products.find(p => p.id === prodMatch[1])
    if (!prod) return sendJson(res, 404, { error: 'Không tìm thấy sản phẩm' })
    return sendJson(res, 200, prod)
  }

  // Cart
  if (path === '/api/cart' && method === 'GET') {
    const cart = getCart(user?.id)
    return sendJson(res, 200, computeCartTotals(cart))
  }

  if (path === '/api/cart/items' && method === 'POST') {
    return parseJsonOrForm(req).then(body => {
      const productId = String(body.productId || '')
      const quantity = Number(body.quantity)
      const prod = state.products.find(p => p.id === productId)
      if (!prod) return sendJson(res, 404, { error: 'Sản phẩm không tồn tại' })
      if (!Number.isFinite(quantity)) return sendJson(res, 400, { error: 'Số lượng phải là số hợp lệ' })
      // BUG-02 (REQ-002): Missing upper-bound stock check (quantity > prod.stock)
      // BUG-03 (REQ-003): Missing lower-bound check (quantity <= 0)
      const cart = getCart(user?.id)
      const existing = cart.items.find(i => i.productId === productId)
      if (existing) {
        existing.quantity += quantity
      } else {
        cart.items.push({ productId, quantity })
      }
      return sendJson(res, 200, { ok: true, cart: computeCartTotals(cart) })
    })
  }

  if (path === '/api/cart/coupon' && method === 'POST') {
    return parseJsonOrForm(req).then(body => {
      const code = String(body.code || '').trim().toUpperCase()
      if (code !== 'SAVE20') {
        return sendJson(res, 400, { error: 'Mã giảm giá không hợp lệ' })
      }
      // BUG-05 (REQ-005): Allows applying SAVE20 repeatedly and pushing total below 0
      const cart = getCart(user?.id)
      cart.couponUses += 1
      cart.discount += 100000
      return sendJson(res, 200, { ok: true, cart: computeCartTotals(cart) })
    })
  }

  // Orders
  if (path === '/api/orders' && method === 'GET') {
    if (!user) return sendJson(res, 401, { error: 'Chưa đăng nhập' })
    const mine = state.orders.filter(o => o.userId === user.id || user.role === 'admin')
    return sendJson(res, 200, { items: mine, total: mine.length })
  }

  if (path === '/api/orders' && method === 'POST') {
    return parseJsonOrForm(req).then(body => {
      const cart = getCart(user?.id)
      if (!cart.items.length) {
        return sendJson(res, 400, { error: 'Giỏ hàng trống' })
      }
      // BUG-04 (REQ-004): No idempotency check; cart is kept when flag keepCartOnSubmit or rapid resubmit
      const totals = computeCartTotals(cart)
      state.orderSeq += 1
      const order = {
        id: `ORD-${state.orderSeq}`,
        userId: user ? user.id : 'guest',
        items: totals.items,
        subtotal: totals.subtotal,
        discount: totals.discount,
        shippingFee: totals.shippingFee,
        total: totals.total,
        status: 'PENDING',
        note: String(body.note || ''), // BUG-12: stored raw, rendered unescaped in HTML
        createdAt: new Date().toISOString(),
      }
      for (const it of cart.items) {
        const prod = state.products.find(p => p.id === it.productId)
        if (prod) prod.stock -= it.quantity
      }
      state.orders.unshift(order)
      // Intentional bug: only clear cart if explicitly told to, simulating missing idempotency lock
      if (body.clearCart === true) {
        cart.items = []
        cart.discount = 0
        cart.couponUses = 0
      }
      return sendJson(res, 201, { ok: true, order })
    })
  }

  const orderCancelMatch = path.match(/^\/api\/orders\/([^/]+)\/cancel$/)
  if (orderCancelMatch && method === 'POST') {
    const order = state.orders.find(o => o.id === orderCancelMatch[1])
    if (!order) return sendJson(res, 404, { error: 'Không tìm thấy đơn hàng' })
    // BUG-07 (REQ-007): Allows cancelling DELIVERED orders!
    order.status = 'CANCELLED'
    return sendJson(res, 200, { ok: true, order })
  }

  const orderMatch = path.match(/^\/api\/orders\/([^/]+)$/)
  if (orderMatch && method === 'GET') {
    const order = state.orders.find(o => o.id === orderMatch[1])
    if (!order) return sendJson(res, 404, { error: 'Không tìm thấy đơn hàng' })
    return sendJson(res, 200, order)
  }

  // Profile
  if (path === '/api/profile' && method === 'PUT') {
    if (!user) return sendJson(res, 401, { error: 'Chưa đăng nhập' })
    return parseJsonOrForm(req).then(body => {
      // BUG-08 (REQ-008): Pretends save succeeded without persisting fullName/phone!
      return sendJson(res, 200, {
        ok: true,
        message: 'Đã lưu hồ sơ',
        profile: { fullName: body.fullName || user.fullName, phone: body.phone || user.phone },
      })
    })
  }

  // Admin product price update
  const adminProdMatch = path.match(/^\/api\/admin\/products\/([^/]+)$/)
  if (adminProdMatch && method === 'PATCH') {
    if (!user) return sendJson(res, 401, { error: 'Chưa đăng nhập' })
    // BUG-01 (REQ-001): Missing role === 'admin' check! Any logged-in user can mutate price.
    return parseJsonOrForm(req).then(body => {
      const prod = state.products.find(p => p.id === adminProdMatch[1])
      if (!prod) return sendJson(res, 404, { error: 'Không tìm thấy sản phẩm' })
      if (body.price !== undefined) {
        prod.price = Number(body.price)
      }
      if (body.stock !== undefined) {
        prod.stock = Number(body.stock)
      }
      return sendJson(res, 200, { ok: true, product: prod })
    })
  }

  return sendJson(res, 404, { error: 'API không tồn tại' })
}

function handlePage(req, res, urlObj, user) {
  const path = urlObj.pathname

  if (path === '/') {
    const q = urlObj.searchParams.get('q') || ''
    if (q.includes('%') || q.length > 100) {
      return sendHtml(res, 500, layout('Lỗi', user, `<div class="alert error">HTTP 500: Lỗi xử lý truy vấn tìm kiếm</div>`))
    }
    const qLow = q.trim().toLowerCase()
    const items = qLow
      ? state.products.filter(p => p.name.toLowerCase().includes(qLow) || p.category.toLowerCase().includes(qLow))
      : state.products
    const cards = items.map(p => `
      <article class="card" data-testid="product-card-${esc(p.id)}">
        <h3><a href="/products/${esc(p.id)}">${esc(p.name)}</a></h3>
        <p>${esc(p.description)}</p>
        <p><strong>${fmtVnd(p.price)}</strong> · Tồn kho: <span data-testid="stock-${esc(p.id)}">${p.stock}</span></p>
        <a href="/products/${esc(p.id)}">Xem chi tiết</a>
      </article>`).join('')
    const html = `
      <h1>Danh mục sản phẩm</h1>
      <form id="search-form" method="GET" action="/" class="row card">
        <label for="search-input">Tìm kiếm sản phẩm</label>
        <input id="search-input" name="q" type="search" value="${esc(q)}" placeholder="Tìm bàn phím, chuột..." style="max-width:340px" />
        <button class="primary" type="submit" data-testid="search-submit">Tìm kiếm</button>
      </form>
      <div class="grid">${cards || '<p>Không tìm thấy sản phẩm phù hợp.</p>'}</div>
    `
    return sendHtml(res, 200, layout('Trang chủ', user, html))
  }

  if (path === '/login') {
    const html = `
      <div class="card" style="max-width:420px;margin:0 auto">
        <h1>Đăng nhập</h1>
        <form id="login-form">
          <label for="login-email">Email</label>
          <input id="login-email" name="email" type="email" required placeholder="buyer@demo.local" />
          <label for="login-password">Mật khẩu</label>
          <input id="login-password" name="password" type="password" required placeholder="••••••••" />
          <div style="margin-top:12px">
            <button id="login-submit" class="primary" type="submit">Đăng nhập</button>
          </div>
          <div id="login-msg" class="alert error" style="display:none"></div>
        </form>
      </div>
      <script>
        document.getElementById('login-form').addEventListener('submit', async (e) => {
          e.preventDefault()
          const email = document.getElementById('login-email').value
          const password = document.getElementById('login-password').value
          const res = await fetch('/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password }),
          })
          const data = await res.json()
          if (!res.ok) {
            const msg = document.getElementById('login-msg')
            msg.textContent = data.error || 'Đăng nhập thất bại'
            msg.style.display = 'block'
            return
          }
          location.href = '/'
        })
      </script>
    `
    return sendHtml(res, 200, layout('Đăng nhập', user, html))
  }

  const prodMatch = path.match(/^\/products\/([^/]+)$/)
  if (prodMatch) {
    const prod = state.products.find(p => p.id === prodMatch[1])
    if (!prod) return sendHtml(res, 404, layout('Không tìm thấy', user, '<h1>Không tìm thấy sản phẩm</h1>'))
    const html = `
      <div class="card">
        <h1>${esc(prod.name)}</h1>
        <p>${esc(prod.description)}</p>
        <p>Giá: <strong data-testid="product-price">${fmtVnd(prod.price)}</strong></p>
        <p>Tồn kho hiện có: <strong data-testid="product-stock">${prod.stock}</strong></p>
        <form id="add-cart-form" class="row">
          <label for="qty-input">Số lượng</label>
          <input id="qty-input" name="quantity" type="number" value="1" style="max-width:120px" />
          <button id="add-to-cart-btn" class="primary" type="submit" data-testid="add-to-cart-btn">Thêm vào giỏ hàng</button>
        </form>
        <div id="cart-msg" class="alert" style="display:none"></div>
      </div>
      <script>
        document.getElementById('add-cart-form').addEventListener('submit', async (e) => {
          e.preventDefault()
          const quantity = Number(document.getElementById('qty-input').value)
          const res = await fetch('/api/cart/items', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ productId: ${JSON.stringify(prod.id)}, quantity }),
          })
          const data = await res.json()
          const msg = document.getElementById('cart-msg')
          msg.style.display = 'block'
          if (res.ok) {
            msg.className = 'alert'
            msg.textContent = 'Đã thêm vào giỏ hàng! Tổng tạm tính: ' + data.cart.subtotal + ' VND'
          } else {
            msg.className = 'alert error'
            msg.textContent = data.error || 'Lỗi thêm vào giỏ'
          }
        })
      </script>
    `
    return sendHtml(res, 200, layout(prod.name, user, html))
  }

  if (path === '/cart') {
    const cart = computeCartTotals(getCart(user?.id))
    const rows = cart.items.map(it => `
      <tr>
        <td>${esc(it.name)}</td>
        <td>${fmtVnd(it.unitPrice)}</td>
        <td>${it.quantity}</td>
        <td>${fmtVnd(it.lineTotal)}</td>
      </tr>`).join('')
    const html = `
      <h1>Giỏ hàng</h1>
      <div class="card">
        <table>
          <thead><tr><th>Sản phẩm</th><th>Đơn giá</th><th>Số lượng</th><th>Thành tiền</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="4">Giỏ hàng trống</td></tr>'}</tbody>
        </table>
        <form id="coupon-form" class="row" style="margin-top:12px">
          <label for="coupon-input">Mã giảm giá</label>
          <input id="coupon-input" name="code" type="text" placeholder="SAVE20" style="max-width:200px" />
          <button id="apply-coupon-btn" class="secondary" type="submit">Áp dụng mã</button>
        </form>
        <div id="coupon-msg" class="alert" style="display:none"></div>
        <div style="margin-top:12px">
          <p>Tạm tính: <strong data-testid="cart-subtotal">${fmtVnd(cart.subtotal)}</strong></p>
          <p>Giảm giá: <strong data-testid="cart-discount">${fmtVnd(cart.discount)}</strong></p>
          <p>Phí vận chuyển: <strong data-testid="cart-shipping">${fmtVnd(cart.shippingFee)}</strong></p>
          <p>Tổng cộng: <strong data-testid="cart-total">${fmtVnd(cart.total)}</strong></p>
          <a href="/checkout"><button class="primary" type="button">Tiến hành thanh toán</button></a>
        </div>
      </div>
      <script>
        document.getElementById('coupon-form').addEventListener('submit', async (e) => {
          e.preventDefault()
          const code = document.getElementById('coupon-input').value
          const res = await fetch('/api/cart/coupon', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code }),
          })
          const data = await res.json()
          const msg = document.getElementById('coupon-msg')
          msg.style.display = 'block'
          if (res.ok) {
            location.reload()
          } else {
            msg.className = 'alert error'
            msg.textContent = data.error || 'Không áp dụng được mã'
          }
        })
      </script>
    `
    return sendHtml(res, 200, layout('Giỏ hàng', user, html))
  }

  if (path === '/checkout') {
    // BUG-06 (REQ-006): Guest can access /checkout directly without redirect to /login!
    const cart = computeCartTotals(getCart(user?.id))
    const html = `
      <h1>Thanh toán</h1>
      <div class="card">
        <p>Tạm tính: <strong>${fmtVnd(cart.subtotal)}</strong></p>
        <p>Giảm giá: <strong>${fmtVnd(cart.discount)}</strong></p>
        <p>Phí vận chuyển: <strong>${fmtVnd(cart.shippingFee)}</strong></p>
        <p>Tổng thanh toán: <strong data-testid="checkout-total">${fmtVnd(cart.total)}</strong></p>
        <form id="checkout-form">
          <label for="order-note">Ghi chú đơn hàng</label>
          <textarea id="order-note" name="note" rows="3" placeholder="Ghi chú giao hàng..."></textarea>
          <div style="margin-top:12px">
            <button id="place-order-btn" class="primary" type="submit" data-testid="place-order-btn">Đặt hàng</button>
          </div>
        </form>
        <div id="checkout-msg" class="alert" style="display:none"></div>
      </div>
      <script>
        document.getElementById('checkout-form').addEventListener('submit', async (e) => {
          e.preventDefault()
          const note = document.getElementById('order-note').value
          const res = await fetch('/api/orders', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ note }),
          })
          const data = await res.json()
          const msg = document.getElementById('checkout-msg')
          msg.style.display = 'block'
          if (res.ok) {
            msg.className = 'alert'
            msg.innerHTML = 'Đặt hàng thành công: <a href="/orders/' + data.order.id + '">' + data.order.id + '</a>'
          } else {
            msg.className = 'alert error'
            msg.textContent = data.error || 'Không thể đặt hàng'
          }
        })
      </script>
    `
    return sendHtml(res, 200, layout('Thanh toán', user, html))
  }

  if (path === '/orders') {
    // BUG-06 (REQ-006): Guest can view /orders without login guard!
    const visibleOrders = user ? state.orders.filter(o => o.userId === user.id || user.role === 'admin') : state.orders
    const rows = visibleOrders.map(o => `
      <tr>
        <td><a href="/orders/${esc(o.id)}">${esc(o.id)}</a></td>
        <td><span class="badge">${esc(o.status)}</span></td>
        <td>${fmtVnd(o.total)}</td>
        <td>${esc(o.createdAt)}</td>
      </tr>`).join('')
    const html = `
      <h1>Danh sách đơn hàng</h1>
      <div class="card">
        <table>
          <thead><tr><th>Mã đơn</th><th>Trạng thái</th><th>Tổng tiền</th><th>Ngày tạo</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="4">Chưa có đơn hàng nào.</td></tr>'}</tbody>
        </table>
      </div>
    `
    return sendHtml(res, 200, layout('Đơn hàng', user, html))
  }

  const orderMatch = path.match(/^\/orders\/([^/]+)$/)
  if (orderMatch) {
    const order = state.orders.find(o => o.id === orderMatch[1])
    if (!order) return sendHtml(res, 404, layout('Không tìm thấy', user, '<h1>Không tìm thấy đơn hàng</h1>'))
    // BUG-12 (REQ-012): Order note rendered UNESCAPED!
    // BUG-10 (REQ-010): export-invoice-btn has NO click handler (Dead Click)!
    // BUG-07 (REQ-007): Cancel button visible and functional even for DELIVERED orders!
    const html = `
      <div class="card">
        <h1>Đơn hàng ${esc(order.id)}</h1>
        <p>Trạng thái: <strong data-testid="order-status">${esc(order.status)}</strong></p>
        <p>Tạm tính: ${fmtVnd(order.subtotal)} · Giảm giá: ${fmtVnd(order.discount)} · Phí ship: ${fmtVnd(order.shippingFee)}</p>
        <p>Tổng cộng: <strong>${fmtVnd(order.total)}</strong></p>
        <p>Ghi chú: <span data-testid="order-note">${order.note}</span></p>
        <div class="row" style="margin-top:12px">
          <button id="cancel-order-btn" class="danger" type="button" data-testid="cancel-order-btn">Hủy đơn</button>
          <button id="export-invoice-btn" class="secondary" type="button" data-testid="export-invoice-btn">Xuất hóa đơn</button>
        </div>
        <div id="order-msg" class="alert" style="display:none"></div>
      </div>
      <script>
        document.getElementById('cancel-order-btn').addEventListener('click', async () => {
          const res = await fetch('/api/orders/${encodeURIComponent(order.id)}/cancel', { method: 'POST' })
          const data = await res.json()
          const msg = document.getElementById('order-msg')
          msg.style.display = 'block'
          if (res.ok) {
            document.querySelector('[data-testid="order-status"]').textContent = data.order.status
            msg.className = 'alert'
            msg.textContent = 'Đã cập nhật trạng thái đơn: ' + data.order.status
          } else {
            msg.className = 'alert error'
            msg.textContent = data.error || 'Không thể hủy đơn'
          }
        })
      </script>
    `
    return sendHtml(res, 200, layout(`Đơn hàng ${order.id}`, user, html))
  }

  if (path === '/profile') {
    if (!user) return sendHtml(res, 302, '', { Location: '/login' })
    const html = `
      <h1>Hồ sơ cá nhân</h1>
      <div class="card" style="max-width:480px">
        <form id="profile-form">
          <label for="profile-fullname">Họ và tên</label>
          <input id="profile-fullname" name="fullName" type="text" value="${esc(user.fullName)}" />
          <label for="profile-phone">Số điện thoại</label>
          <input id="profile-phone" name="phone" type="tel" value="${esc(user.phone)}" />
          <div style="margin-top:12px">
            <button id="save-profile-btn" class="primary" type="submit" data-testid="save-profile-btn">Lưu hồ sơ</button>
          </div>
        </form>
        <div id="profile-msg" class="alert" style="display:none"></div>
      </div>
      <script>
        document.getElementById('profile-form').addEventListener('submit', async (e) => {
          e.preventDefault()
          const fullName = document.getElementById('profile-fullname').value
          const phone = document.getElementById('profile-phone').value
          const res = await fetch('/api/profile', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fullName, phone }),
          })
          const data = await res.json()
          const msg = document.getElementById('profile-msg')
          msg.style.display = 'block'
          msg.textContent = data.message || 'Đã lưu hồ sơ'
        })
      </script>
    `
    return sendHtml(res, 200, layout('Hồ sơ', user, html))
  }

  if (path === '/admin/products') {
    if (!user) return sendHtml(res, 302, '', { Location: '/login' })
    // BUG-01 (REQ-001): Missing role === 'admin' check!
    const rows = state.products.map(p => `
      <tr>
        <td>${esc(p.id)}</td>
        <td>${esc(p.name)}</td>
        <td><input data-prod-price="${esc(p.id)}" type="number" value="${p.price}" style="max-width:140px" /></td>
        <td><button class="primary save-price-btn" data-id="${esc(p.id)}" type="button">Cập nhật giá</button></td>
      </tr>`).join('')
    const html = `
      <h1>Quản trị giá sản phẩm</h1>
      <div class="card">
        <table>
          <thead><tr><th>Mã</th><th>Tên sản phẩm</th><th>Giá (VND)</th><th>Hành động</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
        <div id="admin-msg" class="alert" style="display:none"></div>
      </div>
      <script>
        for (const btn of document.querySelectorAll('.save-price-btn')) {
          btn.addEventListener('click', async () => {
            const id = btn.getAttribute('data-id')
            const price = Number(document.querySelector('[data-prod-price="' + id + '"]').value)
            const res = await fetch('/api/admin/products/' + id, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ price }),
            })
            const data = await res.json()
            const msg = document.getElementById('admin-msg')
            msg.style.display = 'block'
            msg.className = res.ok ? 'alert' : 'alert error'
            msg.textContent = res.ok ? 'Đã cập nhật giá ' + id + ' thành ' + data.product.price : (data.error || 'Lỗi')
          })
        }
      </script>
    `
    return sendHtml(res, 200, layout('Quản trị sản phẩm', user, html))
  }

  return sendHtml(res, 404, layout('404', user, '<h1>404 - Không tìm thấy trang</h1>'))
}

const server = http.createServer((req, res) => {
  const urlObj = new URL(req.url || '/', `http://${req.headers.host || `${HOST}:${PORT}`}`)
  const user = getCurrentUser(req)
  if (urlObj.pathname.startsWith('/api/') || urlObj.pathname.startsWith('/__bench/')) {
    return handleApi(req, res, urlObj, user)
  }
  return handlePage(req, res, urlObj, user)
})

server.listen(PORT, HOST, () => {
  console.log(`ShopBench listening on http://${HOST}:${PORT}`)
})
