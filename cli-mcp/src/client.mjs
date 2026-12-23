/**
 * LoadSense HTTP API Client with documented exit codes:
 * 0 = success / all tests passed
 * 1 = test failure / suite failed
 * 2 = usage / validation error
 * 3 = auth error (401 / 403 / missing key)
 * 4 = resource not found (404)
 * 5 = blocked / refused / empty dispatch / unreachable
 */
export class LoadSenseCliError extends Error {
  constructor(message, exitCode = 5, code = 'ERROR', status = null) {
    super(message)
    this.name = 'LoadSenseCliError'
    this.exitCode = exitCode
    this.code = code
    this.status = status
  }
}

export class LoadSenseClient {
  constructor({ baseUrl, apiKey, token, fetchImpl = fetch } = {}) {
    this.baseUrl = String(baseUrl || process.env.LOADSENSE_URL || 'http://localhost:8080').replace(/\/+$/, '')
    this.apiKey = apiKey || process.env.LOADSENSE_API_KEY || ''
    this.token = token || process.env.LOADSENSE_TOKEN || ''
    this.fetchImpl = fetchImpl
  }

  headers(hasBody = false, raw = false) {
    const h = { Accept: raw ? 'application/xml, text/plain, */*' : 'application/json' }
    if (hasBody) h['Content-Type'] = 'application/json'
    if (this.apiKey) h['X-API-Key'] = this.apiKey
    else if (this.token) h.Authorization = `Bearer ${this.token}`
    return h
  }

  async request(path, { method = 'GET', body, raw = false, skipAuth = false } = {}) {
    const url = `${this.baseUrl}${path}`
    if (!skipAuth && !this.apiKey && !this.token) {
      throw new LoadSenseCliError(
        'Missing authentication. Set LOADSENSE_API_KEY or pass --api-key.',
        3,
        'AUTH_REQUIRED',
        401,
      )
    }
    let res
    try {
      res = await this.fetchImpl(url, {
        method,
        headers: skipAuth
          ? { Accept: raw ? 'application/xml, text/plain, */*' : 'application/json' }
          : this.headers(body !== undefined, raw),
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
    } catch (err) {
      throw new LoadSenseCliError(
        `Cannot reach LoadSense at ${this.baseUrl}: ${err?.message || err}`,
        5,
        'UNREACHABLE',
      )
    }

    if (!res.ok) {
      let detail = `HTTP ${res.status}`
      let code = 'HTTP_ERROR'
      try {
        const json = await res.json()
        detail = json.message || detail
        code = json.code || code
      } catch {
        // non-JSON error
      }
      if (res.status === 401 || res.status === 403) {
        throw new LoadSenseCliError(detail, 3, code, res.status)
      }
      if (res.status === 404) {
        throw new LoadSenseCliError(detail, 4, code, res.status)
      }
      if (res.status === 400 || res.status === 422) {
        throw new LoadSenseCliError(detail, 2, code, res.status)
      }
      throw new LoadSenseCliError(detail, 5, code, res.status)
    }
    if (res.status === 204) return null
    return raw ? res.text() : res.json()
  }

  health() {
    return this.request('/api/health', { skipAuth: true })
  }

  listProjects() {
    return this.request('/api/projects')
  }

  planTests(projectId, { scope = '' } = {}) {
    return this.request(`/api/projects/${encodeURIComponent(projectId)}/agent/chat`, {
      method: 'POST',
      body: {
        message: scope || '/plan',
        cardAction: { type: 'EXPLORE_AND_GENERATE_PLAN', promptScope: scope || '' },
      },
    })
  }

  applyPlan(projectId, { caseIds = null, runImmediately = false, enableLoadProbe = false, loadProbeLevel = 'STANDARD' } = {}) {
    return this.request(`/api/projects/${encodeURIComponent(projectId)}/plan/apply`, {
      method: 'POST',
      body: {
        selectedCaseIds: caseIds && caseIds.length ? caseIds : null,
        runImmediately: Boolean(runImmediately),
        enableLoadProbe: Boolean(enableLoadProbe),
        loadProbeLevel,
      },
    })
  }

  startRun(projectId, { caseIds = null, promptScope = '', enableLoadProbe = false, loadProbeLevel = 'STANDARD', gateRun = false } = {}) {
    return this.request(`/api/projects/${encodeURIComponent(projectId)}/runs`, {
      method: 'POST',
      body: {
        promptScope: promptScope || null,
        caseIds: caseIds && caseIds.length ? caseIds : null,
        enableLoadProbe: Boolean(enableLoadProbe),
        loadProbeLevel,
        gateRun: Boolean(gateRun),
      },
    })
  }

  getSuite(suiteId) {
    return this.request(`/api/suites/${encodeURIComponent(suiteId)}`)
  }

  getDigest(suiteId) {
    return this.request(`/api/suites/${encodeURIComponent(suiteId)}/digest`)
  }

  getCaseEvidence(suiteId, caseId) {
    return this.request(`/api/suites/${encodeURIComponent(suiteId)}/cases/${encodeURIComponent(caseId)}/evidence`)
  }

  getJUnitXml(suiteId) {
    return this.request(`/api/suites/${encodeURIComponent(suiteId)}/junit`, { raw: true })
  }

  listKnowledge(projectId) {
    return this.request(`/api/projects/${encodeURIComponent(projectId)}/knowledge`)
  }
}

export function isTerminalRunStatus(status) {
  return ['COMPLETED', 'STOPPED', 'FAILED', 'IDLE'].includes(String(status || '').toUpperCase())
}
