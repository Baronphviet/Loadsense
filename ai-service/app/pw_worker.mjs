import readline from 'node:readline'
import { existsSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))

async function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_MODULE,
    resolve(__dirname, '../../frontend/node_modules/playwright/index.mjs'),
    'playwright',
  ].filter(Boolean)
  for (const mod of candidates) {
    try {
      const loaded = await import(mod)
      if (loaded.chromium) return loaded
    } catch {
      // try next candidate
    }
  }
  throw new Error('Playwright module not found for Node Chromium bridge')
}

function findChromeExecutable() {
  if (process.env.CHROME_EXECUTABLE && existsSync(process.env.CHROME_EXECUTABLE)) {
    return process.env.CHROME_EXECUTABLE
  }
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) {
    if (existsSync(p)) return p
  }
  if (existsSync('/ms-playwright')) {
    for (const entry of readdirSync('/ms-playwright')) {
      if (entry.startsWith('chromium-')) {
        const candidate = `/ms-playwright/${entry}/chrome-linux/chrome`
        if (existsSync(candidate)) return candidate
      }
    }
  }
  return undefined
}

function emit(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`)
}

function withTimeout(promise, ms, fallback = undefined) {
  let timer = null
  return Promise.race([
    Promise.resolve(promise).finally(() => { if (timer) clearTimeout(timer) }),
    new Promise(resolve => { timer = setTimeout(() => resolve(fallback), ms) }),
  ])
}

function isSameSiteUrl(urlA, urlB) {
  try {
    const ha = new URL(urlA).hostname.toLowerCase()
    const hb = new URL(urlB).hostname.toLowerCase()
    if (ha === hb) return true
    const pa = ha.split('.')
    const pb = hb.split('.')
    return pa.length >= 2 && pb.length >= 2 && pa.slice(-2).join('.') === pb.slice(-2).join('.')
  } catch {
    return true
  }
}

function isPrivateOrInternalHost(hostname) {
  const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (!h) return true
  if (h === 'localhost' || h === '0.0.0.0' || h === '::1' || h.endsWith('.local') || h.endsWith('.internal')) return true
  if (!h.includes('.') && !h.includes(':')) return true
  if (/^(127\.|10\.|192\.168\.|169\.254\.)/.test(h)) return true
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true
  if (/^(fc|fd|fe80)[:0-9a-f]*:/i.test(h)) return true
  return false
}

function normalizeRouteKey(rawUrl) {
  try {
    const u = new URL(rawUrl)
    const p = u.pathname.replace(/\/$/, '') || '/'
    return `${u.origin}${p}${u.search || ''}`
  } catch {
    return String(rawUrl || '').split('#')[0].replace(/\/$/, '')
  }
}

function isAllowedUrl(rawUrl, allowedHosts, resourceType = 'other') {
  try {
    const u = new URL(rawUrl)
    if (!['http:', 'https:'].includes(u.protocol)) return false
    if (!allowedHosts || allowedHosts.length === 0) return true
    const host = u.hostname.toLowerCase()
    if (allowedHosts.some(h => host === h.toLowerCase())) return true
    if (isPrivateOrInternalHost(host)) return false
    const hasPublicTarget = allowedHosts.some(h => !isPrivateOrInternalHost(h))
    if (!hasPublicTarget) return false
    if (allowedHosts.some(h => !isPrivateOrInternalHost(h) && host.endsWith(`.${h.toLowerCase()}`))) {
      return true
    }
    return resourceType !== 'document'
  } catch {
    return false
  }
}

async function attachCollectors(page, allowedHosts) {
  const exchanges = []
  const consoleErrors = []
  const pageErrors = []
  const failedRequests = []
  const requestCounts = {}
  const pendingBodies = []
  const abortedUrls = new Set()

  await page.route('**/*', route => {
    const req = route.request()
    const reqUrl = req.url()
    if (reqUrl.startsWith('data:') || reqUrl.startsWith('blob:') || isAllowedUrl(reqUrl, allowedHosts, req.resourceType())) {
      route.continue()
    } else {
      abortedUrls.add(reqUrl)
      route.abort('blockedbyclient')
    }
  })

  page.on('console', msg => {
    if (msg.type() === 'error') {
      const txt = msg.text().slice(0, 400)
      if (/ERR_BLOCKED_BY_CLIENT/i.test(txt)) return
      consoleErrors.push(txt)
    }
  })
  page.on('pageerror', err => {
    pageErrors.push(String(err?.stack || err?.message || err).slice(0, 500))
  })
  page.on('requestfailed', req => {
    const reason = req.failure()?.errorText || 'net::ERR_FAILED'
    if (reason.toUpperCase().startsWith('NET::ERR_BLOCKED_BY_CLIENT') || abortedUrls.has(req.url())) return
    failedRequests.push({
      method: req.method(),
      url: req.url(),
      resourceType: req.resourceType(),
      failure: reason,
    })
  })
  page.on('response', res => {
    const req = res.request()
    const rType = req.resourceType()
    const url = res.url()
    if (rType === 'xhr' || rType === 'fetch') {
      const key = `${req.method()}:${url.split('#')[0]}`
      requestCounts[key] = (requestCounts[key] || 0) + 1
    }
    const isSameSite = !allowedHosts?.length || allowedHosts.some(h => isSameSiteUrl(url, `https://${h}`))
    if (!isSameSite && res.status() < 400) return
    if (pendingBodies.length >= 120) return
    const task = (async () => {
      let bodySnippet = ''
      let setCookies = []
      let headers = {}
      try {
        headers = await withTimeout(res.allHeaders(), 1000, res.headers() || {}) || {}
        const rawCookieHeader = headers['set-cookie']
        if (rawCookieHeader) {
          setCookies = rawCookieHeader.split(/\r?\n/).filter(Boolean)
        }
      } catch {
        headers = res.headers() || {}
      }
      const ct = String(headers['content-type'] || '').toLowerCase()
      if (!ct.includes('event-stream') && (['document', 'xhr', 'fetch'].includes(rType) || res.status() >= 400)) {
        if (ct.includes('json') || ct.includes('text') || ct.includes('html') || ct.includes('xml') || !ct) {
          try {
            const text = await withTimeout(res.text(), 1200, '')
            bodySnippet = String(text || '').slice(0, 4000)
          } catch {
            bodySnippet = ''
          }
        }
      }
      let latencyMs = 0
      try {
        const timing = req.timing()
        if (timing && timing.responseEnd > 0) latencyMs = Math.max(0, Math.round(timing.responseEnd))
      } catch {
        latencyMs = 0
      }
      exchanges.push({
        method: req.method(),
        url,
        resourceType: rType,
        status: res.status(),
        headers,
        setCookies,
        bodySnippet,
        requestPayload: (req.postData() || '').slice(0, 600) || null,
        latencyMs,
      })
    })()
    pendingBodies.push(task)
  })

  return {
    peekExchanges() {
      return exchanges
    },
    async flush() {
      await withTimeout(Promise.allSettled(pendingBodies.splice(0, pendingBodies.length)), 2000)
      return {
        exchanges: exchanges.splice(0, exchanges.length),
        consoleErrors: consoleErrors.splice(0, consoleErrors.length),
        pageErrors: pageErrors.splice(0, pageErrors.length),
        failedRequests: failedRequests.splice(0, failedRequests.length),
        requestCounts: { ...requestCounts },
      }
    },
  }
}

async function inspectDom(page) {
  return page.evaluate(() => {
    const title = document.title || ''
    const headings = Array.from(document.querySelectorAll('h1, h2, h3'))
      .map(el => (el.innerText || '').trim())
      .filter(Boolean)
      .slice(0, 8)
    const links = Array.from(document.querySelectorAll('a[href]')).map((a, idx) => ({
      index: idx,
      text: (a.innerText || a.getAttribute('aria-label') || '').trim().slice(0, 80),
      href: a.getAttribute('href') || '',
      resolvedHref: a.href || '',
      selector: a.id ? `#${CSS.escape(a.id)}` : `a[href="${(a.getAttribute('href') || '').replace(/"/g, '\\"')}"]`,
    })).filter(l => l.resolvedHref.startsWith('http')).slice(0, 45)

    const isTrulyVisible = el => {
      const rect = el.getBoundingClientRect()
      if (rect.width < 4 || rect.height < 4) return false
      const st = window.getComputedStyle(el)
      if (!st || st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') <= 0.05) return false
      if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return false
      if (String(el.id || '').toLowerCase().includes('hidden-input')) return false
      if (st.clip === 'rect(0px, 0px, 0px, 0px)' || st.clipPath === 'inset(50%)') return false
      return true
    }

    const safeInputSelector = (el, fallback) => {
      const tag = el.tagName.toLowerCase()
      const testId = el.getAttribute('data-testid')
      if (testId) return `[data-testid="${testId}"]`
      const id = el.id || ''
      const ph = el.getAttribute('placeholder') || ''
      const isGeneratedId = !id || /^:r|_r_|base-ui-/i.test(id)
      if (!isGeneratedId) return `#${CSS.escape(id)}`
      if (el.getAttribute('name')) return `${tag}[name="${el.getAttribute('name')}"]`
      if (ph) return `${tag}[placeholder="${ph.replace(/"/g, '\\"')}"]`
      return fallback
    }

    const buttons = Array.from(document.querySelectorAll('button, [role="button"], input[type="submit"], input[type="button"]'))
      .map((b, idx) => {
        const visible = isTrulyVisible(b)
        const text = (b.innerText || b.getAttribute('value') || b.getAttribute('aria-label') || '').trim().slice(0, 80)
        let selector = ''
        if (b.getAttribute('data-testid')) selector = `[data-testid="${b.getAttribute('data-testid')}"]`
        else if (b.id && !/^:r|_r_|base-ui-/i.test(b.id)) selector = `#${CSS.escape(b.id)}`
        else if (b.name) selector = `${b.tagName.toLowerCase()}[name="${b.name}"]`
        else selector = `${b.tagName.toLowerCase()}:nth-of-type(${idx + 1})`
        return { index: idx, text, type: b.getAttribute('type') || '', visible, selector }
      })
      .filter(b => b.visible)
      .slice(0, 25)

    const forms = Array.from(document.querySelectorAll('form')).map((f, fIdx) => {
      const inputs = Array.from(f.querySelectorAll('input, textarea, select')).map((inp, iIdx) => {
        const type = (inp.getAttribute('type') || inp.tagName.toLowerCase()).toLowerCase()
        let selector = ''
        if (inp.getAttribute('data-testid')) selector = `[data-testid="${inp.getAttribute('data-testid')}"]`
        else if (inp.id) selector = `#${CSS.escape(inp.id)}`
        else if (inp.name) selector = `[name="${inp.name}"]`
        else selector = `form:nth-of-type(${fIdx + 1}) ${inp.tagName.toLowerCase()}:nth-of-type(${iIdx + 1})`
        return {
          selector,
          name: inp.getAttribute('name') || '',
          type,
          placeholder: inp.getAttribute('placeholder') || '',
          label: inp.getAttribute('aria-label') || '',
          required: inp.hasAttribute('required'),
        }
      }).filter(i => !['hidden', 'submit', 'button'].includes(i.type))
      const submitBtn = f.querySelector('button[type="submit"], input[type="submit"], button:not([type])')
      let submitSelector = ''
      if (submitBtn) {
        if (submitBtn.id) submitSelector = `#${CSS.escape(submitBtn.id)}`
        else if (submitBtn.getAttribute('data-testid')) submitSelector = `[data-testid="${submitBtn.getAttribute('data-testid')}"]`
        else submitSelector = `form:nth-of-type(${fIdx + 1}) button[type="submit"], form:nth-of-type(${fIdx + 1}) button`
      }
      return {
        index: fIdx,
        action: f.getAttribute('action') || '',
        method: (f.getAttribute('method') || 'GET').toUpperCase(),
        selector: f.id ? `#${CSS.escape(f.id)}` : `form:nth-of-type(${fIdx + 1})`,
        submitSelector,
        textContext: (f.innerText || '').trim().slice(0, 140),
        inputs,
      }
    }).slice(0, 10)

    const searchInputs = Array.from(document.querySelectorAll('input[type="search"], input[placeholder*="search" i], input[placeholder*="tìm" i], input[name*="search" i], input[name="q"]'))
      .filter(isTrulyVisible)
      .map(inp => ({
        selector: safeInputSelector(inp, 'input[type="search"], input[placeholder*="search" i]'),
        placeholder: inp.getAttribute('placeholder') || '',
        name: inp.getAttribute('name') || '',
      }))
      .slice(0, 5)

    const standaloneInputs = Array.from(document.querySelectorAll('input, textarea, [contenteditable="true"]'))
      .filter(el => {
        if (el.closest('form')) return false
        if (!isTrulyVisible(el)) return false
        const t = (el.getAttribute('type') || el.tagName.toLowerCase()).toLowerCase()
        return !['hidden', 'submit', 'button', 'checkbox', 'radio', 'file', 'image', 'reset'].includes(t)
      })
      .map((el, idx) => {
        const tag = el.tagName.toLowerCase()
        const t = (el.getAttribute('type') || tag).toLowerCase()
        const firstCls = Array.from(el.classList || []).find(c => /^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(c))
        const ph = el.getAttribute('placeholder') || ''
        const fallback = firstCls ? `${tag}.${firstCls}` : `${tag}:nth-of-type(${idx + 1})`
        const selector = safeInputSelector(el, fallback)
        return {
          selector,
          type: t,
          placeholder: ph,
          label: el.getAttribute('aria-label') || '',
          className: (el.getAttribute('class') || '').slice(0, 80),
        }
      })
      .slice(0, 12)

    const checkboxes = Array.from(document.querySelectorAll('input[type="checkbox"]'))
      .filter(isTrulyVisible)
      .map((el, idx) => ({
        selector: safeInputSelector(el, el.className ? `input.${String(el.className).trim().split(/\s+/)[0]}` : `input[type="checkbox"]:nth-of-type(${idx + 1})`),
        label: el.getAttribute('aria-label') || '',
      }))
      .slice(0, 6)

    const brokenImages = Array.from(document.querySelectorAll('img'))
      .filter(img => img.complete && img.naturalWidth === 0)
      .map(img => img.getAttribute('src') || 'img')
      .slice(0, 10)

    const unlabeledButtons = Array.from(document.querySelectorAll('button, [role="button"]')).filter(b => {
      const txt = (b.innerText || '').trim()
      const aria = (b.getAttribute('aria-label') || b.getAttribute('title') || '').trim()
      return !txt && !aria
    }).length

    const hasPasswordInput = document.querySelectorAll('input[type="password"]').length > 0
    const isHttps = location.protocol === 'https:'
    const mixedContent = isHttps && Array.from(document.querySelectorAll('script[src^="http://"], img[src^="http://"], form[action^="http://"]')).length > 0

    return {
      url: location.href,
      title,
      headings,
      excerpt: (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 600),
      links,
      buttons,
      forms,
      searchInputs,
      standaloneInputs,
      checkboxes,
      hasPasswordInput,
      domMetrics: {
        brokenImages,
        horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 4,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        unlabeledButtons,
        mixedContent,
      },
      rawHtml: (document.documentElement?.outerHTML || '').slice(0, 24000),
    }
  })
}

async function takeShot(page) {
  try {
    const buf = await page.screenshot({ type: 'jpeg', quality: 50, timeout: 3500, animations: 'disabled' })
    return `data:image/jpeg;base64,${buf.toString('base64')}`
  } catch {
    return ''
  }
}

async function getBoundingBox(locator) {
  try {
    const box = await locator.boundingBox({ timeout: 1000 })
    if (!box) return null
    return {
      x: Math.round(box.x),
      y: Math.round(box.y),
      width: Math.round(box.width),
      height: Math.round(box.height),
      vw: 1280,
      vh: 760,
    }
  } catch {
    return null
  }
}

async function pickVisibleLocator(locator) {
  try {
    const count = Math.min(10, await locator.count())
    for (let i = 0; i < count; i++) {
      const nth = locator.nth(i)
      if (await nth.isVisible().catch(() => false)) {
        return nth
      }
    }
    return count > 0 ? locator.first() : null
  } catch {
    return null
  }
}

async function resolveLocator(page, step) {
  const candidates = []
  if (step.selector) candidates.push(page.locator(step.selector))
  if (step.testId) candidates.push(page.getByTestId(step.testId))
  if (step.fallbackText) {
    candidates.push(page.getByRole('link', { name: step.fallbackText }))
    candidates.push(page.getByRole('button', { name: step.fallbackText }))
    candidates.push(page.getByPlaceholder(step.fallbackText))
    candidates.push(page.getByLabel(step.fallbackText))
    candidates.push(page.getByText(step.fallbackText))
  }
  let firstPresent = null
  for (const loc of candidates) {
    try {
      const count = Math.min(10, await loc.count())
      if (count <= 0) continue
      if (!firstPresent) firstPresent = loc.first()
      for (let i = 0; i < count; i++) {
        const nth = loc.nth(i)
        if (await nth.isVisible().catch(() => false)) {
          return nth
        }
      }
    } catch {
      // try next fallback tier
    }
  }
  return firstPresent || page.locator(step.selector || 'body').first()
}

async function dismissBlockingOverlays(page) {
  const dismissSelectors = [
    'button[aria-label*="dismiss" i]',
    'button[aria-label*="close" i]',
    'button:has-text("Dismiss")',
    'button:has-text("Accept")',
  ]
  for (const sel of dismissSelectors) {
    try {
      const btn = await pickVisibleLocator(page.locator(sel))
      if (btn && await btn.isVisible().catch(() => false)) {
        await btn.click({ timeout: 1200 }).catch(() => {})
        await page.waitForTimeout(200)
        return true
      }
    } catch {
      // ignore dismiss errors
    }
  }
  return false
}

async function executeCaseInBrowser(browser, casePayload, allowedHosts, roleStates = {}, onStep = null) {
  const roleKey = String(casePayload.role || 'guest').trim().toLowerCase()
  const storageState = roleStates[roleKey]
  const context = await browser.newContext({
    viewport: { width: 1280, height: 760 },
    ignoreHTTPSErrors: true,
    ...(storageState ? { storageState } : {}),
  })
  const page = await context.newPage()
  const collector = await attachCollectors(page, allowedHosts || [])
  const stepLogs = []
  const interactionDefects = []
  let mainStatus = 0
  const caseStart = Date.now()
  let lastScreenshot = ''
  const steps = casePayload.steps || []
  let priorActionFailed = false

  try {
    for (let i = 0; i < steps.length; i++) {
      if (Date.now() - caseStart > 45000) {
        stepLogs.push({
          stepNumber: i + 1,
          action: steps[i].label || `${steps[i].kind} timeout`,
          status: 'FAILED',
          durationMs: Date.now() - caseStart,
          detail: 'Quá thời gian thực thi tối đa cho phép của kịch bản (45s)',
          screenshot: lastScreenshot,
          highlightBox: null,
          currentUrl: page.url(),
        })
        if (onStep) onStep(stepLogs[stepLogs.length - 1])
        break
      }
      const step = steps[i]
      const stepNum = i + 1
      const sStart = Date.now()
      let stepStatus = 'PASSED'
      let detail = ''
      let highlightBox = null

      try {
        if (step.kind === 'goto') {
          const resp = await page.goto(step.url, { waitUntil: 'domcontentloaded', timeout: 14000 })
          mainStatus = resp ? resp.status() : 0
          await page.waitForLoadState('networkidle', { timeout: 2000 }).catch(() => {})
          detail = `HTTP ${mainStatus || 'N/A'} (${page.url()})`
          if (!step.allowErrorStatus && mainStatus >= 400) stepStatus = 'FAILED'
        } else if (step.kind === 'fill') {
          const loc = await resolveLocator(page, step)
          await loc.waitFor({ state: 'visible', timeout: 6000 })
          highlightBox = await getBoundingBox(loc)
          await loc.fill(String(step.value ?? ''))
          const masked = /pass|mat khau|token|secret/i.test(`${step.selector || ''} ${step.label || ''}`)
          detail = masked ? 'Đã điền dữ liệu bảo mật [ẨN]' : `Đã điền "${String(step.value ?? '').slice(0, 60)}"`
        } else if (step.kind === 'select') {
          const loc = await resolveLocator(page, step)
          await loc.waitFor({ state: 'visible', timeout: 6000 })
          highlightBox = await getBoundingBox(loc)
          await loc.selectOption(String(step.value ?? ''))
          detail = `Đã chọn "${String(step.value ?? '')}"`
        } else if (step.kind === 'press') {
          const loc = await resolveLocator(page, step)
          highlightBox = await getBoundingBox(loc)
          await loc.press(step.value || 'Enter')
          await page.waitForTimeout(700)
          detail = `Nhấn phím ${step.value || 'Enter'}`
        } else if (step.kind === 'wait_for') {
          await page.waitForTimeout(Math.min(4000, Number(step.timeoutMs || 600)))
          detail = 'Chờ trạng thái ổn định'
        } else if (step.kind === 'click') {
          let loc = await resolveLocator(page, step)
          await loc.waitFor({ state: 'visible', timeout: 6000 })
          highlightBox = await getBoundingBox(loc)
          const hrefAttr = await loc.getAttribute('href').catch(() => null)
          const beforeUrl = page.url()
          const beforeTextLen = await page.evaluate(() => (document.body?.innerText || '').length).catch(() => 0)
          const beforeDomNodes = await page.evaluate(() => document.querySelectorAll('*').length).catch(() => 0)
          const beforeExCount = (await page.evaluate(() => window.performance?.getEntriesByType?.('resource')?.length || 0).catch(() => 0))

          try {
            await loc.click({ timeout: 5000 })
          } catch (clickErr) {
            const dismissed = await dismissBlockingOverlays(page)
            let retriedOk = false
            if (dismissed) {
              loc = await resolveLocator(page, step)
              try {
                await loc.click({ timeout: 4000 })
                retriedOk = true
              } catch {
                retriedOk = false
              }
            }
            if (!retriedOk) {
              stepStatus = 'FAILED'
              detail = `Không thể bấm phần tử: ${String(clickErr?.message || clickErr).slice(0, 160)}`
              interactionDefects.push({
                ruleId: 'UI_ELEMENT_OBSCURED',
                selector: step.selector || step.fallbackText || 'button',
                detail,
              })
            }
          }

          if (stepStatus === 'PASSED') {
            const expectsNav = Boolean(hrefAttr && !hrefAttr.startsWith('#') && !hrefAttr.startsWith('javascript:'))
            if (expectsNav) {
              await page.waitForURL(u => u.toString() !== beforeUrl, { timeout: 4500 }).catch(() => {})
              if (page.url() === beforeUrl && hrefAttr.startsWith('/')) {
                await dismissBlockingOverlays(page)
                loc = await resolveLocator(page, step)
                await loc.click({ timeout: 4000 }).catch(() => {})
                await page.waitForURL(u => u.toString() !== beforeUrl, { timeout: 3500 }).catch(() => {})
              }
            }
            await page.waitForTimeout(expectsNav ? 450 : 800)
            await page.waitForLoadState('networkidle', { timeout: 1500 }).catch(() => {})
            const afterUrl = page.url()
            const afterTextLen = await page.evaluate(() => (document.body?.innerText || '').length).catch(() => 0)
            const afterDomNodes = await page.evaluate(() => document.querySelectorAll('*').length).catch(() => 0)
            const afterExCount = await page.evaluate(() => window.performance?.getEntriesByType?.('resource')?.length || 0).catch(() => 0)
            const mutated = (
              afterUrl !== beforeUrl
              || Math.abs(afterTextLen - beforeTextLen) > 3
              || Math.abs(afterDomNodes - beforeDomNodes) > 0
              || afterExCount > beforeExCount
            )
            if (step.checkDeadClick && !mutated) {
              interactionDefects.push({
                ruleId: 'UI_DEAD_CLICK',
                selector: step.selector || step.fallbackText || 'button',
                detail: `Đã bấm "${step.label || step.selector}" nhưng sau 800ms không đổi URL, không gọi API và không thay đổi DOM.`,
              })
              detail = 'Dead Click: Bấm không thấy phản hồi'
            } else {
              detail = afterUrl !== beforeUrl ? `Điều hướng tới ${afterUrl}` : 'Thao tác phản hồi hợp lệ'
            }
          }
        } else if (step.kind === 'assert_url') {
          const expected = String(step.value || '')
          if (priorActionFailed) {
            stepStatus = 'FAILED'
            detail = 'Không thể xác minh kết quả vì bước thao tác trước đó đã thất bại'
          } else {
            if (expected) {
              await page.waitForURL(u => u.toString().toLowerCase().includes(expected.toLowerCase()), { timeout: 3500 }).catch(() => {})
            }
            const cur = page.url()
            if (expected && !cur.toLowerCase().includes(expected.toLowerCase())) {
              stepStatus = 'FAILED'
              priorActionFailed = true
              detail = `URL hiện tại (${cur}) không chứa '${expected}'`
            } else {
              detail = `URL hợp lệ: ${cur}`
            }
          }
        } else if (step.kind === 'assert_text') {
          const expected = String(step.value || '')
          if (priorActionFailed) {
            stepStatus = 'FAILED'
            detail = 'Không thể xác minh kết quả vì bước thao tác trước đó đã thất bại'
          } else {
            const bodyText = await page.evaluate(() => document.body?.innerText || '').catch(() => '')
            if (expected && !bodyText.toLowerCase().includes(expected.toLowerCase())) {
              stepStatus = 'FAILED'
              detail = `Không thấy nội dung kỳ vọng: "${expected}"`
            } else {
              detail = `Khớp nội dung "${expected}"`
            }
          }
        } else if (step.kind === 'assert_visible') {
          if (priorActionFailed) {
            stepStatus = 'FAILED'
            detail = 'Không thể xác minh kết quả vì bước thao tác trước đó đã thất bại'
          } else {
            const loc = await resolveLocator(page, step)
            const visible = await loc.isVisible().catch(() => false)
            if (!visible) {
              stepStatus = 'FAILED'
              detail = `Phần tử kỳ vọng không hiển thị: ${step.selector || step.fallbackText}`
            } else {
              highlightBox = await getBoundingBox(loc)
              detail = 'Phần tử hiển thị đúng'
            }
          }
        } else if (step.kind === 'assert_status') {
          const exp = String(step.value || '<400')
          const status = mainStatus || 200
          const ok = exp === '<400' ? status < 400 : status === Number(exp)
          if (!ok) {
            stepStatus = 'FAILED'
            detail = `Mã HTTP thực tế ${status} không khớp kỳ vọng ${exp}`
          } else {
            detail = `HTTP ${status} khớp kỳ vọng ${exp}`
          }
        } else if (step.kind === 'assert_no_http_5xx') {
          const fiveXx = collector.peekExchanges().filter(e => e.status >= 500)
          if (fiveXx.length > 0) {
            stepStatus = 'FAILED'
            detail = `Phát hiện ${fiveXx.length} request lỗi HTTP 5xx (ví dụ ${fiveXx[0].url})`
          } else {
            detail = 'Không có request HTTP 5xx'
          }
        } else if (step.kind === 'assert_access_denied') {
          const curUrl = page.url().toLowerCase()
          const bodyText = await page.evaluate(() => (document.body?.innerText || '').toLowerCase()).catch(() => '')
          const denied = (
            mainStatus === 401 || mainStatus === 403
            || curUrl.includes('login') || curUrl.includes('signin') || curUrl.includes('unauthorized') || curUrl.includes('403')
            || /forbidden|unauthorized|access denied|không có quyền|truy cập bị từ chối/.test(bodyText)
          )
          if (!denied) {
            stepStatus = 'FAILED'
            detail = `Cảnh báo RBAC: vai trò '${roleKey}' vẫn truy cập được tài nguyên bảo vệ (HTTP ${mainStatus}, URL ${page.url()})`
            interactionDefects.push({
              ruleId: 'SEC_RBAC_BYPASS_SUSPECT',
              selector: page.url(),
              detail,
            })
          } else {
            detail = `Phân quyền chặn truy cập trái phép đúng chuẩn (HTTP ${mainStatus})`
          }
        }
      } catch (err) {
        stepStatus = 'FAILED'
        detail = String(err?.message || err).slice(0, 220)
      }

      if (stepStatus === 'FAILED' && ['goto', 'fill', 'click', 'select', 'press'].includes(step.kind)) {
        priorActionFailed = true
      }

      const shot = await takeShot(page)
      if (shot) lastScreenshot = shot
      const stepObj = {
        stepNumber: stepNum,
        action: step.label || `${step.kind} ${step.selector || step.url || ''}`.trim(),
        status: stepStatus,
        durationMs: Date.now() - sStart,
        detail,
        screenshot: shot,
        highlightBox,
        currentUrl: page.url(),
      }
      stepLogs.push(stepObj)
      if (onStep) onStep(stepObj)
    }

    const fallbackDom = {
      url: page.url(), title: '', headings: [], excerpt: '', domMetrics: {}, rawHtml: '',
    }
    const dom = await withTimeout(inspectDom(page).catch(() => fallbackDom), 4000, fallbackDom)
    const net = await collector.flush()

    return {
      ok: true,
      status: mainStatus || 200,
      latencyMs: Date.now() - caseStart,
      finalUrl: dom.url || page.url(),
      screenshot: lastScreenshot,
      stepLogs,
      interactionDefects,
      dom,
      ...net,
    }
  } finally {
    await withTimeout(context.close().catch(() => {}), 3000)
  }
}

async function bootstrapRoleSessions(browser, authProfiles, allowedHosts) {
  const roleStates = {}
  for (const profile of authProfiles || []) {
    const roleName = String(profile?.roleName || '').trim().toLowerCase()
    if (!roleName || roleName === 'guest' || !profile.username || !profile.password) continue
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 760 }, ignoreHTTPSErrors: true })
    const page = await ctx.newPage()
    try {
      await page.route('**/*', route => {
        const req = route.request()
        const reqUrl = req.url()
        if (reqUrl.startsWith('data:') || reqUrl.startsWith('blob:') || isAllowedUrl(reqUrl, allowedHosts, req.resourceType())) {
          route.continue()
        } else {
          route.abort('blockedbyclient')
        }
      })
      if (profile.loginUrl) {
        await page.goto(profile.loginUrl, { waitUntil: 'domcontentloaded', timeout: 12000 })
        await page.waitForLoadState('networkidle', { timeout: 2000 }).catch(() => {})
      }
      const userLoc = profile.usernameSelector
        ? page.locator(profile.usernameSelector).first()
        : page.locator('input[type="email"], input[name*="email" i], input[name*="user" i], input[type="text"]').first()
      const passLoc = profile.passwordSelector
        ? page.locator(profile.passwordSelector).first()
        : page.locator('input[type="password"]').first()
      if (await userLoc.count() > 0 && await passLoc.count() > 0) {
        await userLoc.fill(String(profile.username))
        await passLoc.fill(String(profile.password))
        const submitLoc = profile.submitSelector
          ? page.locator(profile.submitSelector).first()
          : page.locator('button[type="submit"], input[type="submit"], button:has-text("Đăng nhập"), button:has-text("Login"), button:has-text("Sign in")').first()
        if (await submitLoc.count() > 0) {
          await submitLoc.click({ timeout: 4000 }).catch(() => {})
        } else {
          await passLoc.press('Enter').catch(() => {})
        }
        await page.waitForTimeout(1000)
        await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {})
      }
      roleStates[roleName] = await ctx.storageState()
    } catch {
      // Keep role empty on bootstrap error so RBAC tests report failure truthfully
    } finally {
      await ctx.close().catch(() => {})
    }
  }
  return roleStates
}

async function runSession(cmd) {
  const { chromium } = await loadPlaywright()
  const executablePath = findChromeExecutable()
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
  })

  try {
    if (cmd.action === 'observe') {
      const context = await browser.newContext({ viewport: { width: 1280, height: 760 }, ignoreHTTPSErrors: true })
      const page = await context.newPage()
      const collector = await attachCollectors(page, cmd.allowedHosts || [])
      let mainStatus = 0
      const started = Date.now()
      try {
        const resp = await page.goto(cmd.url, { waitUntil: 'domcontentloaded', timeout: 15000 })
        mainStatus = resp ? resp.status() : 0
        await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {})
      } catch (err) {
        emit({ ok: false, error: String(err?.message || err) })
        await context.close()
        return
      }
      const dom = await inspectDom(page)
      const screenshot = await takeShot(page)
      const net = await collector.flush()
      await context.close()
      emit({
        ok: true,
        status: mainStatus,
        latencyMs: Date.now() - started,
        screenshot,
        dom,
        ...net,
      })
      return
    }

    if (cmd.action === 'crawl') {
      const maxPages = Math.max(1, Math.min(18, Number(cmd.maxPages || 12)))
      const context = await browser.newContext({ viewport: { width: 1280, height: 760 }, ignoreHTTPSErrors: true })
      const page = await context.newPage()
      const collector = await attachCollectors(page, cmd.allowedHosts || [])
      const rootOrigin = new URL(cmd.url).origin
      const queue = [{ url: cmd.url, depth: 0 }]
      const visited = new Set([normalizeRouteKey(cmd.url)])
      const visitedFinal = new Set()
      const pages = []
      let rootScreenshot = ''
      let rootDom = null
      let rootStatus = 200

      try {
        while (queue.length > 0 && pages.length < maxPages) {
          const item = queue.shift()
          const started = Date.now()
          let status = 0
          try {
            const resp = await page.goto(item.url, { waitUntil: 'domcontentloaded', timeout: 12000 })
            status = resp ? resp.status() : 0
            await page.waitForLoadState('networkidle', { timeout: 1800 }).catch(() => {})
          } catch (err) {
            if (item.depth === 0) {
              emit({ ok: false, error: String(err?.message || err) })
              await context.close()
              return
            }
            continue
          }
          const dom = await inspectDom(page)
          const finalUrl = dom.url || page.url()
          const finalKey = normalizeRouteKey(finalUrl)
          if (item.depth > 0 && visitedFinal.has(finalKey)) {
            await collector.flush()
            continue
          }
          visitedFinal.add(finalKey)
          visited.add(finalKey)
          if (item.depth === 0) {
            rootDom = dom
            rootStatus = status
            rootScreenshot = await takeShot(page)
          }
          const net = await collector.flush()
          const finalPath = (() => { try { return new URL(finalUrl).pathname || '/' } catch { return '/' } })()
          const redirectedToLogin = /login|signin|auth/.test(finalPath.toLowerCase()) && !/login|signin|auth/.test(item.url.toLowerCase())
          pages.push({
            url: item.url,
            finalUrl,
            path: finalPath,
            depth: item.depth,
            status,
            latencyMs: Date.now() - started,
            title: dom.title,
            headings: dom.headings,
            hasPasswordInput: dom.hasPasswordInput,
            authGateDetected: status === 401 || status === 403 || redirectedToLogin || dom.hasPasswordInput,
            forms: dom.forms,
            buttons: dom.buttons,
            searchInputs: dom.searchInputs,
            standaloneInputs: dom.standaloneInputs || [],
            checkboxes: dom.checkboxes || [],
            links: (dom.links || []).slice(0, 12),
            linksCount: dom.links.length,
            exchanges: net.exchanges,
            consoleErrors: net.consoleErrors,
            pageErrors: net.pageErrors,
            failedRequests: net.failedRequests,
          })

          if (item.depth < 2) {
            for (const lnk of dom.links) {
              if (!lnk.resolvedHref.startsWith(rootOrigin)) continue
              const clean = lnk.resolvedHref.split('#')[0]
              const key = normalizeRouteKey(clean)
              if (!visited.has(key) && queue.length + pages.length < maxPages * 2) {
                visited.add(key)
                queue.push({ url: clean, depth: item.depth + 1 })
              }
            }
          }
        }
      } finally {
        await context.close().catch(() => {})
      }

      emit({
        ok: true,
        status: rootStatus,
        rootScreenshot,
        rootDom,
        pages,
      })
      return
    }

    if (cmd.action === 'execute_case') {
      const result = await executeCaseInBrowser(
        browser,
        { steps: cmd.steps || [], role: cmd.role || 'guest' },
        cmd.allowedHosts || [],
        {},
        stepObj => emit({ event: 'step', step: stepObj }),
      )
      emit({ event: 'done', ...result })
      return
    }

    if (cmd.action === 'run_batch') {
      const cases = cmd.cases || []
      const concurrency = Math.max(1, Math.min(4, Number(cmd.concurrency || 3)))
      const roleStates = await bootstrapRoleSessions(browser, cmd.authProfiles || [], cmd.allowedHosts || [])
      let cursor = 0

      async function worker() {
        while (cursor < cases.length) {
          const idx = cursor++
          const tc = cases[idx]
          emit({ event: 'case_started', caseId: tc.id })
          const fallbackTimeoutResult = {
            ok: false,
            status: 0,
            latencyMs: 55000,
            finalUrl: tc.targetUrl || '',
            screenshot: '',
            stepLogs: [{
              stepNumber: 1,
              action: tc.name || 'Browser execution',
              status: 'FAILED',
              durationMs: 55000,
              detail: 'Phiên duyệt trình duyệt vượt quá giới hạn 55 giây cho kịch bản này.',
              screenshot: '',
              highlightBox: null,
              currentUrl: tc.targetUrl || '',
            }],
            interactionDefects: [],
            dom: { url: tc.targetUrl || '', title: '', headings: [], excerpt: '', domMetrics: {}, rawHtml: '' },
            exchanges: [],
            consoleErrors: [],
            pageErrors: [],
            failedRequests: [],
            requestCounts: {},
          }
          const result = await withTimeout(
            executeCaseInBrowser(
              browser,
              tc,
              cmd.allowedHosts || [],
              roleStates,
              stepObj => emit({ event: 'step', caseId: tc.id, step: stepObj }),
            ).catch(() => fallbackTimeoutResult),
            55000,
            fallbackTimeoutResult,
          )
          emit({ event: 'case_done', caseId: tc.id, result })
        }
      }

      const workers = Array.from({ length: Math.min(concurrency, Math.max(1, cases.length)) }, () => worker())
      await Promise.all(workers)
      emit({ event: 'batch_done', ok: true, total: cases.length })
    }
  } finally {
    await browser.close()
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', async line => {
  if (!line.trim()) return
  try {
    const cmd = JSON.parse(line)
    await runSession(cmd)
  } catch (err) {
    emit({ ok: false, error: String(err?.message || err) })
  } finally {
    process.exit(0)
  }
})
