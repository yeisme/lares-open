#!/usr/bin/env node
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

const assetsDir = join(process.cwd(), 'apps/web/dist/assets')
const files = readdirSync(assetsDir)
const jsFiles = files.filter((f) => f.endsWith('.js'))
const cssFiles = files.filter((f) => f.endsWith('.css'))

const MAX_ENTRY_RAW_KB = 500
const MAX_ENTRY_GZIP_KB = 250
const MAX_TOTAL_CSS_KB = 250

const mainJs = jsFiles
  .filter((f) => f.startsWith('index-'))
  .map((f) => {
    const buf = readFileSync(join(assetsDir, f))
    return {
      file: f,
      rawKb: +(buf.length / 1024).toFixed(1),
      gzipKb: +(gzipSync(buf).length / 1024).toFixed(1),
    }
  })

const totalCssKb = +cssFiles
  .reduce((acc, f) => acc + statSync(join(assetsDir, f)).size / 1024, 0)
  .toFixed(1)

const violations = []
for (const chunk of mainJs) {
  if (chunk.rawKb > MAX_ENTRY_RAW_KB) {
    violations.push(`Entry JS chunk ${chunk.file} is ${chunk.rawKb} kB (limit ${MAX_ENTRY_RAW_KB} kB)`)
  }
  if (chunk.gzipKb > MAX_ENTRY_GZIP_KB) {
    violations.push(`Entry JS chunk ${chunk.file} gzip is ${chunk.gzipKb} kB (limit ${MAX_ENTRY_GZIP_KB} kB)`)
  }
}
if (totalCssKb > MAX_TOTAL_CSS_KB) {
  violations.push(`Total CSS is ${totalCssKb} kB (limit ${MAX_TOTAL_CSS_KB} kB)`)
}

console.log('Bundle budget report:', { mainJs, totalCssKb, chunkCount: jsFiles.length })
if (violations.length > 0) {
  console.error('Bundle budget violations:\n' + violations.map((v) => `- ${v}`).join('\n'))
  process.exit(1)
}
console.log('Bundle budget gate passed.')
