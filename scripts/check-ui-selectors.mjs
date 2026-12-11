import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const rootDir = process.cwd()

function walk(dir, acc = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist' || entry === 'temp' || entry.startsWith('.')) continue
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) {
      walk(full, acc)
    } else {
      acc.push(full)
    }
  }
  return acc
}

const files = [
  ...walk(join(rootDir, 'packages')),
  ...walk(join(rootDir, 'apps/web/src')),
]

// 令牌镜像：唯一允许出现十六进制颜色的 TS 文件，tokens.test.ts 逐值比对 tailwind.css
const HEX_ALLOWLIST = new Set(['packages/tokens/src/colors.ts'])

const errors = []

for (const file of files) {
  const rel = relative(rootDir, file)
  if (file.endsWith('.css')) {
    if (rel !== 'apps/web/src/styles/tailwind.css') {
      errors.push(`${rel}: Disallowed extra CSS file; keep tokens in apps/web/src/styles/tailwind.css`)
    } else {
      const css = readFileSync(file, 'utf8')
      const lines = css.split('\n')
      lines.forEach((line, idx) => {
        const trimmed = line.trim()
        if (/^\.[a-zA-Z0-9_-]+/.test(trimmed) && !trimmed.startsWith('.dark')) {
          errors.push(`${rel}:${idx + 1}: Disallowed page-level naked CSS selector "${trimmed}"`)
        }
      })
    }
  }

  if (file.endsWith('.tsx') || file.endsWith('.ts')) {
    const src = readFileSync(file, 'utf8')
    const lines = src.split('\n')
    lines.forEach((line, idx) => {
      if (!HEX_ALLOWLIST.has(rel) && /#[0-9a-fA-F]{3,8}\b/.test(line)) {
        errors.push(`${rel}:${idx + 1}: Hardcoded hex color in TS/TSX is forbidden; use semantic tokens`)
      }
    })
  }
}

if (errors.length > 0) {
  console.error('UI style & token gate failed:')
  for (const err of errors) console.error(' -', err)
  process.exit(1)
}
console.log('UI style & token gate passed (0 naked selectors, 0 hardcoded hex colors).')
