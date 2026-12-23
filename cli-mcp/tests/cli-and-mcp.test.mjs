import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCli } from '../src/cli.mjs'
import { LoadSenseClient } from '../src/client.mjs'
import { handleMcpMessage } from '../src/mcp-server.mjs'

function makeMockFetch() {
  return async (url, opts = {}) => {
    const u = new URL(url)
    const key = opts.headers?.['X-API-Key']
    if (u.pathname === '/api/health') {
      return new Response(JSON.stringify({ status: 'UP', aiEnabled: true }), { status: 200 })
    }
    if (key !== 'ls_valid_key') {
      return new Response(JSON.stringify({ code: 'INVALID_API_KEY', message: 'Bad key' }), { status: 401 })
    }
    if (u.pathname === '/api/projects') {
      return new Response(JSON.stringify([{ id: 'p-1', name: 'Demo', baseUrl: 'http://localhost:3000' }]), { status: 200 })
    }
    if (u.pathname === '/api/projects/p-1/runs' && opts.method === 'POST') {
      const body = JSON.parse(opts.body || '{}')
      if (body.caseIds?.includes('empty')) {
        return new Response(JSON.stringify({ id: 's-empty', runStatus: 'COMPLETED', totalCases: 0, passedCases: 0, failedCases: 0 }), { status: 202 })
      }
      if (body.caseIds?.includes('fail')) {
        return new Response(JSON.stringify({ id: 's-fail', runStatus: 'COMPLETED', totalCases: 1, passedCases: 0, failedCases: 1 }), { status: 202 })
      }
      return new Response(JSON.stringify({ id: 's-ok', runStatus: 'COMPLETED', totalCases: 2, passedCases: 2, failedCases: 0 }), { status: 202 })
    }
    if (u.pathname === '/api/suites/s-ok/junit') {
      assert.match(opts.headers?.Accept || '', /xml/i)
      assert.doesNotMatch(opts.headers?.Accept || '', /^application\/json$/i)
      return new Response('<testsuites><testsuite name="Demo"/></testsuites>', { status: 200 })
    }
    if (u.pathname === '/api/suites/s-ok/digest') {
      return new Response(JSON.stringify({ suiteId: 's-ok', passedCases: 2, totalCases: 2, passRate: 100 }), { status: 200 })
    }
    if (u.pathname === '/api/suites/s-ok/cases/TC-1/evidence') {
      return new Response(JSON.stringify({ caseId: 'TC-1', status: 'PASSED' }), { status: 200 })
    }
    if (u.pathname === '/api/projects/p-1/knowledge') {
      return new Response(JSON.stringify([{ id: 'k-1', kind: 'PRODUCT_FACT', scopePath: '/', title: 'SPA', status: 'ACTIVE' }]), { status: 200 })
    }
    return new Response(JSON.stringify({ message: 'Not found' }), { status: 404 })
  }
}

test('CLI exit codes (0, 1, 3, 4, 5) and JUnit export', async () => {
  const mockFetch = makeMockFetch()
  const tmpDir = await mkdtemp(join(tmpdir(), 'loadsense-cli-test-'))
  const junitPath = join(tmpDir, 'report.xml')
  try {
    // 0: doctor with valid key
    assert.equal(await runCli(['doctor', '--url', 'http://mock', '--api-key', 'ls_valid_key', '--output', 'json'], { fetchImpl: mockFetch }), 0)
    // 3: auth failure
    assert.equal(await runCli(['projects', '--url', 'http://mock', '--api-key', 'ls_bad'], { fetchImpl: mockFetch }), 3)
    // 0: passed run + junit export
    assert.equal(await runCli(['run', '--project', 'p-1', '--wait', '--junit', junitPath, '--url', 'http://mock', '--api-key', 'ls_valid_key'], { fetchImpl: mockFetch }), 0)
    const xml = await readFile(junitPath, 'utf-8')
    assert.match(xml, /<testsuites>/)
    // 1: failing test case
    assert.equal(await runCli(['run', '--project', 'p-1', '--cases', 'fail', '--wait', '--url', 'http://mock', '--api-key', 'ls_valid_key'], { fetchImpl: mockFetch }), 1)
    // 5: empty run refused (no false green)
    assert.equal(await runCli(['run', '--project', 'p-1', '--cases', 'empty', '--wait', '--url', 'http://mock', '--api-key', 'ls_valid_key'], { fetchImpl: mockFetch }), 5)
    // 4: missing suite
    assert.equal(await runCli(['digest', 'missing-id', '--url', 'http://mock', '--api-key', 'ls_valid_key'], { fetchImpl: mockFetch }), 4)
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})

test('MCP stdio protocol exposes 7 tools and dispatches calls', async () => {
  const client = new LoadSenseClient({ baseUrl: 'http://mock', apiKey: 'ls_valid_key', fetchImpl: makeMockFetch() })
  const init = await handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, client)
  assert.equal(init.result.serverInfo.name, 'loadsense-mcp')

  const list = await handleMcpMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, client)
  assert.equal(list.result.tools.length, 7)

  const callDigest = await handleMcpMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'loadsense_get_run_digest', arguments: { suiteId: 's-ok' } },
  }, client)
  assert.equal(callDigest.result.isError, false)
  assert.equal(JSON.parse(callDigest.result.content[0].text).passRate, 100)

  const callKnowledge = await handleMcpMessage({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'loadsense_list_project_knowledge', arguments: { projectId: 'p-1' } },
  }, client)
  assert.equal(JSON.parse(callKnowledge.result.content[0].text)[0].id, 'k-1')
})
