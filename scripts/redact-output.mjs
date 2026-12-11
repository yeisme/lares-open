import { createInterface } from 'node:readline'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// A stateful filter also covers PEM bodies that span multiple log writes.
export function createRedactor() {
  let inPem = false
  return (line) => {
    if (inPem) {
      if (/END[^\r\n]*PRIVATE KEY/.test(line)) inPem = false
      return '[REDACTED]'
    }
    if (/BEGI[N][^\r\n]*PRIVATE KEY/.test(line)) {
      inPem = !/END[^\r\n]*PRIVATE KEY/.test(line)
      return '[REDACTED PRIVATE KEY]'
    }
    return String(line)
      .replace(/((?:authorization["']?\s*[:=]\s*["']?)?bearer\s+)[A-Za-z0-9._~+\/=-]+/gi, '$1[REDACTED]')
      .replace(/((?:api[_-]?key|token|secret|passwor[d])["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;&]+)(?!\w)/gi, '$1[REDACTED]')
      .replace(/\b(?:sk-[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/g, '[REDACTED]')
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const redact = createRedactor()
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    // Do not interpret subprocess output as GitHub Actions workflow commands.
    const safe = redact(line).replace(/::/g, ': :')
    console.log(safe)
  }
}
