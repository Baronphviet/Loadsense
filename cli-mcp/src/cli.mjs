#!/usr/bin/env node
import { writeFile } from 'node:fs/promises'
import { LoadSenseClient, LoadSenseCliError, isTerminalRunStatus } from './client.mjs'
import { startMcpStdioServer } from './mcp-server.mjs'

function parseArgs(argv) {
  const positional = []
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i]
    if (!tok.startsWith('--')) {
      positional.push(tok)
      continue
    }
    const key = tok.slice(2)
    const eqIdx = key.indexOf('=')
    if (eqIdx >= 0) {
      flags[key.slice(0, eqIdx)] = key.slice(eqIdx + 1)
    } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      flags[key] = argv[++i]
    } else {
      flags[key] = true
    }
  }
  return { positional, flags }
}

function emitResult(data, outputMode, textFormatter) {
  if (outputMode === 'json') {
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`)
  } else if (textFormatter) {
    process.stdout.write(`${textFormatter(data)}\n`)
  } else {
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`)
  }
}

export async function runCli(argv, { fetchImpl = fetch, sleepImpl = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const { positional, flags } = parseArgs(argv)
  const cmd = positional[0] || 'help'
  const outputMode = flags.output === 'json' ? 'json' : 'text'
  const client = new LoadSenseClient({
    baseUrl: flags.url || process.env.LOADSENSE_URL,
    apiKey: flags['api-key'] || process.env.LOADSENSE_API_KEY,
    token: flags.token || process.env.LOADSENSE_TOKEN,
    fetchImpl,
  })

  if (cmd === 'mcp') {
    startMcpStdioServer({
      baseUrl: client.baseUrl,
      apiKey: client.apiKey,
      token: client.token,
    })
    return 0
  }

  try {
    if (cmd === 'help' || cmd === '--help') {
      process.stdout.write([
        'Usage: loadsense <command> [options]',
        '',
        'Commands:',
        '  doctor                                      Check connectivity & API key',
        '  projects                                    List projects',
        '  plan --project <id> [--scope "..."]         Generate test plan + Keep-Gate report',
        '  apply --project <id> [--cases c1,c2]        Commit proposed plan',
        '  run --project <id> [--wait] [--junit f.xml] Trigger autonomous run (exit 0/1/5)',
        '  digest <suiteId>                            Get concise triage digest',
        '  evidence <suiteId> --case <caseId>          Get detailed case evidence',
        '  knowledge --project <id>                    List Product Memory (Memidex)',
        '  mcp                                         Start stdio MCP server (7 tools)',
        '',
        'Global flags: --url <baseUrl> --api-key <ls_...> --output json|text',
      ].join('\n') + '\n')
      return 0
    }

    if (cmd === 'doctor') {
      const health = await client.health()
      const projects = await client.listProjects()
      emitResult(
        { ok: true, baseUrl: client.baseUrl, health, projectCount: projects.length },
        outputMode,
        d => {
          const aiLabel = d.health?.aiEnabled
            ? 'configured'
            : (d.health?.aiStatus === 'CONFIGURED' ? 'no LLM key (heuristic)' : 'offline')
          return `OK ${d.baseUrl} · Projects: ${d.projectCount} · AI: ${aiLabel}`
        },
      )
      return 0
    }

    if (cmd === 'projects') {
      const projects = await client.listProjects()
      emitResult(
        projects,
        outputMode,
        list => list.map(p => `${p.id}  ${p.name}  (${p.baseUrl || 'draft'})`).join('\n') || 'No projects.',
      )
      return 0
    }

    if (cmd === 'plan') {
      if (!flags.project) throw new LoadSenseCliError('Missing --project <id>', 2, 'USAGE_ERROR')
      const res = await client.planTests(String(flags.project), { scope: typeof flags.scope === 'string' ? flags.scope : '' })
      emitResult(res, outputMode, r => r.assistantMessage?.content || 'Plan updated.')
      return 0
    }

    if (cmd === 'apply') {
      if (!flags.project) throw new LoadSenseCliError('Missing --project <id>', 2, 'USAGE_ERROR')
      const caseIds = typeof flags.cases === 'string' ? flags.cases.split(',').map(s => s.trim()).filter(Boolean) : null
      const res = await client.applyPlan(String(flags.project), { caseIds })
      emitResult(res, outputMode, r => `Applied plan to project ${r.project?.id || flags.project}`)
      return 0
    }

    if (cmd === 'run') {
      if (!flags.project) throw new LoadSenseCliError('Missing --project <id>', 2, 'USAGE_ERROR')
      const caseIds = typeof flags.cases === 'string' ? flags.cases.split(',').map(s => s.trim()).filter(Boolean) : null
      let suite = await client.startRun(String(flags.project), {
        caseIds,
        enableLoadProbe: Boolean(flags['load-probe']),
        gateRun: Boolean(flags['gate-run']),
      })
      if (flags.wait && suite?.id) {
        const timeoutMs = (Number(flags.timeout || 300) || 300) * 1000
        const deadline = Date.now() + timeoutMs
        while (!isTerminalRunStatus(suite.runStatus) && Date.now() < deadline) {
          await sleepImpl(1000)
          suite = await client.getSuite(suite.id)
        }
        if (!isTerminalRunStatus(suite.runStatus)) {
          throw new LoadSenseCliError(`Timed out waiting for suite ${suite.id} (last status: ${suite.runStatus})`, 5, 'WAIT_TIMEOUT')
        }
      }
      if (typeof flags.junit === 'string' && suite?.id) {
        const xml = await client.getJUnitXml(suite.id)
        await writeFile(flags.junit, xml, 'utf-8')
      }
      emitResult(
        suite,
        outputMode,
        s => `Suite ${s.id}: ${s.runStatus} (${s.passedCases}/${s.totalCases} passed, ${s.failedCases} failed)`,
      )
      if (!flags.wait) return 0
      if ((suite.totalCases || 0) === 0 && !flags['allow-empty']) {
        return 5
      }
      if (suite.runStatus === 'FAILED' || suite.runStatus === 'STOPPED' || (suite.failedCases || 0) > 0) {
        return 1
      }
      return 0
    }

    if (cmd === 'digest') {
      const suiteId = positional[1] || flags.suite
      if (!suiteId) throw new LoadSenseCliError('Missing <suiteId>', 2, 'USAGE_ERROR')
      const digest = await client.getDigest(String(suiteId))
      emitResult(digest, outputMode, d => `${d.suiteId}: ${d.passedCases}/${d.totalCases} passed (${d.passRate}%) · readiness=${d.releaseReadiness || 'N/A'}`)
      return 0
    }

    if (cmd === 'evidence') {
      const suiteId = positional[1] || flags.suite
      const caseId = flags.case
      if (!suiteId || !caseId) throw new LoadSenseCliError('Usage: loadsense evidence <suiteId> --case <caseId>', 2, 'USAGE_ERROR')
      const ev = await client.getCaseEvidence(String(suiteId), String(caseId))
      emitResult(ev, outputMode, e => `${e.caseId} [${e.status}]: ${e.failureSummary || 'OK'}`)
      return 0
    }

    if (cmd === 'knowledge') {
      if (!flags.project) throw new LoadSenseCliError('Missing --project <id>', 2, 'USAGE_ERROR')
      const items = await client.listKnowledge(String(flags.project))
      emitResult(items, outputMode, list => list.map(i => `[${i.status}] ${i.kind} ${i.scopePath} - ${i.title}`).join('\n') || 'No knowledge items.')
      return 0
    }

    throw new LoadSenseCliError(`Unknown command: ${cmd}`, 2, 'USAGE_ERROR')
  } catch (err) {
    const exitCode = err instanceof LoadSenseCliError ? err.exitCode : 5
    const code = err instanceof LoadSenseCliError ? err.code : 'ERROR'
    if (outputMode === 'json') {
      process.stderr.write(`${JSON.stringify({ ok: false, code, message: err?.message || String(err), exitCode })}\n`)
    } else {
      process.stderr.write(`Error [${code}]: ${err?.message || String(err)}\n`)
    }
    return exitCode
  }
}

const invokedDirectly = process.argv[1] && process.argv[1].endsWith('cli.mjs')
if (invokedDirectly) {
  runCli(process.argv.slice(2)).then(code => {
    if (process.argv[2] !== 'mcp') process.exit(code)
  })
}
