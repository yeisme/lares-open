#!/usr/bin/env node
/**
 * Render packaging/homebrew/lares.rb from a release version and SHA256SUMS.txt.
 * Fails closed if any required darwin/linux arm64/amd64 artifact checksum is missing or invalid.
 */
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'

const REQUIRED_ARTIFACTS = {
  darwinArm64: 'lares-node-darwin-arm64.tar.gz',
  darwinAmd64: 'lares-node-darwin-amd64.tar.gz',
  linuxArm64: 'lares-node-linux-arm64.tar.gz',
  linuxAmd64: 'lares-node-linux-amd64.tar.gz',
}

const HEX64_RE = /^[0-9a-f]{64}$/i
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

function usage() {
  console.error(
    'Usage:\n' +
      '  node scripts/render-homebrew.mjs --version <x.y.z> --checksums <SHA256SUMS.txt> [--out <path>] [--repo <owner/repo>]\n' +
      '  node scripts/render-homebrew.mjs --self-test'
  )
}

export function parseChecksums(content) {
  const map = new Map()
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line)
    if (!match) continue
    const hash = match[1].toLowerCase()
    const file = basename(match[2].trim())
    if (map.has(file) && map.get(file) !== hash) {
      throw new Error(`Conflicting SHA-256 entries for ${file}`)
    }
    map.set(file, hash)
  }
  return map
}

export function renderFormula({ version, checksumsText, repo = 'yeisme/lares' }) {
  const normalizedVersion = String(version ?? '').replace(/^v/, '').trim()
  if (!SEMVER_RE.test(normalizedVersion)) {
    throw new Error(`Invalid release version: "${version}"`)
  }
  if (!REPO_RE.test(repo)) {
    throw new Error(`Invalid repository slug: "${repo}"`)
  }

  const checksums = parseChecksums(String(checksumsText ?? ''))
  const resolved = {}
  for (const [key, filename] of Object.entries(REQUIRED_ARTIFACTS)) {
    const hash = checksums.get(filename)
    if (!hash || !HEX64_RE.test(hash)) {
      throw new Error(`Missing or invalid 64-hex SHA-256 checksum for required artifact: ${filename}`)
    }
    resolved[key] = hash.toLowerCase()
  }

  return `class Lares < Formula
  desc "Lares multi-machine agent control plane node CLI"
  homepage "https://github.com/${repo}"
  version "${normalizedVersion}"
  license "MIT"

  on_macos do
    on_arm do
      url "https://github.com/${repo}/releases/download/v#{version}/${REQUIRED_ARTIFACTS.darwinArm64}"
      sha256 "${resolved.darwinArm64}"
    end
    on_intel do
      url "https://github.com/${repo}/releases/download/v#{version}/${REQUIRED_ARTIFACTS.darwinAmd64}"
      sha256 "${resolved.darwinAmd64}"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/${repo}/releases/download/v#{version}/${REQUIRED_ARTIFACTS.linuxArm64}"
      sha256 "${resolved.linuxArm64}"
    end
    on_intel do
      url "https://github.com/${repo}/releases/download/v#{version}/${REQUIRED_ARTIFACTS.linuxAmd64}"
      sha256 "${resolved.linuxAmd64}"
    end
  end

  def install
    os = OS.mac? ? "darwin" : "linux"
    arch = Hardware::CPU.arm? ? "arm64" : "amd64"
    bin.install "lares-node-#{os}-#{arch}" => "lares-node"
  end

  test do
    output = shell_output("#{bin}/lares-node version")
    assert_match version.to_s, output
    assert_match "lares.node.v1", output
  end
end
`
}

function runSelfTest() {
  const mockChecksums = [
    `${'a'.repeat(64)}  ./release-assets/lares-node-darwin-arm64.tar.gz`,
    `${'b'.repeat(64)} *lares-node-darwin-amd64.tar.gz`,
    `${'c'.repeat(64)}  lares-node-linux-arm64.tar.gz`,
    `${'D'.repeat(64)}  lares-node-linux-amd64.tar.gz`,
    `${'e'.repeat(64)}  lares-node-windows-amd64.zip`,
  ].join('\n')

  const rendered = renderFormula({
    version: 'v0.1.0',
    checksumsText: mockChecksums,
    repo: 'yeisme/lares',
  })

  assert.equal(rendered.includes('REPLACE_WITH'), false, 'formula must contain zero placeholder strings')
  assert.ok(rendered.includes('class Lares < Formula'))
  assert.ok(rendered.includes('version "0.1.0"'))
  assert.ok(rendered.includes('license "MIT"'))
  assert.ok(rendered.includes(`sha256 "${'a'.repeat(64)}"`))
  assert.ok(rendered.includes(`sha256 "${'b'.repeat(64)}"`))
  assert.ok(rendered.includes(`sha256 "${'c'.repeat(64)}"`))
  assert.ok(rendered.includes(`sha256 "${'d'.repeat(64)}"`))
  assert.ok(rendered.includes('bin.install "lares-node-#{os}-#{arch}" => "lares-node"'))

  // Fail-closed assertions: missing artifact and invalid hex must throw.
  assert.throws(
    () =>
      renderFormula({
        version: '0.1.0',
        checksumsText: `${'a'.repeat(64)}  lares-node-darwin-arm64.tar.gz\n`,
      }),
    /Missing or invalid 64-hex SHA-256/
  )
  assert.throws(
    () =>
      renderFormula({
        version: '0.1.0',
        checksumsText: [
          `not-a-valid-hash  lares-node-darwin-arm64.tar.gz`,
          `${'b'.repeat(64)}  lares-node-darwin-amd64.tar.gz`,
          `${'c'.repeat(64)}  lares-node-linux-arm64.tar.gz`,
          `${'d'.repeat(64)}  lares-node-linux-amd64.tar.gz`,
        ].join('\n'),
      }),
    /Missing or invalid 64-hex SHA-256/
  )

  console.log('render-homebrew self-test passed (roundtrip + fail-closed checks)')
}

function parseArgs(argv) {
  const opts = { repo: 'yeisme/lares', selfTest: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--self-test') {
      opts.selfTest = true
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true
    } else if (arg === '--version' && argv[i + 1]) {
      opts.version = argv[++i]
    } else if (arg.startsWith('--version=')) {
      opts.version = arg.slice('--version='.length)
    } else if (arg === '--checksums' && argv[i + 1]) {
      opts.checksums = argv[++i]
    } else if (arg.startsWith('--checksums=')) {
      opts.checksums = arg.slice('--checksums='.length)
    } else if (arg === '--out' && argv[i + 1]) {
      opts.out = argv[++i]
    } else if (arg.startsWith('--out=')) {
      opts.out = arg.slice('--out='.length)
    } else if (arg === '--repo' && argv[i + 1]) {
      opts.repo = argv[++i]
    } else if (arg.startsWith('--repo=')) {
      opts.repo = arg.slice('--repo='.length)
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`)
    }
  }
  return opts
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    usage()
    process.exit(0)
  }
  if (opts.selfTest) {
    runSelfTest()
    return
  }
  if (!opts.version || !opts.checksums) {
    usage()
    process.exit(2)
  }
  const checksumsText = readFileSync(resolve(opts.checksums), 'utf8')
  const formula = renderFormula({
    version: opts.version,
    checksumsText,
    repo: opts.repo,
  })
  if (opts.out) {
    const outPath = resolve(opts.out)
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, formula, 'utf8')
    console.log(`Rendered Homebrew formula to ${outPath}`)
  } else {
    process.stdout.write(formula)
  }
}

const isEntry = process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname
if (isEntry) {
  try {
    main()
  } catch (err) {
    console.error(`render-homebrew error: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}
