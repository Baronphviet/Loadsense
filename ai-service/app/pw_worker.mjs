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

// Double-rAF + short DOM quiet check (inspired by vostride/agent-qa packages/web/src/page/settle.ts)
async function settleFrames(page, maxWaitMs = 900) {
  const bound = Math.max(150, Math.min(2500, Number(maxWaitMs || 900)))
  await withTimeout(
    page.evaluate(timeoutMs => new Promise(resolve => {
      const done = () => resolve('settled')
      const hardTimer = setTimeout(done, timeoutMs)
      let quietTimer = null
      let observer = null
      const finish = () => {
        clearTimeout(hardTimer)
        if (quietTimer) clearTimeout(quietTimer)
        if (observer) observer.disconnect()
        requestAnimationFrame(() => requestAnimationFrame(done))
      }
      if (typeof MutationObserver === 'function' && document.body) {
        quietTimer = setTimeout(finish, 120)
        observer = new MutationObserver(() => {
          if (quietTimer) clearTimeout(quietTimer)
          quietTimer = setTimeout(finish, 120)
        })
        observer.observe(document.body, { childList: true, subtree: true, attributes: true })
      } else {
        requestAnimationFrame(() => requestAnimationFrame(() => {
          clearTimeout(hardTimer)
          done()
        }))
      }
    }), bound).catch(() => 'timeout'),
    bound + 250,
    'timeout',
  )
}

// Fill-verify separator tolerance & verifier (exact port of vostride/agent-qa compound/fill-verify.ts)
const FILL_SEPARATORS = new Set([' ', '\u00a0', '\u202f', '\u2009', '-', '(', ')', '[', ']', '{', '}', '.', '/'])
const FILL_SPACES = new Set([' ', '\u00a0', '\u202f', '\u2009'])

function insertedSeparatorsOnly(expected, actual) {
  const typed = Array.from(String(expected ?? ''))
  const read = Array.from(String(actual ?? ''))
  const inserted = new Array(read.length).fill(false)
  let ti = 0
  for (let ri = 0; ri < read.length; ri++) {
    if (ti < typed.length && read[ri] === typed[ti]) {
      ti++
    } else if (FILL_SEPARATORS.has(read[ri])) {
      inserted[ri] = true
    } else {
      return false
    }
  }
  if (ti !== typed.length) return false
  // An inserted space must stand alone (not widen or merge an existing whitespace run)
  for (let ri = 0; ri < read.length; ri++) {
    if (!inserted[ri] || !FILL_SPACES.has(read[ri])) continue
    if (ri > 0 && FILL_SPACES.has(read[ri - 1])) return false
    if (ri + 1 < read.length && FILL_SPACES.has(read[ri + 1])) return false
  }
  return true
}

function compareFillValues(expected, actual, secure = false) {
  const exp = String(expected ?? '')
  if (secure) {
    if (actual === undefined || actual === null) {
      return { ok: true, verdict: 'unverified_secure', meta: { expected: `<len:${exp.length}>`, actual: '<unread>' } }
    }
    const actStr = String(actual)
    if (actStr.length > 0 || exp === '') {
      return { ok: true, verdict: 'unverified_secure', meta: { expected: `<len:${exp.length}>`, actual: `<len:${actStr.length}>` } }
    }
    return { ok: false, verdict: 'mismatch', meta: { expected: `<len:${exp.length}>`, actual: '<len:0>' } }
  }
  if (actual === undefined || actual === null) {
    return { ok: true, verdict: 'unverified', meta: { expected: exp, actual: '' } }
  }
  const actStr = String(actual)
  if (actStr === exp) return { ok: true, verdict: 'exact', meta: { expected: exp, actual: actStr } }
  if (exp !== '' && insertedSeparatorsOnly(exp, actStr)) {
    return { ok: true, verdict: 'normalized', meta: { expected: exp, actual: actStr } }
  }
  return { ok: false, verdict: 'mismatch', meta: { expected: exp, actual: actStr } }
}

async function readBackFieldValue(loc) {
  try {
    return await loc.inputValue({ timeout: 1500 })
  } catch {
    try {
      const ce = await loc.getAttribute('contenteditable', { timeout: 800 }).catch(() => null)
      if (ce !== null && ce !== 'false') {
        return await loc.textContent({ timeout: 1500 })
      }
    } catch {
      // ignore
    }
    return undefined
  }
}

async function verifyFillAndRecover(loc, expected, { secure = false } = {}) {
  const firstActual = await readBackFieldValue(loc)
  const firstCheck = compareFillValues(expected, firstActual, secure)
  if (firstCheck.ok) return { ...firstCheck, recovered: false }

  // Retry once via real keyboard events (fixes React/Vue controlled inputs that swallow raw fill)
  try {
    await loc.click({ timeout: 2500 }).catch(() => {})
    await loc.press('ControlOrMeta+a', { timeout: 1500 }).catch(() => {})
    await loc.press('Backspace', { timeout: 1500 }).catch(() => {})
    if (String(expected ?? '').length > 0) {
      await loc.pressSequentially(String(expected), { delay: 18, timeout: 8000 })
    }
    const secondActual = await readBackFieldValue(loc)
    const secondCheck = compareFillValues(expected, secondActual, secure)
    return { ...secondCheck, recovered: secondCheck.ok }
  } catch {
    return { ...firstCheck, recovered: false }
  }
}

async function observeAriaState(page) {
  let ariaSnapshot = ''
  try {
    ariaSnapshot = await page.locator(':root').ariaSnapshot({ timeout: 5000 })
  } catch (err) {
    if (err && err.name === 'TimeoutError') {
      try {
        ariaSnapshot = await page.locator(':root').ariaSnapshot({ timeout: 12000 })
      } catch {
        ariaSnapshot = ''
      }
    }
  }
  const elements = await withTimeout(
    page.evaluate(() => {
      // Clear stale per-observation ref markers
      for (const old of document.querySelectorAll('[data-ls-ref]')) {
        old.removeAttribute('data-ls-ref')
      }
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
      const inferRole = el => {
        const explicit = (el.getAttribute('role') || '').trim().toLowerCase()
        if (explicit) return explicit
        const tag = el.tagName.toLowerCase()
        const type = (el.getAttribute('type') || '').trim().toLowerCase()
        if (tag === 'a' && el.hasAttribute('href')) return 'link'
        if (tag === 'button') return 'button'
        if (tag === 'select') return 'combobox'
        if (tag === 'textarea') return 'textbox'
        if (tag === 'input') {
          if (type === 'submit' || type === 'button' || type === 'reset') return 'button'
          if (type === 'checkbox') return 'checkbox'
          if (type === 'radio') return 'radio'
          if (type === 'search') return 'searchbox'
          return 'textbox'
        }
        if (el.isContentEditable) return 'textbox'
        return tag
      }
      const getLabelText = el => {
        const aria = (el.getAttribute('aria-label') || '').trim()
        if (aria) return aria
        const labelledBy = (el.getAttribute('aria-labelledby') || '').trim()
        if (labelledBy) {
          const parts = labelledBy.split(/\s+/).map(id => (document.getElementById(id)?.innerText || '').trim()).filter(Boolean)
          if (parts.length) return parts.join(' ')
        }
        if (el.id) {
          const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`)
          if (lbl && (lbl.innerText || '').trim()) return lbl.innerText.trim()
        }
        const wrapLbl = el.closest('label')
        if (wrapLbl && (wrapLbl.innerText || '').trim()) return wrapLbl.innerText.trim()
        return ''
      }
      const getAncestorText = el => {
        const container = el.closest('form, [role="dialog"], [role="row"], tr, li, article, section, header, nav, main, [data-testid]')
        if (!container || container === document.body) return ''
        return (container.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 140)
      }
      const safeCssHint = el => {
        const tag = el.tagName.toLowerCase()
        const testId = el.getAttribute('data-testid')
        if (testId) return `[data-testid="${testId}"]`
        const id = el.id || ''
        if (id && !/^:r|_r_|base-ui-/i.test(id)) return `#${CSS.escape(id)}`
        const name = el.getAttribute('name') || ''
        if (name) return `${tag}[name="${name.replace(/"/g, '\\"')}"]`
        const ph = el.getAttribute('placeholder') || ''
        if (ph) return `${tag}[placeholder="${ph.replace(/"/g, '\\"')}"]`
        if (tag === 'a' && el.getAttribute('href')) {
          return `a[href="${(el.getAttribute('href') || '').replace(/"/g, '\\"')}"]`
        }
        return ''
      }

      const selector = 'a[href], button, [role="button"], input, textarea, select, [contenteditable="true"], [role="textbox"], [role="searchbox"], [role="combobox"], [role="checkbox"], [role="radio"], [role="tab"], [role="menuitem"], [role="link"]'
      const rawEls = Array.from(document.querySelectorAll(selector))
      const results = []
      let refIdx = 0
      for (const el of rawEls) {
        if (results.length >= 120) break
        if (!isTrulyVisible(el)) continue
        const tag = el.tagName.toLowerCase()
        const type = (el.getAttribute('type') || '').toLowerCase()
        if (tag === 'input' && type === 'hidden') continue
        refIdx += 1
        const ref = `e${refIdx}`
        el.setAttribute('data-ls-ref', ref)
        const label = getLabelText(el).slice(0, 100)
        const placeholder = (el.getAttribute('placeholder') || '').trim().slice(0, 100)
        const text = (
          el.innerText
          || el.getAttribute('value')
          || el.getAttribute('title')
          || ''
        ).replace(/\s+/g, ' ').trim().slice(0, 100)
        const name = (label || text || placeholder || '').slice(0, 100)
        const rect = el.getBoundingClientRect()
        const isPassword = type === 'password'
        let value = ''
        if (tag === 'input' || tag === 'textarea' || tag === 'select') {
          const rawVal = String(el.value ?? '')
          value = isPassword ? (rawVal ? `<len:${rawVal.length}>` : '') : rawVal.slice(0, 80)
        }
        results.push({
          ref,
          tag,
          role: inferRole(el),
          name,
          label,
          placeholder,
          type,
          value,
          checked: Boolean(el.checked),
          disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
          testId: el.getAttribute('data-testid') || '',
          ancestorText: getAncestorText(el),
          cssHint: safeCssHint(el),
          box: {
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          },
          visible: true,
        })
      }
      return results
    }).catch(() => []),
    4000,
    [],
  )
  return {
    ariaSnapshot: String(ariaSnapshot || '').slice(0, 12000),
    elements: Array.isArray(elements) ? elements : [],
  }
}

const ROLE_GROUPS = {
  button: new Set(['button', 'submit', 'menuitem', 'tab']),
  link: new Set(['link', 'a']),
  textbox: new Set(['textbox', 'searchbox', 'input', 'textarea', 'combobox']),
  searchbox: new Set(['searchbox', 'textbox', 'input']),
  combobox: new Set(['combobox', 'select', 'listbox']),
  checkbox: new Set(['checkbox', 'switch']),
  radio: new Set(['radio']),
}

function normMatchText(s) {
  return String(s || '').toLowerCase().replace(/\s+/g, ' ').trim()
}

function roleCompatible(wantRole, gotRole) {
  const w = normMatchText(wantRole)
  const g = normMatchText(gotRole)
  if (!w) return true
  if (w === g) return true
  const grp = ROLE_GROUPS[w]
  return Boolean(grp && grp.has(g))
}

function strictMatchDescriptor(descriptor, elements) {
  const list = Array.isArray(elements) ? elements : []
  const d = descriptor || {}
  const wantTestId = normMatchText(d.testId)
  const wantRole = normMatchText(d.role)
  const wantName = normMatchText(d.name || d.label)
  const wantPlaceholder = normMatchText(d.placeholder)
  const wantAncestor = normMatchText(d.ancestorText)

  if (wantTestId) {
    const byTid = list.filter(el => normMatchText(el.testId) === wantTestId)
    if (byTid.length === 1) return { kind: 'resolved', element: byTid[0], reason: 'exact-testid' }
    if (byTid.length > 1) return { kind: 'ambiguous', candidates: byTid.slice(0, 6) }
  }

  const hasSemanticCriteria = Boolean(wantRole || wantName || wantPlaceholder)
  if (!hasSemanticCriteria) return { kind: 'no-match', candidates: [] }

  const roleFiltered = wantRole ? list.filter(el => roleCompatible(wantRole, el.role)) : list
  let matches = []

  if (wantName) {
    matches = roleFiltered.filter(el =>
      normMatchText(el.name) === wantName
      || normMatchText(el.label) === wantName
      || normMatchText(el.placeholder) === wantName,
    )
    if (matches.length === 0) {
      matches = roleFiltered.filter(el => {
        const hay = `${normMatchText(el.name)} ${normMatchText(el.label)} ${normMatchText(el.placeholder)}`
        return hay.includes(wantName)
      })
    }
  } else if (wantPlaceholder) {
    matches = roleFiltered.filter(el => normMatchText(el.placeholder) === wantPlaceholder)
    if (matches.length === 0) {
      matches = roleFiltered.filter(el => normMatchText(el.placeholder).includes(wantPlaceholder))
    }
  } else {
    matches = roleFiltered
  }

  if (matches.length > 1 && wantAncestor) {
    const narrowed = matches.filter(el => normMatchText(el.ancestorText).includes(wantAncestor))
    if (narrowed.length > 0) matches = narrowed
  }

  if (matches.length === 1) return { kind: 'resolved', element: matches[0], reason: 'semantic-unique' }
  if (matches.length > 1) return { kind: 'ambiguous', candidates: matches.slice(0, 6) }
  return { kind: 'no-match', candidates: [] }
}

async function resolveTargetWithLadder(page, step, elements = null) {
  // Rung 1: exact per-observation ref (zero ambiguity)
  if (step.ref) {
    const refLoc = page.locator(`[data-ls-ref="${String(step.ref).replace(/"/g, '')}"]`)
    const count = await refLoc.count().catch(() => 0)
    if (count === 1 && await refLoc.first().isVisible().catch(() => false)) {
      return { ok: true, rung: 'ref', ref: String(step.ref), locator: refLoc.first(), candidates: [] }
    }
  }

  // Rung 2: semantic descriptor strict match (never blindly picks .first() on ambiguity!)
  if (step.descriptor && typeof step.descriptor === 'object') {
    const obsElements = Array.isArray(elements) ? elements : (await observeAriaState(page)).elements
    const match = strictMatchDescriptor(step.descriptor, obsElements)
    if (match.kind === 'resolved') {
      const refLoc = page.locator(`[data-ls-ref="${match.element.ref}"]`).first()
      return { ok: true, rung: 'semantic-descriptor', ref: match.element.ref, locator: refLoc, element: match.element, candidates: [] }
    }
    if (match.kind === 'ambiguous') {
      return { ok: false, kind: 'AMBIGUOUS', rung: 'semantic-descriptor', ref: null, locator: null, candidates: match.candidates }
    }
    // Check cssHint only if it matches EXACTLY 1 visible element
    const cssHint = step.descriptor.cssHint || step.selector
    if (cssHint) {
      try {
        const hintLoc = page.locator(cssHint)
        const cnt = Math.min(10, await hintLoc.count())
        const visIndices = []
        for (let i = 0; i < cnt; i++) {
          if (await hintLoc.nth(i).isVisible().catch(() => false)) visIndices.push(i)
        }
        if (visIndices.length === 1) {
          return { ok: true, rung: 'descriptor-css-hint', ref: null, locator: hintLoc.nth(visIndices[0]), candidates: [] }
        }
        if (visIndices.length > 1) {
          return { ok: false, kind: 'AMBIGUOUS', rung: 'descriptor-css-hint', ref: null, locator: null, candidates: [] }
        }
      } catch {
        // invalid CSS hint -> NOT_FOUND
      }
    }
    return { ok: false, kind: 'NOT_FOUND', rung: 'semantic-descriptor', ref: null, locator: null, candidates: [] }
  }

  // Rung 3: legacy CSS/fallbackText compatibility for existing stored test cases
  const legacyLoc = await resolveLocator(page, step)
  const legacyCount = await legacyLoc.count().catch(() => 0)
  if (legacyCount <= 0) {
    return { ok: false, kind: 'NOT_FOUND', rung: 'legacy-css', ref: null, locator: null, candidates: [] }
  }
  return { ok: true, rung: 'legacy-css', ref: null, locator: legacyLoc, candidates: [] }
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
    pushExternalExchange(ex) {
      if (ex && exchanges.length < 240) exchanges.push(ex)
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

    const isUniqueCss = sel => {
      if (!sel) return false
      try {
        return document.querySelectorAll(sel).length === 1
      } catch {
        return false
      }
    }
    const buttons = Array.from(document.querySelectorAll('button, [role="button"], input[type="submit"], input[type="button"]'))
      .map((b, idx) => {
        const visible = isTrulyVisible(b)
        const text = (b.innerText || b.getAttribute('value') || b.getAttribute('aria-label') || '').trim().slice(0, 80)
        const testId = b.getAttribute('data-testid') || ''
        const tag = b.tagName.toLowerCase()
        let selector = ''
        if (testId && isUniqueCss(`[data-testid="${testId}"]`)) selector = `[data-testid="${testId}"]`
        else if (b.id && !/^:r|_r_|base-ui-/i.test(b.id) && isUniqueCss(`#${CSS.escape(b.id)}`)) selector = `#${CSS.escape(b.id)}`
        else if (b.name && isUniqueCss(`${tag}[name="${b.name.replace(/"/g, '\\"')}"]`)) selector = `${tag}[name="${b.name.replace(/"/g, '\\"')}"]`
        else if (b.getAttribute('aria-label') && isUniqueCss(`${tag}[aria-label="${b.getAttribute('aria-label').replace(/"/g, '\\"')}"]`)) {
          selector = `${tag}[aria-label="${b.getAttribute('aria-label').replace(/"/g, '\\"')}"]`
        }
        const descriptor = {
          role: b.getAttribute('role') || 'button',
          name: text,
          ...(testId ? { testId } : {}),
          ...(selector ? { cssHint: selector } : {}),
        }
        return { index: idx, text, type: b.getAttribute('type') || '', visible, selector, descriptor }
      })
      .filter(b => b.visible)
      .slice(0, 25)

    const forms = Array.from(document.querySelectorAll('form')).map((f, fIdx) => {
      const inputs = Array.from(f.querySelectorAll('input, textarea, select')).map((inp, iIdx) => {
        const tagName = inp.tagName.toLowerCase()
        const type = (inp.getAttribute('type') || tagName).toLowerCase()
        let selector = ''
        if (inp.getAttribute('data-testid')) selector = `[data-testid="${inp.getAttribute('data-testid')}"]`
        else if (inp.id) selector = `#${CSS.escape(inp.id)}`
        else if (inp.name) selector = `[name="${inp.name}"]`
        else selector = `form:nth-of-type(${fIdx + 1}) ${tagName}:nth-of-type(${iIdx + 1})`
        let associatedLabel = inp.getAttribute('aria-label') || ''
        if (!associatedLabel && inp.id) {
          const lbl = document.querySelector(`label[for="${CSS.escape(inp.id)}"]`)
          if (lbl) associatedLabel = (lbl.innerText || lbl.textContent || '').trim()
        }
        if (!associatedLabel && inp.labels && inp.labels.length > 0) {
          associatedLabel = (inp.labels[0].innerText || inp.labels[0].textContent || '').trim()
        }
        const options = tagName === 'select'
          ? Array.from(inp.options || []).filter(o => o.value && !o.disabled).slice(0, 8).map(o => ({ value: o.value, text: (o.textContent || '').trim().slice(0, 80) }))
          : undefined
        return {
          selector,
          tagName,
          name: inp.getAttribute('name') || '',
          type,
          placeholder: inp.getAttribute('placeholder') || '',
          label: associatedLabel.slice(0, 120),
          required: inp.hasAttribute('required'),
          ...(inp.getAttribute('minlength') ? { minLength: Number(inp.getAttribute('minlength')) } : {}),
          ...(inp.getAttribute('maxlength') ? { maxLength: Number(inp.getAttribute('maxlength')) } : {}),
          ...(inp.getAttribute('pattern') ? { pattern: inp.getAttribute('pattern') } : {}),
          ...(options && options.length ? { options } : {}),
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
    const bodyTextLow = (document.body?.innerText || '').toLowerCase()
    const signupLinks = Array.from(document.querySelectorAll('a[href], button, [role="button"]'))
      .filter(el => isTrulyVisible(el))
      .map(el => ({
        text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 80),
        href: el.tagName.toLowerCase() === 'a' ? (el.href || el.getAttribute('href') || '') : '',
      }))
      .filter(item => /sign\s*up|register|create\s*account|đăng\s*ký|tạo\s*tài\s*khoản/i.test(item.text + ' ' + item.href))
      .slice(0, 5)
    const loginWallHint = hasPasswordInput && (
      /sign\s*in|log\s*in|đăng\s*nhập|mật\s*khẩu|password/i.test(bodyTextLow)
      || /login|signin|sign-in|auth/i.test(location.pathname)
    )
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
      loginWallHint,
      signupLinks,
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
        } else {
          stepStatus = 'FAILED'
          detail = `Loại bước không được hỗ trợ: ${String(step.kind || '')}`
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

    const { ariaSnapshot, elements } = await observeAriaState(page)
    return {
      ok: true,
      status: mainStatus || 200,
      latencyMs: Date.now() - caseStart,
      finalUrl: dom.url || page.url(),
      screenshot: lastScreenshot,
      stepLogs,
      interactionDefects,
      dom: { ...dom, ariaSnapshot, elements },
      ...net,
    }
  } finally {
    await withTimeout(context.close().catch(() => {}), 3000)
  }
}

async function bootstrapRoleSessions(browser, authProfiles, allowedHosts, baseUrl) {
  const roleStates = {}
  const failedRoles = []
  const failedRoleReasons = {}
  for (const profile of authProfiles || []) {
    const roleName = String(profile?.roleName || '').trim().toLowerCase()
    if (!roleName || roleName === 'guest' || !profile.username || !profile.password) continue
    let appOrigin
    try {
      const target = new URL(baseUrl)
      if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) throw new Error('invalid target')
      appOrigin = target.origin
    } catch {
      failedRoles.push(roleName)
      failedRoleReasons[roleName] = 'URL ứng dụng chưa hợp lệ để đăng nhập.'
      continue
    }
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 760 }, ignoreHTTPSErrors: true })
    const page = await ctx.newPage()
    const authResponses = []
    let loginStage = 'navigation'
    try {
      await page.route('**/*', route => {
        const req = route.request()
        const reqUrl = req.url()
        const sameOrigin = (() => { try { return new URL(reqUrl).origin === appOrigin } catch { return false } })()
        if ((req.isNavigationRequest() || !['GET', 'HEAD'].includes(req.method())) && !sameOrigin) {
          route.abort('blockedbyclient')
        } else if (reqUrl.startsWith('data:') || reqUrl.startsWith('blob:') || (sameOrigin && isAllowedUrl(reqUrl, allowedHosts, req.resourceType()))) {
          route.continue()
        } else {
          route.abort('blockedbyclient')
        }
      })
      page.on('response', res => {
        const req = res.request()
        const rType = req.resourceType()
        if (rType === 'xhr' || rType === 'fetch' || /login|signin|auth/i.test(res.url())) {
          authResponses.push({ url: res.url(), method: req.method(), status: res.status() })
        }
      })
      const beforeCookies = await ctx.cookies().catch(() => [])
      const initialLoginUrl = profile.loginUrl ? new URL(profile.loginUrl, baseUrl) : new URL(baseUrl)
      if (initialLoginUrl.origin !== appOrigin || initialLoginUrl.username || initialLoginUrl.password) throw new Error('login URL origin is not allowed')
      await page.goto(initialLoginUrl.href, { waitUntil: 'domcontentloaded', timeout: 12000 })
      if (await page.locator('input[type="password"]:visible').count() === 0) {
        const loginLinks = page.locator('a[href*="login" i], a[href*="signin" i], a[href*="sign-in" i]')
          .or(page.locator('a[href]').filter({ hasText: /login|sign in|đăng nhập|dang nhap/i }))
        const candidate = loginLinks.first()
        if (await candidate.count() > 0) {
          const href = await candidate.getAttribute('href')
          const dest = new URL(href, page.url())
          if (dest.origin === appOrigin) {
            await page.goto(dest.href, { waitUntil: 'domcontentloaded', timeout: 12000 })
            await page.waitForLoadState('domcontentloaded').catch(() => {})
          }
        }
      }
      if (await page.locator('input[type="password"]').count() === 0 && profile.loginUrl) {
        const legacy = new URL(profile.loginUrl, baseUrl)
        if (legacy.origin === appOrigin && legacy.href !== page.url()) {
          await page.goto(legacy.href, { waitUntil: 'domcontentloaded', timeout: 12000 })
        }
      }
      loginStage = 'waiting for form'
      try {
        await page.waitForFunction(() => {
          const visible = el => { const s = getComputedStyle(el), r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden' && !el.disabled && !el.readOnly }
          const hint = el => [el.name, el.id, el.autocomplete, el.getAttribute('aria-label'), el.placeholder, ...Array.from(el.labels || []).map(l => l.innerText)].filter(Boolean).join(' ').toLowerCase()
          return Array.from(document.querySelectorAll('form')).some(f => {
            const inputs = Array.from(f.querySelectorAll('input')).filter(visible)
            return inputs.some(i => i.type === 'password') && inputs.some(i => i.type === 'email' || (i.type !== 'password' && /email|user|login|account|identifier|e-mail/.test(hint(i))))
          })
        }, { timeout: Math.min(12000, Math.max(500, Number(profile.formTimeoutMs || 8000))) })
      } catch {}
      if (await page.locator('iframe[src*="captcha" i], [class*="captcha" i], input[autocomplete="one-time-code"]').count() > 0) {
        failedRoles.push(roleName)
        failedRoleReasons[roleName] = 'Trang đăng nhập yêu cầu CAPTCHA hoặc MFA. Cần người dùng xử lý bước này.'
        continue
      }
      loginStage = 'detecting form'
      const matches = await page.evaluate(() => {
        const visible = el => { const s = getComputedStyle(el), r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden' && !el.disabled && !el.readOnly && !el.closest('[aria-hidden="true"]') }
        const hint = el => [el.name, el.id, el.autocomplete, el.getAttribute('aria-label'), el.placeholder, ...Array.from(el.labels || []).map(l => l.innerText)].filter(Boolean).join(' ').toLowerCase()
        return Array.from(document.querySelectorAll('form')).map((form, index) => {
          const allInputs = Array.from(form.querySelectorAll('input'))
          const inputs = allInputs.filter(visible)
          const pw = inputs.filter(i => i.type === 'password')
          const acct = inputs.filter(i => i.type !== 'password' && (i.type === 'email' || /email|user|login|account|identifier|e-mail/.test(hint(i))))
          return { index, passwordIndexes: pw.map(i => allInputs.indexOf(i)), accountIndexes: acct.map(i => allInputs.indexOf(i)) }
        }).filter(f => f.passwordIndexes.length && f.accountIndexes.length)
      })
      if (matches.length !== 1) {
        failedRoles.push(roleName)
        failedRoleReasons[roleName] = matches.length ? 'Có nhiều form đăng nhập phù hợp; đã dừng để tránh điền nhầm form.' : 'Không tìm thấy form đăng nhập có trường tài khoản và mật khẩu đang hiển thị, khả dụng.'
        continue
      }
      const loginForm = page.locator('form').nth(matches[0].index)
      loginStage = 'filling fields'
      if (matches[0].passwordIndexes.length !== 1 || matches[0].accountIndexes.length !== 1) {
        failedRoles.push(roleName); failedRoleReasons[roleName] = 'Form đăng nhập có nhiều trường tài khoản hoặc mật khẩu phù hợp.'; continue
      }
      const passLoc = profile.passwordSelector ? loginForm.locator(profile.passwordSelector) : loginForm.locator('input').nth(matches[0].passwordIndexes[0])
      const userLoc = profile.usernameSelector ? loginForm.locator(profile.usernameSelector) : loginForm.locator('input').nth(matches[0].accountIndexes[0])
      if (await passLoc.count() !== 1 || await userLoc.count() !== 1) {
        failedRoles.push(roleName); failedRoleReasons[roleName] = 'Selector đăng nhập không xác định duy nhất trường tài khoản và mật khẩu.'; continue
      }
      if (!(await userLoc.isVisible()) || !(await userLoc.isEnabled()) || !(await userLoc.isEditable())
        || !(await passLoc.isVisible()) || !(await passLoc.isEnabled()) || !(await passLoc.isEditable())) {
        failedRoles.push(roleName); failedRoleReasons[roleName] = 'Trường tài khoản hoặc mật khẩu không hiển thị hay không khả dụng.'; continue
      }
      const submitLoc = profile.submitSelector
        ? loginForm.locator(profile.submitSelector)
        : loginForm.locator('button[type="submit"], input[type="submit"], button:not([type]):has-text("Log in"), button:not([type]):has-text("Login"), button:not([type]):has-text("Sign in"), button:not([type]):has-text("Đăng nhập"), button:not([type]):has-text("Tiếp tục")')
      if (await submitLoc.count() !== 1) {
        failedRoles.push(roleName); failedRoleReasons[roleName] = 'Không tìm thấy đúng một nút submit trong form đăng nhập.'; continue
      }
      if (!(await submitLoc.isVisible()) || !(await submitLoc.isEnabled())) {
        failedRoles.push(roleName); failedRoleReasons[roleName] = 'Nút submit của form đăng nhập không hiển thị hoặc không khả dụng.'; continue
      }
      await userLoc.fill(String(profile.username))
      await passLoc.fill(String(profile.password))
      loginStage = 'submitting form'
      await submitLoc.click({ timeout: 4000 })
      await page.waitForTimeout(900)
      await settleFrames(page, 900)
      await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {})

      const rejectedAuthResponse = authResponses.find(
        r => (r.method === 'POST' || r.method === 'PUT') && (r.status === 401 || r.status === 403) && /login|signin|sign-in|auth|session/i.test(r.url),
      )
      const postAuthFailed = Boolean(rejectedAuthResponse) || authResponses.some(
        r => (r.method === 'POST' || r.method === 'PUT') && (r.status === 401 || r.status === 403 || r.status >= 400),
      )
      if (postAuthFailed) {
        failedRoles.push(roleName)
        failedRoleReasons[roleName] = rejectedAuthResponse
          ? `Đã submit form nhưng endpoint xác thực từ chối credential (HTTP ${rejectedAuthResponse.status}).`
          : 'API sau khi submit form trả mã lỗi HTTP 4xx/5xx.'
        continue
      }
      const curUrl = page.url()
      const stillOnLogin = (await page.locator('input[type="password"]').count()) > 0
      const afterCookies = await ctx.cookies().catch(() => [])
      const cookieChanged = afterCookies.length > beforeCookies.length || afterCookies.some(c => {
        const prev = beforeCookies.find(b => b.name === c.name)
        return !prev || prev.value !== c.value
      })
      const hasTokenStorage = await page.evaluate(() => {
        try {
          for (const storage of [localStorage, sessionStorage]) {
            for (const k of Object.keys(storage)) {
              if (/token|auth|session|jwt|user/i.test(k) && storage.getItem(k)) return true
            }
          }
        } catch {
          // ignore
        }
        return false
      }).catch(() => false)

      let explicitOk = true
      let explicitReason = ''
      if (profile.verifyUrlPattern) {
        try {
          explicitOk = new RegExp(profile.verifyUrlPattern, 'i').test(curUrl)
          if (!explicitOk) explicitReason = 'Đường dẫn sau đăng nhập không khớp quy tắc xác minh.'
        } catch {
          explicitOk = curUrl.toLowerCase().includes(String(profile.verifyUrlPattern).toLowerCase())
        }
      }
      if (explicitOk && profile.verifySelector) {
        explicitOk = await page.locator(profile.verifySelector).first().isVisible().catch(() => false)
        if (!explicitOk) explicitReason = `Không thấy phần tử verifySelector '${profile.verifySelector}' sau đăng nhập.`
      }
      if (explicitOk && profile.verifyApiPath) {
        try {
          const base = new URL(curUrl).origin
          const verifyUrl = profile.verifyApiPath.startsWith('http') ? profile.verifyApiPath : `${base}${profile.verifyApiPath}`
          const vRes = await ctx.request.get(verifyUrl, { timeout: 5000 })
          explicitOk = vRes.status() >= 200 && vRes.status() < 400
          if (!explicitOk) explicitReason = `verifyApiPath trả HTTP ${vRes.status()}.`
        } catch {
          explicitOk = false
          explicitReason = 'Không gọi được verifyApiPath sau đăng nhập.'
        }
      }

      if (!explicitOk) {
        failedRoles.push(roleName)
        failedRoleReasons[roleName] = explicitReason || 'Xác minh đăng nhập thất bại.'
      } else if (stillOnLogin && !cookieChanged && !hasTokenStorage) {
        failedRoles.push(roleName)
        failedRoleReasons[roleName] = 'Vẫn ở màn hình đăng nhập và không phát hiện cookie/token mới.'
      } else if (stillOnLogin || (!cookieChanged && !hasTokenStorage && curUrl === baseUrl)) {
        failedRoles.push(roleName)
        failedRoleReasons[roleName] = 'Đã gửi form nhưng không quan sát được dấu hiệu xác nhận đăng nhập thành công.'
      } else {
        roleStates[roleName] = await ctx.storageState()
      }
    } catch (err) {
      failedRoles.push(roleName)
      failedRoleReasons[roleName] = `Không thể xử lý form đăng nhập ở giai đoạn ${loginStage}.`
    } finally {
      await ctx.close().catch(() => {})
    }
  }
  return { roleStates, failedRoles, failedRoleReasons }
}

async function captureBrowserCheck(browser, cmd) {
  const target = new URL(cmd.url)
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
    return { ok: false }
  }

  const context = await browser.newContext({
    viewport: { width: 1280, height: 760 },
    serviceWorkers: 'block',
    acceptDownloads: false,
  })
  try {
    await context.routeWebSocket('**/*', socket => socket.close())
    await context.route('**/*', async route => {
      const request = route.request()
      if (new URL(request.url()).origin !== target.origin || !['GET', 'HEAD'].includes(request.method())) {
        await route.abort()
        return
      }
      try {
        const response = await route.fetch({ maxRedirects: 0, timeout: 8000 })
        try {
          if (response.status() >= 300 && response.status() < 400 && response.headers().location) {
            await route.abort()
          } else {
            await route.fulfill({ response })
          }
        } finally {
          await response.dispose()
        }
      } catch {
        await route.abort().catch(() => {})
      }
    })

    const page = await context.newPage()
    const response = await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 10000 })
    const httpStatus = response?.status() ?? 0
    const expected = cmd.expectedText || null
    await settleFrames(page)
    if (expected && httpStatus >= 200 && httpStatus < 300) {
      await page.waitForFunction(
        value => document.body?.innerText.includes(value),
        expected,
        { timeout: 2500 },
      ).catch(error => {
        if (error.name !== 'TimeoutError') throw error
      })
    }
    const observation = await page.evaluate(value => {
      const text = document.body?.innerText
      return {
        title: document.title.slice(0, 300),
        observedText: (text || '').slice(0, 2000),
        matched: value && typeof text === 'string' ? text.includes(value) : null,
      }
    }, expected)
    return { ok: true, httpStatus, ...observation, screenshot: await takeShot(page) }
  } finally {
    await context.close()
  }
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
    if (cmd.action === 'browser_check') {
      emit(await captureBrowserCheck(browser, cmd))
      return
    }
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

    if (cmd.action === 'exploratory_walkthrough') {
      const maxPages = Math.max(1, Math.min(12, Number(cmd.maxPages || 8)))
      const profiles = cmd.authProfiles || []
      const login = profiles.length
        ? await bootstrapRoleSessions(browser, profiles, cmd.allowedHosts || [], cmd.url)
        : { roleStates: {}, failedRoleReasons: {} }
      if (profiles.length && Object.keys(login.roleStates).length === 0) {
        emit({ ok: false, error: Object.values(login.failedRoleReasons)[0] || 'Đăng nhập thất bại.' })
        return
      }
      const storageState = Object.values(login.roleStates)[0]
      const context = await browser.newContext({ viewport: { width: 1280, height: 760 }, ignoreHTTPSErrors: true, ...(storageState ? { storageState } : {}) })
      const page = await context.newPage()
      const collector = await attachCollectors(page, cmd.allowedHosts || [])
      const rootOrigin = new URL(cmd.url).origin
      const walkthroughSteps = []
      const pages = []
      let rootScreenshot = ''
      let rootDom = null
      let rootStatus = 200
      let authWall = { detected: false, loginUrl: cmd.url, hasPasswordForm: false, signupCandidates: [] }

      try {
        let resp
        try {
          resp = await page.goto(cmd.url, { waitUntil: 'domcontentloaded', timeout: 15000 })
          rootStatus = resp ? resp.status() : 0
          await settleFrames(page, 1000)
          await page.waitForLoadState('networkidle', { timeout: 1800 }).catch(() => {})
        } catch (err) {
          emit({ ok: false, error: String(err?.message || err) })
          await context.close()
          return
        }

        rootDom = await inspectDom(page)
        const landingUrl = rootDom.url || page.url()
        const landingPath = (() => { try { return new URL(landingUrl).pathname || '/' } catch { return '/' } })()
        rootScreenshot = await takeShot(page)
        walkthroughSteps.push({
          stepNumber: 1,
          actionLabel: 'Mở trang đích ban đầu',
          url: landingUrl,
          title: rootDom.title || '',
          status: rootStatus,
          screenshot: rootScreenshot,
        })

        const redirectedToLogin = /login|signin|sign-in|auth/i.test(landingPath) && !/login|signin|sign-in|auth/i.test(cmd.url)
        const nonAuthNavLinks = (rootDom.links || []).filter(l => l.resolvedHref.startsWith(rootOrigin) && !/login|signin|sign-in|register|signup|auth/i.test(l.href || l.text || ''))
        const wallDetected = rootStatus === 401 || rootStatus === 403 || redirectedToLogin || (rootDom.loginWallHint && nonAuthNavLinks.length <= 4)
        authWall = {
          detected: Boolean(wallDetected),
          loginUrl: landingUrl,
          hasPasswordForm: Boolean(rootDom.hasPasswordInput),
          signupCandidates: rootDom.signupLinks || [],
        }

        const rootNet = await collector.flush()
        pages.push({
          url: cmd.url,
          finalUrl: landingUrl,
          path: landingPath,
          depth: 0,
          status: rootStatus,
          title: rootDom.title,
          headings: rootDom.headings,
          hasPasswordInput: rootDom.hasPasswordInput,
          authGateDetected: Boolean(wallDetected || rootDom.hasPasswordInput),
          forms: rootDom.forms,
          buttons: rootDom.buttons,
          searchInputs: rootDom.searchInputs,
          standaloneInputs: rootDom.standaloneInputs || [],
          checkboxes: rootDom.checkboxes || [],
          links: (rootDom.links || []).slice(0, 12),
          linksCount: (rootDom.links || []).length,
          exchanges: rootNet.exchanges,
          consoleErrors: rootNet.consoleErrors,
          pageErrors: rootNet.pageErrors,
          failedRequests: rootNet.failedRequests,
        })

        // Safe 1-flow walkthrough + shallow crawl for up to maxPages
        const visited = new Set([normalizeRouteKey(cmd.url), normalizeRouteKey(landingUrl)])
        const queue = []
        for (const lnk of rootDom.links || []) {
          if (!lnk.resolvedHref.startsWith(rootOrigin)) continue
          const clean = lnk.resolvedHref.split('#')[0]
          const key = normalizeRouteKey(clean)
          if (!visited.has(key) && queue.length < maxPages * 2) {
            visited.add(key)
            queue.push({ url: clean, label: lnk.text || clean, depth: 1 })
          }
        }
        while (queue.length > 0 && pages.length < maxPages) {
          const item = queue.shift()
          let st = 0
          try {
            const r = await page.goto(item.url, { waitUntil: 'domcontentloaded', timeout: 10000 })
            st = r ? r.status() : 0
            await settleFrames(page, 600)
          } catch {
            continue
          }
          const d = await inspectDom(page)
          const fUrl = d.url || page.url()
          const fPath = (() => { try { return new URL(fUrl).pathname || '/' } catch { return '/' } })()
          if (walkthroughSteps.length < 4 && st < 400) {
            walkthroughSteps.push({
              stepNumber: walkthroughSteps.length + 1,
              actionLabel: `Duyệt thử: ${String(item.label || fPath).slice(0, 48)}`,
              url: fUrl,
              title: d.title || '',
              status: st,
              screenshot: await takeShot(page),
            })
          }
          const net = await collector.flush()
          pages.push({
            url: item.url,
            finalUrl: fUrl,
            path: fPath,
            depth: item.depth,
            status: st,
            title: d.title,
            headings: d.headings,
            hasPasswordInput: d.hasPasswordInput,
            authGateDetected: st === 401 || st === 403 || d.hasPasswordInput,
            forms: d.forms,
            buttons: d.buttons,
            searchInputs: d.searchInputs,
            standaloneInputs: d.standaloneInputs || [],
            checkboxes: d.checkboxes || [],
            links: (d.links || []).slice(0, 12),
            linksCount: (d.links || []).length,
            exchanges: net.exchanges,
            consoleErrors: net.consoleErrors,
            pageErrors: net.pageErrors,
            failedRequests: net.failedRequests,
          })
        }
      } finally {
        await context.close().catch(() => {})
      }

      emit({ ok: true, status: rootStatus, rootScreenshot, rootDom, authWall, walkthroughSteps, pages })
      return
    }

    if (cmd.action === 'auto_signup') {
      const account = cmd.candidateAccount || {}
      const startUrl = cmd.signupUrl || cmd.targetUrl
      const context = await browser.newContext({ viewport: { width: 1280, height: 760 }, ignoreHTTPSErrors: true })
      const page = await context.newPage()
      const collector = await attachCollectors(page, cmd.allowedHosts || [])
      const hasCaptcha = async () => page.evaluate(() => Boolean(
        document.querySelector('iframe[src*="recaptcha" i], iframe[src*="turnstile" i], iframe[src*="hcaptcha" i], .g-recaptcha, .cf-turnstile, .h-captcha')
      )).catch(() => false)

      try {
        await page.goto(startUrl, { waitUntil: 'domcontentloaded', timeout: 15000 })
        await settleFrames(page, 800)

        if (await hasCaptcha()) {
          emit({ ok: false, status: 'BLOCKED_CAPTCHA', reason: 'Trang có CAPTCHA/Anti-bot — dừng tự động theo quy chuẩn an toàn.', screenshot: await takeShot(page) })
          return
        }

        // Navigate to signup form if currently on login screen
        const pwCount0 = await page.locator('input[type="password"]').count()
        const looksLikeLoginOnly = pwCount0 === 1 && !/đăng ký|sign\s*up|register|create account/i.test(await page.title().catch(() => ''))
        if (looksLikeLoginOnly || !/register|signup|sign-up/i.test(page.url())) {
          const signupTrigger = page.locator('a:has-text("Đăng ký"), a:has-text("Sign up"), a:has-text("Register"), a:has-text("Create account"), button:has-text("Đăng ký"), button:has-text("Sign up"), button:has-text("Register")').first()
          if (await signupTrigger.count() > 0 && await signupTrigger.isVisible().catch(() => false)) {
            await signupTrigger.click({ timeout: 4000 }).catch(() => {})
            await settleFrames(page, 900)
          }
        }

        if (await hasCaptcha()) {
          emit({ ok: false, status: 'BLOCKED_CAPTCHA', reason: 'Trang đăng ký có CAPTCHA/Anti-bot — dừng tự động theo quy chuẩn an toàn.', screenshot: await takeShot(page) })
          return
        }

        const dom = await inspectDom(page)
        const regForm = (dom.forms || []).find(f => (f.inputs || []).some(i => i.type === 'password')) || (dom.forms || [])[0]
        if (!regForm || !(regForm.inputs || []).length) {
          emit({ ok: false, status: 'NO_SIGNUP_FORM', reason: 'Không tìm thấy biểu mẫu đăng ký phù hợp trên trang.', screenshot: await takeShot(page) })
          return
        }

        let pwFilledCount = 0
        for (const inp of regForm.inputs) {
          const loc = page.locator(inp.selector).first()
          if (!(await loc.isVisible().catch(() => false))) continue
          const hint = `${inp.name} ${inp.label} ${inp.placeholder} ${inp.type}`.toLowerCase()
          if (inp.type === 'checkbox') {
            await loc.check({ timeout: 2000 }).catch(() => {})
            continue
          }
          if (inp.type === 'password' || /pass|mat\s*khau|pwd/.test(hint)) {
            await loc.fill(String(account.password || 'LsQa!Demo99')).catch(() => {})
            pwFilledCount++
          } else if (inp.type === 'email' || /email|e-mail/.test(hint)) {
            await loc.fill(String(account.email || 'ls_qa@example.com')).catch(() => {})
          } else if (/user|ten\s*dang\s*nhap|login|account/.test(hint)) {
            await loc.fill(String(account.username || 'ls_qa_user')).catch(() => {})
          } else if (/name|ho\s*ten|full/.test(hint)) {
            await loc.fill(String(account.fullName || 'LoadSense QA')).catch(() => {})
          } else if (inp.type === 'tel' || /phone|sdt|dien\s*thoai/.test(hint)) {
            await loc.fill('0912345678').catch(() => {})
          } else {
            await loc.fill(String(account.username || 'ls_qa_user')).catch(() => {})
          }
        }
        if (pwFilledCount === 0) {
          emit({ ok: false, status: 'NO_PASSWORD_FIELD', reason: 'Biểu mẫu tìm thấy không có trường mật khẩu để đăng ký.', screenshot: await takeShot(page) })
          return
        }

        const submitSel = regForm.submitSelector || 'button[type="submit"], input[type="submit"]'
        await page.locator(submitSel).first().click({ timeout: 5000 }).catch(() => {})
        await settleFrames(page, 1400)
        await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {})

        const net = await collector.flush()
        const postBody = (await page.evaluate(() => (document.body?.innerText || '').trim()).catch(() => ''))
        const postUrl = page.url()
        if (/otp|verification code|verify your email|mã xác thực|mã xác nhận/i.test(postBody)) {
          emit({ ok: false, status: 'REQUIRES_VERIFICATION', reason: 'Hệ thống yêu cầu xác thực OTP / Email sau khi đăng ký.', screenshot: await takeShot(page) })
          return
        }

        const badApi = (net.exchanges || []).find(e => ['xhr', 'fetch'].includes(e.resourceType) && e.status >= 400)
        const alertText = await page.locator('[role="alert"], .error, .alert-danger, .alert-bar.error').first().innerText().catch(() => '')
        if (badApi || (alertText && alertText.trim().length > 2 && /register|signup|sign-up/i.test(postUrl))) {
          emit({
            ok: false,
            status: 'SIGNUP_FAILED',
            reason: (alertText || '').trim() || `API đăng ký trả lỗi HTTP ${badApi?.status || '4xx/5xx'}.`,
            screenshot: await takeShot(page),
          })
          return
        }

        // If redirected to login screen, try logging in with the newly created account
        if (/login|signin|sign-in/i.test(postUrl) && (await page.locator('input[type="password"]').count()) > 0) {
          const uLoc = page.locator('input[type="email"], input[name*="email" i], input[name*="user" i], input[type="text"]').first()
          const pLoc = page.locator('input[type="password"]').first()
          await uLoc.fill(String(account.email || account.username)).catch(() => {})
          await pLoc.fill(String(account.password)).catch(() => {})
          await page.locator('button[type="submit"], input[type="submit"]').first().click({ timeout: 4000 }).catch(() => {})
          await settleFrames(page, 1200)
        }

        const finalUrl = page.url()
        const stillOnAuthForm = /login|signin|sign-in|register|signup/i.test(finalUrl) && (await page.locator('input[type="password"]').count()) > 0
        if (stillOnAuthForm) {
          emit({ ok: false, status: 'SIGNUP_OR_LOGIN_UNCONFIRMED', reason: 'Đã gửi form đăng ký nhưng chưa xác nhận được đăng nhập thành công.', screenshot: await takeShot(page) })
          return
        }

        emit({ ok: true, status: 'SUCCESS', loginUrl: startUrl, postLoginUrl: finalUrl, screenshot: await takeShot(page) })
      } catch (err) {
        emit({ ok: false, status: 'SIGNUP_ERROR', reason: String(err?.message || err).slice(0, 220), screenshot: await takeShot(page) })
      } finally {
        await context.close().catch(() => {})
      }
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
      const { roleStates } = await bootstrapRoleSessions(browser, cmd.authProfiles || [], cmd.allowedHosts || [], cmd.url)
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

function getJsonByPath(obj, pathExpr) {
  if (!pathExpr) return obj
  const parts = String(pathExpr).replace(/^\$\.?/, '').split('.').filter(Boolean)
  let cur = obj
  for (const part of parts) {
    if (cur === null || cur === undefined) return undefined
    const arrMatch = part.match(/^([^\[\]]+)\[(\d+)\]$/)
    if (arrMatch) {
      cur = cur[arrMatch[1]]
      if (Array.isArray(cur)) cur = cur[Number(arrMatch[2])]
      else return undefined
    } else if (/^\d+$/.test(part) && Array.isArray(cur)) {
      cur = cur[Number(part)]
    } else {
      cur = cur[part]
    }
  }
  return cur
}

function matchNumericComparison(actual, expectedSpec) {
  const s = String(expectedSpec ?? '').trim()
  const m = s.match(/^(>=|<=|>|<|==|=)?\s*(-?\d+(?:\.\d+)?)$/)
  if (!m) return actual === Number(s)
  const op = m[1] || '=='
  const rhs = Number(m[2])
  if (op === '>=') return actual >= rhs
  if (op === '<=') return actual <= rhs
  if (op === '>') return actual > rhs
  if (op === '<') return actual < rhs
  return actual === rhs
}

function matchStatusSpec(actualStatus, expectedSpec) {
  const s = String(expectedSpec ?? '<400').trim()
  if (/^(>=|<=|>|<)\s*\d+$/.test(s)) {
    return matchNumericComparison(actualStatus, s)
  }
  const num = Number(s)
  if (Number.isFinite(num)) return actualStatus === num
  return false
}

async function executeSingleInteractiveStep(ctxEntry, step, stepNum) {
  const { page, context, collector, roleKey, allowedHosts } = ctxEntry
  const sStart = Date.now()
  let stepStatus = 'PASSED'
  let errorCode = null
  let detail = ''
  let highlightBox = null
  let grounding = { ok: true, kind: 'resolved', rung: 'none', ref: null, candidates: [] }
  let resolvedDescriptor = null
  const interactionDefects = []
  let ariaPayload = null
  const kind = String(step.kind || '').trim().toLowerCase()
  const wantsElement = ['fill', 'clear', 'select', 'check', 'uncheck', 'hover', 'press', 'click', 'assert_visible', 'assert_hidden', 'assert_value', 'assert_count'].includes(kind)

  try {
    if (kind === 'goto') {
      const resp = await page.goto(step.url, { waitUntil: 'domcontentloaded', timeout: 14000 })
      ctxEntry.mainStatus = resp ? resp.status() : 0
      await settleFrames(page, 1000)
      await page.waitForLoadState('networkidle', { timeout: 1800 }).catch(() => {})
      detail = `HTTP ${ctxEntry.mainStatus || 'N/A'} (${page.url()})`
      if (!step.allowErrorStatus && ctxEntry.mainStatus >= 400) stepStatus = 'FAILED'
    } else if (kind === 'reload') {
      const resp = await page.reload({ waitUntil: 'domcontentloaded', timeout: 14000 })
      ctxEntry.mainStatus = resp ? resp.status() : ctxEntry.mainStatus
      await settleFrames(page, 900)
      detail = `Đã tải lại trang (HTTP ${ctxEntry.mainStatus || 'N/A'})`
    } else if (kind === 'wait_for') {
      await settleFrames(page, Math.min(4000, Number(step.timeoutMs || 800)))
      detail = 'Chờ trạng thái giao diện ổn định (settleFrames)'
    } else if (kind === 'wait_for_response') {
      const pat = String(step.urlPattern || step.value || '')
      const timeoutMs = Math.min(15000, Number(step.timeoutMs || 6000))
      const resp = await page.waitForResponse(
        r => (!pat || r.url().toLowerCase().includes(pat.toLowerCase())),
        { timeout: timeoutMs },
      )
      detail = `Đã nhận phản hồi HTTP ${resp.status()} từ ${resp.url()}`
    } else if (kind === 'api_request') {
      const targetUrl = String(step.url || '')
      const method = String(step.method || 'GET').toUpperCase()
      if (!isAllowedUrl(targetUrl, allowedHosts || [], 'fetch')) {
        stepStatus = 'FAILED'
        errorCode = 'URL_NOT_ALLOWED'
        detail = `URL bị chặn ngoài danh sách cho phép: ${targetUrl}`
      } else {
        const apiResp = await context.request.fetch(targetUrl, {
          method,
          headers: step.headers && typeof step.headers === 'object' ? step.headers : undefined,
          data: step.body !== undefined ? step.body : undefined,
          timeout: Math.min(15000, Number(step.timeoutMs || 10000)),
          failOnStatusCode: false,
        })
        const status = apiResp.status()
        const bodyText = await apiResp.text().catch(() => '')
        collector.pushExternalExchange({
          method,
          url: targetUrl,
          resourceType: 'fetch',
          status,
          headers: apiResp.headers() || {},
          setCookies: [],
          bodySnippet: String(bodyText || '').slice(0, 4000),
          requestPayload: step.body ? JSON.stringify(step.body).slice(0, 600) : null,
          latencyMs: Date.now() - sStart,
        })
        if (step.expectedStatus !== undefined && !matchStatusSpec(status, step.expectedStatus)) {
          stepStatus = 'FAILED'
          detail = `API ${method} ${targetUrl} trả HTTP ${status}, kỳ vọng ${step.expectedStatus}`
        } else if (step.expectedStatus === undefined && !step.allowErrorStatus && status >= 400) {
          stepStatus = 'FAILED'
          detail = `API ${method} ${targetUrl} trả lỗi HTTP ${status}`
        } else {
          detail = `API ${method} ${targetUrl} -> HTTP ${status}`
        }
      }
    } else if (wantsElement) {
      let cachedEls = null
      if (step.descriptor && typeof step.descriptor === 'object') {
        ariaPayload = await observeAriaState(page)
        cachedEls = ariaPayload.elements
      }
      grounding = await resolveTargetWithLadder(page, step, cachedEls)
      if (!grounding.ok && (kind === 'assert_hidden' || kind === 'assert_count')) {
        if (kind === 'assert_hidden') {
          detail = `Phần tử không hiển thị (đúng kỳ vọng): ${step.selector || step.descriptor?.name || step.fallbackText}`
        } else {
          const wantCnt = step.expectedCount !== undefined ? step.expectedCount : step.value
          if (matchNumericComparison(0, wantCnt)) {
            detail = `Số lượng phần tử = 0 khớp kỳ vọng ${wantCnt}`
          } else {
            stepStatus = 'FAILED'
            detail = `Số lượng phần tử thực tế 0 không khớp kỳ vọng ${wantCnt}`
          }
        }
      } else if (!grounding.ok) {
        stepStatus = 'FAILED'
        detail = grounding.kind === 'AMBIGUOUS'
          ? `Tìm thấy nhiều phần tử trùng khớp (${grounding.candidates.length}) cho "${step.label || step.descriptor?.name || step.selector}" — từ chối chọn bừa`
          : `Không tìm thấy phần tử hiển thị: ${step.label || step.descriptor?.name || step.selector || step.fallbackText}`
        if (!ariaPayload) ariaPayload = await observeAriaState(page)
      } else {
        let loc = grounding.locator
        resolvedDescriptor = await loc.evaluate(el => {
          const out = {}
          const tag = (el.tagName || '').toLowerCase()
          if (tag) out.tag = tag
          const explicitRole = el.getAttribute('role')
          const implicitRole = explicitRole || (tag === 'button' ? 'button' : (tag === 'a' && el.hasAttribute('href') ? 'link' : (tag === 'select' ? 'combobox' : (tag === 'textarea' || (tag === 'input' && !['button', 'submit', 'checkbox', 'radio', 'hidden'].includes((el.getAttribute('type') || 'text').toLowerCase())) ? 'textbox' : ((tag === 'input' && el.getAttribute('type') === 'submit') ? 'button' : '')))))
          if (implicitRole) out.role = implicitRole
          const ariaLabel = el.getAttribute('aria-label') || ''
          const id = el.getAttribute('id') || ''
          let labelText = ''
          if (id) {
            const lbl = document.querySelector(`label[for="${CSS.escape(id)}"]`)
            if (lbl) labelText = (lbl.innerText || lbl.textContent || '').trim()
          }
          if (!labelText && el.labels && el.labels.length > 0) {
            labelText = (el.labels[0].innerText || el.labels[0].textContent || '').trim()
          }
          const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim()
          const name = (ariaLabel || labelText || el.getAttribute('title') || (['button', 'link'].includes(implicitRole) ? text : '') || '').slice(0, 120)
          if (name) out.name = name
          if (labelText) out.label = labelText.slice(0, 120)
          const ph = el.getAttribute('placeholder') || ''
          if (ph) out.placeholder = ph.slice(0, 120)
          const tid = el.getAttribute('data-testid') || el.getAttribute('data-test') || ''
          if (tid) out.testId = tid.slice(0, 120)
          if (id) out.cssHint = `#${CSS.escape(id)}`
          else if (el.getAttribute('name')) out.cssHint = `${tag}[name="${el.getAttribute('name').replace(/"/g, '\\"')}"]`
          return Object.keys(out).length ? out : null
        }).catch(() => null)
        if (kind === 'fill') {
          await loc.waitFor({ state: 'visible', timeout: 6000 })
          highlightBox = await getBoundingBox(loc)
          const masked = /pass|mat khau|token|secret|otp|pin|cvv/i.test(`${step.selector || ''} ${step.label || ''} ${step.descriptor?.name || ''}`)
          const valStr = String(step.value ?? '')
          await loc.fill(valStr)
          const fv = await verifyFillAndRecover(loc, valStr, { secure: masked })
          if (!fv.ok) {
            stepStatus = 'FAILED'
            detail = masked
              ? `Fill-verify thất bại trên trường bảo mật (${fv.meta?.expected} != ${fv.meta?.actual})`
              : `Fill-verify thất bại: kỳ vọng "${valStr.slice(0, 40)}", thực tế "${String(fv.meta?.actual || '').slice(0, 40)}"`
          } else {
            const suffix = fv.recovered ? ' [phục hồi gõ phím]' : (fv.verdict === 'normalized' ? ' [đã chuẩn hóa dấu phân cách]' : '')
            detail = masked ? `Đã điền dữ liệu bảo mật [ẨN]${suffix}` : `Đã điền "${valStr.slice(0, 60)}"${suffix}`
          }
        } else if (kind === 'clear') {
          await loc.waitFor({ state: 'visible', timeout: 6000 })
          highlightBox = await getBoundingBox(loc)
          await loc.clear({ timeout: 5000 })
          detail = 'Đã xóa nội dung ô nhập'
        } else if (kind === 'hover') {
          await loc.waitFor({ state: 'visible', timeout: 6000 })
          highlightBox = await getBoundingBox(loc)
          await loc.hover({ timeout: 5000 })
          await settleFrames(page, 400)
          detail = 'Đã di chuột tới phần tử'
        } else if (kind === 'check') {
          await loc.waitFor({ state: 'visible', timeout: 6000 })
          highlightBox = await getBoundingBox(loc)
          await loc.check({ timeout: 5000 })
          detail = 'Đã đánh dấu checkbox/radio'
        } else if (kind === 'uncheck') {
          await loc.waitFor({ state: 'visible', timeout: 6000 })
          highlightBox = await getBoundingBox(loc)
          await loc.uncheck({ timeout: 5000 })
          detail = 'Đã bỏ đánh dấu checkbox'
        } else if (kind === 'select') {
          await loc.waitFor({ state: 'visible', timeout: 6000 })
          highlightBox = await getBoundingBox(loc)
          await loc.selectOption(String(step.value ?? ''))
          detail = `Đã chọn "${String(step.value ?? '')}"`
        } else if (step.kind === 'press') {
          highlightBox = await getBoundingBox(loc)
          await loc.press(step.value || 'Enter')
          await settleFrames(page, 900)
          detail = `Nhấn phím ${step.value || 'Enter'}`
        } else if (step.kind === 'click') {
          await loc.waitFor({ state: 'visible', timeout: 6000 })
          highlightBox = await getBoundingBox(loc)
          const hrefAttr = await loc.getAttribute('href').catch(() => null)
          const beforeUrl = page.url()
          const beforeTextLen = await page.evaluate(() => (document.body?.innerText || '').length).catch(() => 0)
          const beforeDomNodes = await page.evaluate(() => document.querySelectorAll('*').length).catch(() => 0)
          const beforeExCount = await page.evaluate(() => window.performance?.getEntriesByType?.('resource')?.length || 0).catch(() => 0)

          try {
            await loc.click({ timeout: 5000 })
          } catch (clickErr) {
            const dismissed = await dismissBlockingOverlays(page)
            let retriedOk = false
            if (dismissed) {
              const retryGrounding = await resolveTargetWithLadder(page, step, null)
              if (retryGrounding.ok) {
                try {
                  await retryGrounding.locator.click({ timeout: 4000 })
                  retriedOk = true
                  grounding = retryGrounding
                } catch {
                  retriedOk = false
                }
              }
            }
            if (!retriedOk) {
              stepStatus = 'FAILED'
              detail = `Không thể bấm phần tử: ${String(clickErr?.message || clickErr).slice(0, 160)}`
              interactionDefects.push({
                ruleId: 'UI_ELEMENT_OBSCURED',
                selector: step.selector || step.descriptor?.name || step.fallbackText || 'button',
                detail,
              })
              if (!ariaPayload) ariaPayload = await observeAriaState(page)
            }
          }

          if (stepStatus === 'PASSED') {
            const expectsNav = Boolean(hrefAttr && !hrefAttr.startsWith('#') && !hrefAttr.startsWith('javascript:'))
            if (expectsNav) {
              await page.waitForURL(u => u.toString() !== beforeUrl, { timeout: 4500 }).catch(() => {})
              if (page.url() === beforeUrl && hrefAttr.startsWith('/')) {
                await dismissBlockingOverlays(page)
                const retryNav = await resolveTargetWithLadder(page, step, null)
                if (retryNav.ok) await retryNav.locator.click({ timeout: 4000 }).catch(() => {})
                await page.waitForURL(u => u.toString() !== beforeUrl, { timeout: 3500 }).catch(() => {})
              }
            }
            await settleFrames(page, expectsNav ? 700 : 1100)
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
                selector: step.selector || step.descriptor?.name || step.fallbackText || 'button',
                detail: `Đã bấm "${step.label || step.selector}" nhưng sau settle không đổi URL, không gọi API và không thay đổi DOM.`,
              })
              detail = 'Dead Click: Bấm không thấy phản hồi'
            } else {
              detail = afterUrl !== beforeUrl ? `Điều hướng tới ${afterUrl}` : 'Thao tác phản hồi hợp lệ'
            }
          }
        } else if (kind === 'assert_visible') {
          if (ctxEntry.priorActionFailed) {
            stepStatus = 'FAILED'
            detail = 'Không thể xác minh kết quả vì bước thao tác trước đó đã thất bại'
          } else {
            const visible = await loc.isVisible().catch(() => false)
            if (!visible) {
              stepStatus = 'FAILED'
              detail = `Phần tử kỳ vọng không hiển thị: ${step.selector || step.descriptor?.name || step.fallbackText}`
            } else {
              highlightBox = await getBoundingBox(loc)
              detail = 'Phần tử hiển thị đúng'
            }
          }
        } else if (kind === 'assert_hidden') {
          const visible = await loc.isVisible().catch(() => false)
          if (visible) {
            stepStatus = 'FAILED'
            detail = `Phần tử đáng lẽ phải ẩn nhưng vẫn hiển thị: ${step.selector || step.descriptor?.name || step.fallbackText}`
          } else {
            detail = 'Phần tử đang ẩn đúng kỳ vọng'
          }
        } else if (kind === 'assert_value') {
          const actualVal = String((await readBackFieldValue(loc)) ?? '')
          const expectedVal = String(step.value ?? '')
          const mode = String(step.matchMode || 'exact').toLowerCase()
          const ok = mode === 'contains'
            ? actualVal.toLowerCase().includes(expectedVal.toLowerCase())
            : actualVal === expectedVal
          if (!ok) {
            stepStatus = 'FAILED'
            detail = `Giá trị ô nhập thực tế "${actualVal.slice(0, 60)}" không khớp kỳ vọng "${expectedVal.slice(0, 60)}"`
          } else {
            highlightBox = await getBoundingBox(loc)
            detail = `Giá trị ô nhập khớp "${expectedVal.slice(0, 60)}"`
          }
        } else if (kind === 'assert_count') {
          const baseLoc = step.selector ? page.locator(step.selector) : loc
          const actualCnt = await baseLoc.count().catch(() => 0)
          const wantCnt = step.expectedCount !== undefined ? step.expectedCount : step.value
          if (!matchNumericComparison(actualCnt, wantCnt)) {
            stepStatus = 'FAILED'
            detail = `Số lượng phần tử thực tế (${actualCnt}) không khớp kỳ vọng (${wantCnt})`
          } else {
            detail = `Số lượng phần tử (${actualCnt}) khớp kỳ vọng (${wantCnt})`
          }
        }
      }
    } else if (kind === 'assert_url') {
      const expected = String(step.value || '')
      if (ctxEntry.priorActionFailed) {
        stepStatus = 'FAILED'
        detail = 'Không thể xác minh kết quả vì bước thao tác trước đó đã thất bại'
      } else {
        if (expected) {
          await page.waitForURL(u => u.toString().toLowerCase().includes(expected.toLowerCase()), { timeout: 3500 }).catch(() => {})
        }
        const cur = page.url()
        if (expected && !cur.toLowerCase().includes(expected.toLowerCase())) {
          stepStatus = 'FAILED'
          detail = `URL hiện tại (${cur}) không chứa '${expected}'`
        } else {
          detail = `URL hợp lệ: ${cur}`
        }
      }
    } else if (kind === 'assert_text') {
      const expected = String(step.value || '')
      if (ctxEntry.priorActionFailed) {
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
    } else if (kind === 'assert_not_text') {
      const forbidden = String(step.value || '')
      const bodyText = await page.evaluate(() => document.body?.innerText || '').catch(() => '')
      if (forbidden && bodyText.toLowerCase().includes(forbidden.toLowerCase())) {
        stepStatus = 'FAILED'
        detail = `Phát hiện nội dung không được phép xuất hiện: "${forbidden}"`
      } else {
        detail = `Xác nhận không chứa nội dung "${forbidden}"`
      }
    } else if (kind === 'assert_api_response') {
      const pat = String(step.urlPattern || step.url || '').trim().toLowerCase()
      const methodFilter = String(step.method || '').trim().toUpperCase()
      const list = collector.peekExchanges().slice().reverse()
      const matched = list.find(e => {
        if (methodFilter && String(e.method || '').toUpperCase() !== methodFilter) return false
        if (pat && !String(e.url || '').toLowerCase().includes(pat)) return false
        return true
      })
      if (!matched) {
        stepStatus = 'FAILED'
        detail = `Không ghi nhận API exchange khớp ${methodFilter || '*'} '${pat || '*'}'`
      } else if (step.expectedStatus !== undefined && !matchStatusSpec(matched.status, step.expectedStatus)) {
        stepStatus = 'FAILED'
        detail = `API ${matched.method} ${matched.url} trả HTTP ${matched.status}, kỳ vọng ${step.expectedStatus}`
      } else if (step.jsonPath !== undefined) {
        let parsedBody = null
        try { parsedBody = JSON.parse(matched.bodySnippet || '{}') } catch { parsedBody = null }
        if (parsedBody === null) {
          stepStatus = 'FAILED'
          detail = `Phản hồi API ${matched.url} không phải JSON hợp lệ để kiểm tra '${step.jsonPath}'`
        } else {
          const actualVal = getJsonByPath(parsedBody, step.jsonPath)
          const expectedVal = step.expectedValue !== undefined ? step.expectedValue : step.value
          if (expectedVal !== undefined && String(actualVal) !== String(expectedVal)) {
            stepStatus = 'FAILED'
            detail = `JSON '${step.jsonPath}' thực tế = ${JSON.stringify(actualVal)}, kỳ vọng = ${JSON.stringify(expectedVal)}`
          } else if (actualVal === undefined) {
            stepStatus = 'FAILED'
            detail = `Không tìm thấy trường JSON '${step.jsonPath}' trong phản hồi ${matched.url}`
          } else {
            detail = `API ${matched.method} ${matched.url} (${matched.status}) · ${step.jsonPath}=${JSON.stringify(actualVal)}`
          }
        }
      } else {
        detail = `API ${matched.method} ${matched.url} đạt kỳ vọng HTTP ${matched.status}`
      }
    } else if (kind === 'assert_status') {
      const exp = String(step.value || '<400')
      const status = ctxEntry.mainStatus || 200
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
    } else if (kind === 'assert_access_denied') {
      const curUrl = page.url().toLowerCase()
      const bodyText = await page.evaluate(() => (document.body?.innerText || '').toLowerCase()).catch(() => '')
      const denied = (
        ctxEntry.mainStatus === 401 || ctxEntry.mainStatus === 403
        || curUrl.includes('login') || curUrl.includes('signin') || curUrl.includes('unauthorized') || curUrl.includes('403')
        || /forbidden|unauthorized|access denied|không có quyền|truy cập bị từ chối/.test(bodyText)
      )
      if (!denied) {
        stepStatus = 'FAILED'
        detail = `Cảnh báo RBAC: vai trò '${roleKey}' vẫn truy cập được tài nguyên bảo vệ (HTTP ${ctxEntry.mainStatus}, URL ${page.url()})`
        interactionDefects.push({
          ruleId: 'SEC_RBAC_BYPASS_SUSPECT',
          selector: page.url(),
          detail,
        })
      } else {
        detail = `Phân quyền chặn truy cập trái phép đúng chuẩn (HTTP ${ctxEntry.mainStatus})`
      }
    } else {
      stepStatus = 'FAILED'
      errorCode = 'UNSUPPORTED_STEP_KIND'
      detail = `Loại bước không được hỗ trợ: ${kind || '<empty>'}`
    }
  } catch (err) {
    stepStatus = 'FAILED'
    detail = String(err?.message || err).slice(0, 220)
  }

  const shot = await takeShot(page)
  if (shot) ctxEntry.lastScreenshot = shot
  const stepLog = {
    stepNumber: stepNum,
    kind,
    action: step.label || `${kind} ${step.selector || step.url || ''}`.trim(),
    status: stepStatus,
    ...(errorCode ? { errorCode } : {}),
    durationMs: Date.now() - sStart,
    detail,
    screenshot: shot,
    highlightBox,
    currentUrl: page.url(),
  }
  return {
    ok: true,
    stepLog,
    grounding: {
      ok: grounding.ok,
      kind: grounding.ok ? 'resolved' : grounding.kind,
      rung: grounding.rung,
      ref: grounding.ref || null,
      candidates: grounding.candidates || [],
      ...(resolvedDescriptor ? { resolvedDescriptor } : {}),
    },
    interactionDefects,
    mainStatus: ctxEntry.mainStatus || 200,
    currentUrl: page.url(),
    screenshot: shot,
    ...(ariaPayload ? { ariaSnapshot: ariaPayload.ariaSnapshot, elements: ariaPayload.elements } : {}),
  }
}

async function startInteractiveSession(rl) {
  const { chromium } = await loadPlaywright()
  const executablePath = findChromeExecutable()
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
  })
  const contexts = new Map()
  let roleStates = {}

  const handleCommand = async cmd => {
    const reqId = cmd.reqId
    const reply = obj => emit({ reqId, ...obj })
    try {
      if (cmd.action === 'bootstrap_roles') {
        const res = await bootstrapRoleSessions(browser, cmd.authProfiles || [], cmd.allowedHosts || [], cmd.baseUrl)
        roleStates = res.roleStates
        reply({ ok: true, roles: Object.keys(roleStates), failedRoles: res.failedRoles, failedRoleReasons: res.failedRoleReasons || {} })
        return
      }
      if (cmd.action === 'open_context') {
        const contextId = String(cmd.contextId || `ctx-${Date.now()}`)
        const roleKey = String(cmd.role || 'guest').trim().toLowerCase()
        const storageState = roleStates[roleKey]
        const context = await browser.newContext({
          viewport: { width: 1280, height: 760 },
          ignoreHTTPSErrors: true,
          ...(storageState ? { storageState } : {}),
        })
        const recordTrace = Boolean(cmd.recordTrace)
        if (recordTrace) {
          await context.tracing.start({ screenshots: true, snapshots: true, sources: false }).catch(() => {})
        }
        const page = await context.newPage()
        const allowedHosts = cmd.allowedHosts || []
        const collector = await attachCollectors(page, allowedHosts)
        contexts.set(contextId, {
          context,
          page,
          collector,
          allowedHosts,
          roleKey,
          recordTrace,
          mainStatus: 0,
          priorActionFailed: false,
          lastScreenshot: '',
        })
        reply({ ok: true, contextId })
        return
      }
      if (cmd.action === 'observe_aria') {
        const ctxEntry = contexts.get(String(cmd.contextId || ''))
        if (!ctxEntry) {
          reply({ ok: false, error: `Unknown contextId: ${cmd.contextId}` })
          return
        }
        const obs = await observeAriaState(ctxEntry.page)
        const title = await ctxEntry.page.title().catch(() => '')
        const screenshot = cmd.includeScreenshot ? await takeShot(ctxEntry.page) : ''
        const recentExchanges = ctxEntry.collector.peekExchanges().slice(-12).map(e => ({
          method: e.method,
          url: e.url,
          status: e.status,
          resourceType: e.resourceType,
        }))
        reply({
          ok: true,
          url: ctxEntry.page.url(),
          title,
          mainStatus: ctxEntry.mainStatus || 200,
          ariaSnapshot: obs.ariaSnapshot,
          elements: obs.elements,
          recentExchanges,
          screenshot,
        })
        return
      }
      if (cmd.action === 'execute_step') {
        const ctxEntry = contexts.get(String(cmd.contextId || ''))
        if (!ctxEntry) {
          reply({ ok: false, error: `Unknown contextId: ${cmd.contextId}` })
          return
        }
        if (cmd.markPriorFailed !== undefined) {
          ctxEntry.priorActionFailed = Boolean(cmd.markPriorFailed)
        }
        const res = await executeSingleInteractiveStep(ctxEntry, cmd.step || {}, Number(cmd.stepNumber || 1))
        reply(res)
        return
      }
      if (cmd.action === 'set_prior_failed') {
        const ctxEntry = contexts.get(String(cmd.contextId || ''))
        if (ctxEntry) ctxEntry.priorActionFailed = Boolean(cmd.value)
        reply({ ok: true })
        return
      }
      if (cmd.action === 'flush_and_close_context') {
        const cid = String(cmd.contextId || '')
        const ctxEntry = contexts.get(cid)
        if (!ctxEntry) {
          reply({ ok: true, dom: {}, exchanges: [], consoleErrors: [], pageErrors: [], failedRequests: [], requestCounts: {}, finalUrl: '', tracePath: '' })
          return
        }
        contexts.delete(cid)
        const fallbackDom = { url: ctxEntry.page.url(), title: '', headings: [], excerpt: '', domMetrics: {}, rawHtml: '' }
        const dom = await withTimeout(inspectDom(ctxEntry.page).catch(() => fallbackDom), 4000, fallbackDom)
        const net = await ctxEntry.collector.flush()
        const finalUrl = dom.url || ctxEntry.page.url()
        let savedTracePath = ''
        if (ctxEntry.recordTrace) {
          const tracePath = String(cmd.saveTracePath || '').trim()
          if (tracePath) {
            try {
              await ctxEntry.context.tracing.stop({ path: tracePath })
              savedTracePath = tracePath
            } catch {
              await ctxEntry.context.tracing.stop().catch(() => {})
            }
          } else {
            await ctxEntry.context.tracing.stop().catch(() => {})
          }
        }
        await withTimeout(ctxEntry.context.close().catch(() => {}), 3000)
        reply({
          ok: true,
          finalUrl,
          mainStatus: ctxEntry.mainStatus || 200,
          screenshot: ctxEntry.lastScreenshot,
          tracePath: savedTracePath,
          dom,
          ...net,
        })
        return
      }
      if (cmd.action === 'shutdown') {
        for (const [, entry] of contexts) {
          await withTimeout(entry.context.close().catch(() => {}), 2000)
        }
        contexts.clear()
        await withTimeout(browser.close().catch(() => {}), 3000)
        reply({ ok: true })
        process.exit(0)
        return
      }
      reply({ ok: false, error: `Unknown interactive action: ${cmd.action}` })
    } catch (err) {
      reply({ ok: false, error: String(err?.message || err) })
    }
  }

  rl.on('line', line => {
    if (!line.trim()) return
    let cmd
    try {
      cmd = JSON.parse(line)
    } catch {
      return
    }
    // Execute concurrently across independent contexts without blocking stdin loop
    void handleCommand(cmd)
  })
  rl.on('close', async () => {
    for (const [, entry] of contexts) {
      await withTimeout(entry.context.close().catch(() => {}), 1500)
    }
    await withTimeout(browser.close().catch(() => {}), 2000)
    process.exit(0)
  })
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
let initialized = false
rl.on('line', async line => {
  if (initialized || !line.trim()) return
  initialized = true
  try {
    const cmd = JSON.parse(line)
    if (cmd.action === 'interactive_session') {
      await startInteractiveSession(rl)
      emit({ reqId: cmd.reqId, ok: true, mode: 'interactive_session' })
      return
    }
    await runSession(cmd)
  } catch (err) {
    emit({ ok: false, error: String(err?.message || err) })
  }
  process.exit(0)
})
