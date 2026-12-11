import { spawnSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export async function readFailures(report) {
  const { testResults } = JSON.parse(await readFile(report, 'utf8'))
  if (!Array.isArray(testResults)) throw new Error('Expected Vitest JSON testResults')
  return testResults.filter((test) => test.status === 'failed' ||
    test.assertionResults?.some((assertion) => assertion.status === 'failed')).map((test) => test.name)
}

export function classifyFailures(files, cwd, diagnostics = process.stderr) {
  const results = []
  for (const file of new Set(files.map((name) => resolve(cwd, name)))) {
    const name = relative(cwd, file)
    if (!name || name === '..' || name.startsWith('../') || isAbsolute(name)) {
      throw new Error('Failing test file is outside the Vitest workspace')
    }
    // On s101 load varies from 20–90. capability-gating.test.tsx failed during a
    // parallel run and passed 15/15 solo, correcting an earlier Bots regression diagnosis.
    diagnostics.write('Solo Vitest: ' + name + '\n')
    const solo = spawnSync('bunx', ['--no-install', 'vitest', 'run', '--no-file-parallelism', './' + name], {
      cwd,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    })
    const output = (solo.stdout ?? '') + (solo.stderr ?? '')
    diagnostics.write(output)
    if (solo.error) diagnostics.write(solo.error.message + '\n')
    const soloExitCode = solo.status ?? 1
    results.push({ file: name, classification: soloExitCode === 0 ? 'flaky_not_regression' : 'real_regression', solo_exit_code: soloExitCode })
  }
  const totals = { flaky_not_regression: 0, real_regression: 0 }
  for (const result of results) totals[result.classification]++
  const classification = !results.length ? 'no_failed_files' : totals.real_regression ? 'real_regression' : 'flaky_not_regression'
  return { classification, totals, files: results }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let cwd = fileURLToPath(new URL('../apps/web', import.meta.url))
  let output
  const supplied = []
  const args = process.argv.slice(2)
  try {
    while (args.length) {
      const arg = args.shift()
      if (arg === '--') { supplied.push(...args); break }
      if (['--cwd', '--output', '--vitest-json'].includes(arg)) {
        const value = args.shift()
        if (!value) throw new Error('Missing argument for ' + arg)
        if (arg === '--cwd') cwd = resolve(value)
        if (arg === '--output') output = value
        if (arg === '--vitest-json') supplied.push(...await readFailures(value))
      } else if (arg.startsWith('-')) {
        throw new Error('Unknown option ' + arg)
      } else {
        supplied.push(arg)
      }
    }
    const json = JSON.stringify(classifyFailures(supplied, cwd), null, 2) + '\n'
    if (output) await writeFile(output, json)
    else process.stdout.write(json)
  } catch (error) {
    console.error('classify-failure: ' + error.message)
    process.exitCode = 1
  }
}
