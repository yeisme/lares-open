import { execFileSync, spawn } from 'node:child_process'
import { access, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import { classifyFailures, readFailures } from './classify-failure.mjs'
import { createRedactor } from './redact-output.mjs'
import { freeLoopbackPort } from './free-loopback-port.mjs'

const laresDir = process.cwd()
const rootDir = resolve(laresDir, '../..')
const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`
const evidenceDir = join(laresDir, 'temp', 'integration-test-runs', runId)
const artifactsDir = join(evidenceDir, 'artifacts')
await mkdir(artifactsDir, { recursive: true })

const vitestStep = (id, workspace, script) => {
  const cwd = join(laresDir, workspace)
  const report = join(evidenceDir, id + '-vitest.json')
  return { id, cwd, report, command: 'bun', args: ['run', script, '--reporter=default', '--reporter=json', '--outputFile.json=' + report] }
}

const commands = [
  { id: 'docs-index', command: 'node', args: ['scripts/check-docs.mjs'], cwd: laresDir },
  { id: 'typecheck', command: 'bun', args: ['run', 'typecheck'], cwd: laresDir },
  { id: 'lint', command: 'bun', args: ['run', 'lint'], cwd: laresDir },
  { id: 'test-server', command: 'bun', args: ['run', 'test:server'], cwd: laresDir },
  // Mirror test:client so each Vitest workspace can return a machine-readable failure list.
  vitestStep('test-client', 'apps/web', 'test:unit'),
  vitestStep('test-client-mobile', 'apps/mobile', 'test'),
  vitestStep('test-client-dsh-plugin', 'packages/dsh-plugin', 'test'),
  { id: 'test-go', command: 'bun', args: ['run', 'test:go'], cwd: laresDir },
  { id: 'build', command: 'bun', args: ['run', 'build'], cwd: laresDir },
  {
    id: 'e2e-axe-matrix',
    command: 'bun',
    args: [
      'run',
      '--cwd',
      'apps/web',
      'test:e2e',
      'tests/e2e/lares-ia.spec.ts',
      'tests/e2e/lares-daily-v4.spec.ts',
      'tests/e2e/channels.spec.ts',
      'tests/e2e/steward.spec.ts',
      'tests/e2e/steward-daily.spec.ts',
      'tests/e2e/ecosystem-jobs.spec.ts',
      'tests/e2e/bots-v4-contract.spec.ts',
      'tests/e2e/preview-origin-isolation.spec.ts',
      'tests/e2e/bots-persona-market.spec.ts',
      'tests/e2e/proactive-sync.spec.ts',
      'tests/e2e/proactive-governance.spec.ts',
      'tests/e2e/bot-deck-stress.spec.ts',
      'tests/e2e/herdr-takeover.spec.ts',
      'tests/e2e/diff-fallback.spec.ts',
      'tests/e2e/plugin-uninstall.spec.ts',
      'tests/e2e/viewport-matrix.spec.ts',
      'tests/e2e/four-state.spec.ts',
      'tests/e2e/reduced-motion.spec.ts',
      'tests/e2e/contrast-axe.spec.ts',
    ],
    cwd: laresDir,
    env: { PA_E2E_PORT: process.env.PA_E2E_PORT ?? String(await freeLoopbackPort()), PA_E2E_ARTIFACTS_DIR: artifactsDir },
  },
  { id: 'openspec-all', command: 'openspec', args: ['validate', '--all', '--strict', '--no-interactive'], cwd: laresDir, optional: 'PATH' },
  { id: 'skills-profile', command: 'scripts/skills.sh', args: ['profile', 'validate', 'agent/lares'], cwd: rootDir, optional: 'checkout' },
]

async function missingTool(entry) {
  if (!entry.optional) return null
  if (entry.optional === 'PATH') {
    const probe = execFileSync('sh', ['-c', 'command -v "$1" || true', 'sh', entry.command], { encoding: 'utf8' })
    return probe.trim() ? null : entry.command + ' not found on PATH'
  }
  try {
    await access(join(entry.cwd, entry.command), constants.X_OK)
    return null
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return entry.command + ' not present in standalone checkout'
  }
}

function runStep(entry) {
  return new Promise((resolveRun) => {
    const stdout = []
    const stderr = []
    const startedAt = Date.now()
    const child = spawn(entry.command, entry.args, {
      cwd: entry.cwd,
      env: { ...process.env, ...(entry.env ?? {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const capture = (input, lines, stream) => {
      const redact = createRedactor()
      return (async () => {
        for await (const line of createInterface({ input, crlfDelay: Infinity })) {
          const safe = redact(line) + '\n'
          lines.push(safe)
          stream.write(safe)
        }
      })()
    }
    const streams = [capture(child.stdout, stdout, process.stdout), capture(child.stderr, stderr, process.stderr)]
    child.on('error', (error) => {
      const safe = createRedactor()(error.message) + '\n'
      stderr.push(safe)
      process.stderr.write(safe)
    })
    child.on('close', async (code) => {
      await Promise.all(streams)
      const exitCode = code ?? 1
      resolveRun({
        id: entry.id,
        command: [entry.command, ...entry.args].join(' '),
        status: exitCode === 0 ? 'passed' : 'failed',
        exitCode,
        durationMs: Date.now() - startedAt,
        stdout: stdout.join(''),
        stderr: stderr.join(''),
      })
    })
  })
}

const missing = new Map()
for (const cmd of commands) {
  const reason = await missingTool(cmd)
  if (!reason) continue
  const command = [cmd.command, ...cmd.args].join(' ')
  missing.set(cmd.id, { id: cmd.id, command, status: 'skipped', exitCode: null, durationMs: 0, reason, stdout: reason + '\n', stderr: '' })
}

const results = []
let firstFailureCode = 0
let failureTriage = null

for (const cmd of commands) {
  const command = [cmd.command, ...cmd.args].join(' ')
  console.log('\n==> [' + cmd.id + '] ' + command)
  const skipped = missing.get(cmd.id)
  if (skipped) {
    console.log('SKIPPED: ' + skipped.reason)
    results.push(skipped)
    continue
  }
  const res = await runStep(cmd)
  results.push(res)
  if (res.exitCode !== 0) {
    firstFailureCode = res.exitCode
    failureTriage = { step: cmd.id, classification: 'not_applicable', files: [] }
    if (cmd.report) {
      try {
        const files = await readFailures(cmd.report)
        const redact = createRedactor()
        const diagnostics = { write: (value) => {
          const safe = value.split('\n').map(redact).join('\n')
          res.stderr += safe
          process.stderr.write(safe)
        } }
        failureTriage = { step: cmd.id, ...classifyFailures(files, cmd.cwd, diagnostics) }
      } catch (error) {
        failureTriage = { step: cmd.id, classification: 'triage_unavailable', reason: createRedactor()(error.message), files: [] }
      }
    }
    console.log('Failure triage: ' + failureTriage.classification)
  }
  if (cmd.report) await rm(cmd.report, { force: true })
  if (firstFailureCode) break
}

// Record unavailable optional tools even when an earlier gate stops execution.
for (const [id, skipped] of missing) {
  if (!results.some((step) => step.id === id)) {
    console.log('SKIPPED [' + id + ']: ' + skipped.reason)
    results.push(skipped)
  }
}

const artifactFiles = await readdir(artifactsDir).catch(() => [])
// 证据包绑定源码状态：没有 commit 与 dirty 标记时，无法证明 verify 跑在哪棵树上。
const gitState = await (async () => {
  const read = async (args) => {
    try {
      const out = execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      return out.trim()
    } catch {
      return undefined
    }
  }
  const sha = await read(['rev-parse', 'HEAD'])
  const porcelain = await read(['status', '--porcelain'])
  return {
    commit: sha ?? null,
    dirty: porcelain === undefined ? null : porcelain.length > 0,
    ...(sha === undefined ? { note: 'git_unavailable' } : {}),
  }
})()
const summary = {
  schema: 'yeisme.integration_test_run.v1',
  run_id: runId,
  owner: 'agent/lares',
  phase: 'INTEGRATION',
  status: firstFailureCode === 0 ? 'passed' : 'failed',
  exit_code: firstFailureCode,
  git: gitState,
  commands: results.map(({ stdout, stderr, ...step }) => step),
  failure_triage: failureTriage,
  artifacts: artifactFiles,
}

await writeFile(join(evidenceDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`)
await writeFile(join(evidenceDir, 'command.txt'), results.map((r) => r.command).join('\n') + '\n')
await writeFile(join(evidenceDir, 'stdout.log'), results.map((r) => `=== ${r.id} ===\n${r.stdout}`).join('\n'))
await writeFile(join(evidenceDir, 'stderr.log'), results.map((r) => `=== ${r.id} ===\n${r.stderr}`).join('\n'))
await writeFile(join(evidenceDir, 'env.json'), `${JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch }, null, 2)}\n`)

console.log(`\nEvidence bundle written to: agent/lares/temp/integration-test-runs/${runId}/`)
process.exit(firstFailureCode)
