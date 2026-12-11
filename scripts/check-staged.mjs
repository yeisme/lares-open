import { execFileSync, spawnSync } from 'node:child_process'

const git = (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
const staged = git(['diff', '--cached', '--name-only', '--no-renames', '-z']).split('\0').filter(Boolean)
const fail = (message, paths = []) => {
  console.error('pre-commit: ' + message)
  for (const path of paths) console.error('  ' + JSON.stringify(path))
  process.exit(1)
}

if (process.env.LARES_WRITE_SCOPE !== undefined) {
  const scopes = process.env.LARES_WRITE_SCOPE.split(',').map((scope) => scope.trim().replace(/^\.\//, '').replace(/\/+$/, '')).filter(Boolean)
  const outside = staged.filter((path) => !scopes.some((scope) => path === scope || path.startsWith(scope + '/')))
  if (outside.length) fail('paths outside LARES_WRITE_SCOPE:', outside)
} else if (staged.length > 50 && process.env.LARES_CONFIRM_LARGE_COMMIT !== '1') {
  fail(staged.length + ' staged paths without LARES_WRITE_SCOPE. Review git diff --cached --name-status and confirm with LARES_CONFIRM_LARGE_COMMIT=1.')
}

const added = git(['diff', '--cached', '--name-only', '--no-renames', '--diff-filter=ACMT', '-z']).split('\0').filter(Boolean)
const artifacts = added.filter((path) => /(?:^|\/)(?:dist|temp|node_modules|test-results)\//.test(path) || /\.log$/i.test(path))
if (artifacts.length) fail('staged build or runtime artifacts:', artifacts)

const testPath = /(?:^|\/)(?:__tests__|tests?|specs?)(?:\/|$)|(?:^|[._-])(?:test|spec)(?=[.\/-]|$)/i
const fakeValue = /example|test|fixture|fake|dummy|placeholder|change-me|xxx|abcdefghij/i
const credentialPatterns = [
  /BEGI[N][^\r\n]*PRIVATE KEY/g,
  /\bsk-(?:(?:ant|proj)-)?[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g,
  /\bghp_[A-Za-z0-9]{30,}\b/g,
  /\bxox[bp]-[A-Za-z0-9-]{20,}(?![A-Za-z0-9-])/g,
  /\bAIza[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/g,
  /\bglpat-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g,
  /\bAuthorization:\s*Bearer\s+([A-Za-z0-9._~+\/=-]{24,})/gi,
]
// Match opaque tokens and hex strings only next to a credential key, so ordinary digests and SHAs stay valid.
const credentialAssignment = /(?<![\w$-])(?:api[_-]?(?:key|token)|access[_-]?token|(?:secret|private)[_-]?key|auth[_-]?token|bearer)['"]?\s*[:=]\s*(?:(?<quote>['"\x60])(?<quoted>[A-Za-z0-9._~+\/=-]{24,})\k<quote>|(?<bare>[A-Za-z0-9_-]{24,})(?![\w$./~+=-]))/gi

function hasCredential(line) {
  for (const match of line.matchAll(credentialAssignment)) {
    if (!fakeValue.test(match.groups.quoted ?? match.groups.bare)) return true
  }
  return credentialPatterns.some((pattern) => Array.from(line.matchAll(pattern)).some((match) => !fakeValue.test(match[1] ?? match[0])))
}

const suspicious = []
for (const path of added) {
  if (testPath.test(path)) continue
  const patch = git(['--literal-pathspecs', 'diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-renames', '--unified=0', '--', path])
  const lines = patch.split('\n')
  let inHunk = false
  for (const line of lines) {
    if (line.startsWith('@@ ')) inHunk = true
    if (!inHunk || !line.startsWith('+')) continue
    if (hasCredential(line)) {
      suspicious.push(path)
      break
    }
  }
}
if (suspicious.length) fail('possible staged credentials (values withheld):', suspicious)

// commit-msg validates the final subject after Git has prepared it.
const whitespace = spawnSync('git', ['diff', '--cached', '--check'], { stdio: 'pipe' })
if (whitespace.status !== 0) {
  // git diff --check can echo source lines, so report the location only.
  const locations = String(whitespace.stdout ?? '').split('\n').filter((line) => line && !line.startsWith('+'))
  fail('staged whitespace check failed:', locations)
}
