import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'

const root = resolve(new URL('..', import.meta.url).pathname)
const docsRoot = join(root, 'docs')
const docs = []

async function walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) await walk(path)
    else if (entry.name.endsWith('.md')) docs.push(relative(root, path))
  }
}

await walk(docsRoot)
const readme = await readFile(join(docsRoot, 'README.md'), 'utf8')
const links = [...readme.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)]
  .map((match) => match[1])
  .filter((link) => !link.includes('://'))
const normalize = (value) => resolve(docsRoot, value.replace(/^\.\//, ''))
const metadata = /^(?:status: (?:draft|frozen|superseded)\n)(?:owner: \S+\n)(?:updated: \d{4}-\d{2}-\d{2}\n)(?:openspec: .+)$/
const missingFromIndex = docs.filter((path) => path !== 'docs/README.md' && !links.some((link) => normalize(link) === resolve(root, path)))
const brokenLinks = links.filter((link) => !existsSync(normalize(link)))
const missingFrontMatter = (await Promise.all(docs.map(async (path) => {
  const firstFour = (await readFile(join(root, path), 'utf8')).split('\n').slice(0, 4).join('\n')
  return metadata.test(firstFour) ? null : path
}))).filter((path) => path !== null)

if (missingFromIndex.length || brokenLinks.length || missingFrontMatter.length) {
  if (missingFromIndex.length) console.error('Docs missing from README:', missingFromIndex.join(', '))
  if (brokenLinks.length) console.error('README links missing targets:', brokenLinks.join(', '))
  if (missingFrontMatter.length) console.error('Docs missing four-line front matter:', missingFrontMatter.join(', '))
  process.exit(1)
}

console.log('docs index ok: ' + docs.length + ' markdown files, ' + links.length + ' links')
