import readline from 'node:readline'
import { LoadSenseClient, isTerminalRunStatus } from './client.mjs'

const TOOL_DEFINITIONS = [
  {
    name: 'loadsense_list_projects',
    description: 'List LoadSense testing projects owned by the authenticated API key user.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'loadsense_plan_tests',
    description: 'Ask LoadSense AI Agent to explore the app and propose a dynamic test plan with Authoring Keep-Gate reports.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'UUID of the LoadSense project' },
        scope: { type: 'string', description: 'Optional natural-language scope for test planning' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'loadsense_apply_plan',
    description: 'Commit the pending proposed test plan into the project suite, optionally triggering an immediate run.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        caseIds: { type: 'array', items: { type: 'string' } },
        runImmediately: { type: 'boolean' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'loadsense_start_run',
    description: 'Start an autonomous Playwright browser QA run (optionally as a gateRun or with load bottleneck probing).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        caseIds: { type: 'array', items: { type: 'string' } },
        enableLoadProbe: { type: 'boolean' },
        gateRun: { type: 'boolean' },
        wait: { type: 'boolean' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'loadsense_get_run_digest',
    description: 'Return a concise structured triage digest of a run (verdicts, regressionDiff, clusters, telemetry, pendingHealProposals).',
    inputSchema: {
      type: 'object',
      properties: {
        suiteId: { type: 'string' },
      },
      required: ['suiteId'],
      additionalProperties: false,
    },
  },
  {
    name: 'loadsense_get_case_evidence',
    description: 'Return detailed step logs, findings, diagnosis, preview metadata, and Playwright code for a single test case.',
    inputSchema: {
      type: 'object',
      properties: {
        suiteId: { type: 'string' },
        caseId: { type: 'string' },
      },
      required: ['suiteId', 'caseId'],
      additionalProperties: false,
    },
  },
  {
    name: 'loadsense_list_project_knowledge',
    description: 'List Product Memory (LoadSense Memidex) items learned for a project.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
]

export async function dispatchMcpTool(name, args, client) {
  switch (name) {
    case 'loadsense_list_projects':
      return client.listProjects()
    case 'loadsense_plan_tests':
      return client.planTests(args.projectId, { scope: args.scope || '' })
    case 'loadsense_apply_plan':
      return client.applyPlan(args.projectId, {
        caseIds: args.caseIds || null,
        runImmediately: Boolean(args.runImmediately),
      })
    case 'loadsense_start_run': {
      let run = await client.startRun(args.projectId, {
        caseIds: args.caseIds || null,
        enableLoadProbe: Boolean(args.enableLoadProbe),
        gateRun: Boolean(args.gateRun),
      })
      if (args.wait && run?.id) {
        const deadline = Date.now() + 180_000
        while (!isTerminalRunStatus(run.runStatus) && Date.now() < deadline) {
          await new Promise(r => setTimeout(r, 1500))
          run = await client.getSuite(run.id)
        }
      }
      return run
    }
    case 'loadsense_get_run_digest':
      return client.getDigest(args.suiteId)
    case 'loadsense_get_case_evidence':
      return client.getCaseEvidence(args.suiteId, args.caseId)
    case 'loadsense_list_project_knowledge':
      return client.listKnowledge(args.projectId)
    default:
      throw new Error(`Unknown MCP tool: ${name}`)
  }
}

export async function handleMcpMessage(msg, client) {
  if (!msg || typeof msg !== 'object') return null
  const { id, method, params } = msg
  if (method === 'notifications/initialized') return null
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'loadsense-mcp', version: '0.1.0' },
      },
    }
  }
  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} }
  }
  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: TOOL_DEFINITIONS } }
  }
  if (method === 'tools/call') {
    try {
      const data = await dispatchMcpTool(params?.name, params?.arguments || {}, client)
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
          isError: false,
        },
      }
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ error: err?.message || String(err), code: err?.code || 'ERROR' }) }],
          isError: true,
        },
      }
    }
  }
  if (id === undefined) return null
  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  }
}

export function startMcpStdioServer({ baseUrl, apiKey, token } = {}) {
  const client = new LoadSenseClient({ baseUrl, apiKey, token })
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  rl.on('line', async line => {
    const trimmed = line.trim()
    if (!trimmed) return
    let parsed
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`)
      return
    }
    const resp = await handleMcpMessage(parsed, client)
    if (resp) {
      process.stdout.write(`${JSON.stringify(resp)}\n`)
    }
  })
}

export { TOOL_DEFINITIONS }
