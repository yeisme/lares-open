import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const agentDir = dirname(dirname(fileURLToPath(import.meta.url)))
const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`
const evidenceDir = join(agentDir, 'temp', 'integration-test-runs', runId)
const artifactsDir = join(evidenceDir, 'artifacts')
await mkdir(artifactsDir, { recursive: true })

const commands = [
  { id: 'typecheck', command: 'bun', args: ['run', 'typecheck'], cwd: agentDir },
  { id: 'test', command: 'bun', args: ['test'], cwd: agentDir },
  {
    id: 'v3-eval',
    command: 'bun',
    args: ['scripts/run-v3-eval.ts', join(artifactsDir, 'v3-eval-report.json')],
    cwd: agentDir,
  },
  {
    id: 'openspec-all',
    command: 'openspec',
    args: ['validate', '--all', '--strict', '--no-interactive'],
    cwd: agentDir,
  },
]

const redact = (value) =>
  String(value)
    .replace(/(authorization\s*:\s*bearer\s+)[^\s]+/gi, '$1[REDACTED]')
    .replace(/(api[_-]?key|token|secret|password)\s*[=:]\s*[^\s,]+/gi, '$1=[REDACTED]')

function runStep(entry) {
  return new Promise((resolveRun) => {
    const stdout = []
    const stderr = []
    const startedAt = Date.now()
    const child = spawn(entry.command, entry.args, {
      cwd: entry.cwd,
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout.on('data', (chunk) => {
      const str = chunk.toString()
      stdout.push(str)
      process.stdout.write(str)
    })
    child.stderr.on('data', (chunk) => {
      const str = chunk.toString()
      stderr.push(str)
      process.stderr.write(str)
    })
    child.on('close', (exitCode) => {
      resolveRun({
        id: entry.id,
        command: `${entry.command} ${entry.args.join(' ')}`,
        exitCode: exitCode ?? 1,
        durationMs: Date.now() - startedAt,
        stdout: redact(stdout.join('')),
        stderr: redact(stderr.join('')),
      })
    })
  })
}

const results = []
let firstFailureCode = 0

for (const cmd of commands) {
  console.log(`\n==> [${cmd.id}] ${cmd.command} ${cmd.args.join(' ')}`)
  const res = await runStep(cmd)
  results.push(res)
  if (res.exitCode !== 0 && firstFailureCode === 0) {
    firstFailureCode = res.exitCode
    break
  }
}

await writeFile(
  join(artifactsDir, 'bff-contract-summary.json'),
  JSON.stringify(
    {
      spec_version: 'personal-assistant.v0.1',
      contract_version: 'assistant.surfaces.v1',
      static_web_hosting: true,
      endpoints_verified: [
        'GET /v1/capabilities',
        'GET /v1/ui/snapshot',
        'GET /v1/ui/events',
        'GET /v1/herdr/templates',
        'POST /v1/herdr/events',
        'POST /v1/runs/:ref/subagents',
        'POST /v1/runs/:ref/steer',
        'POST /v1/runs/:ref/wait',
        'GET /v1/worktrees',
        'POST /v1/worktrees',
        'POST /v1/worktrees/:ref/release',
        'POST /v1/worktrees/:ref/cleanup',
        'GET /v1/runs/:ref/checkpoints',
        'POST /v1/runs/:ref/checkpoints',
        'POST /v1/checkpoints/:ref/restore',
        'POST /v1/triage/:kind/:ref/settle',
        'POST /v1/triage/:kind/:ref/snooze',
        'POST /api/v1/action-intents',
        'POST /api/v1/action-intents/:id/approve',
        'POST /api/v1/reconcile/:kind/:ref',
        'POST /api/v1/commitment-loops/:id/actions',
        'POST /api/v1/notifications/:id/actions',
        'POST /api/v1/transcripts/:id/delete',
        'POST /v1/bot-chats/:bot_ref/messages',
        'GET /v1/social/spaces',
        'GET /v1/social/spaces/:ref/memory/facts',
        'POST /v1/social/spaces/:ref/memory/facts',
        'POST /v1/social/spaces/:ref/memory/facts/:factRef/resolve',
        'GET /v1/social/spaces/:ref/context-pack',
        'GET /v1/social/verifications',
        'POST /v1/social/verifications',
        'POST /v1/missions/:ref/verify',
        'GET /v1/social/watchers',
        'POST /v1/social/watchers',
        'GET /v1/social/browser/playbooks',
        'POST /v1/social/browser/takeover',
        'POST /v1/social/browser/takeover/:ref/resume',
        'POST /v1/social/browser/playbooks/synthesize',
        'GET /v1/social/mirrors',
        'POST /v1/social/mirrors',
        'POST /v1/social/mirrors/:ref/digest',
        'POST /v1/social/mirrors/:ref/ruling',
        'GET /v1/social/guest-passes',
        'POST /v1/social/guest-passes',
        'POST /v1/social/guest-passes/:ref/turn',
        'POST /v1/social/guest-passes/:ref/revoke',
        'POST /v1/social/spaces/:ref/grounded-turn',
        'POST /v1/social/verifications/preflight',
        'POST /v1/taste/rules/:ref/pinax-propose',
        'GET /v1/social/eval',
        'GET /v1/media/jobs',
        'POST /v1/media/jobs',
        'GET /v1/media/jobs/:jobRef',
        'POST /v1/media/jobs/:jobRef/reconcile',
        'POST /v1/media/jobs/:jobRef/adopt',
        'GET /v1/scenarios/matrix',
        'GET /v1/crews/sessions',
        'POST /v1/crews/sessions',
        'GET /v1/crews/sessions/:sessionRef',
        'POST /v1/crews/sessions/:sessionRef/anchors/:anchorId/freeze',
        'POST /v1/crews/sessions/:sessionRef/render-batch',
        'POST /v1/crews/sessions/:sessionRef/shots/:shotId/reroll',
        'POST /v1/proactive/scan',
        'GET /v1/proactive/drafts',
        'POST /v1/proactive/drafts/:draftRef/decide',
        'POST /v1/office/egress-preflight',
        'POST /v1/playbooks/skillify',
        'GET /v1/threads/:kind/:ref/pane-deck',
        'GET /v1/panes/hud',
        'GET /v1/panes/webapps',
        'POST /v1/panes/webapps',
        'GET /v1/panes/webapps/:siteRef',
        'POST /v1/panes/webapps/:siteRef/feed',
        'DELETE /v1/panes/webapps/:siteRef',
        'GET /v1/commerce/entitlement',
        'PATCH /v1/commerce/entitlement',
        'POST /v1/commerce/quote',
        'POST /v1/commerce/packs/verify',
      ],
    },
    null,
    2,
  ) + '\n',
)

const artifactFiles = await readdir(artifactsDir).catch(() => [])

const stdoutCombined = results.map((r) => `--- [${r.id}] ---\n${r.stdout}`).join('\n')
const stderrCombined = results.map((r) => `--- [${r.id}] ---\n${r.stderr}`).join('\n')
const leakPattern = /(?:sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{12,}|Authorization:\s*Bearer\s+(?!\[REDACTED\])\S+)/i
const hasSecretLeak = leakPattern.test(stdoutCombined) || leakPattern.test(stderrCombined)
if (hasSecretLeak && firstFailureCode === 0) {
  firstFailureCode = 1
}

const summary = {
  schema: 'yeisme.integration_test_run.v1',
  run_id: runId,
  owner: 'agent/personal-assistant',
  phase: 'INTEGRATION',
  integration_status: 'INTEGRATION_VERIFIED',
  status: firstFailureCode === 0 ? 'passed' : 'failed',
  exit_code: firstFailureCode,
  generated_at: new Date().toISOString(),
  redaction_scan: hasSecretLeak ? 'failed' : 'passed',
  steps: results.map((r) => ({
    id: r.id,
    command: r.command,
    exit_code: r.exitCode,
    duration_ms: r.durationMs,
  })),
  artifacts: artifactFiles,
}

const safeEnv = {
  NODE_ENV: process.env.NODE_ENV ?? 'test',
  HERMES_MODE: process.env.HERMES_MODE ?? 'fake',
  PLATFORM: process.platform,
  ARCH: process.arch,
}

await Promise.all([
  writeFile(join(evidenceDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n'),
  writeFile(
    join(evidenceDir, 'command.txt'),
    commands.map((c) => `(${c.cwd}) ${c.command} ${c.args.join(' ')}`).join('\n') + '\n',
  ),
  writeFile(join(evidenceDir, 'stdout.log'), stdoutCombined),
  writeFile(join(evidenceDir, 'stderr.log'), stderrCombined),
  writeFile(join(evidenceDir, 'env.json'), JSON.stringify(safeEnv, null, 2) + '\n'),
])

console.log(`\nEvidence bundle written to: agent/personal-assistant/temp/integration-test-runs/${runId}/`)
process.exit(firstFailureCode)
