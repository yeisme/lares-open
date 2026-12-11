/**
 * 手写的极小代码着色器（只读展示用，不引入任何编辑器 / 高亮库）。
 * 逐行切成 token：关键字 / 字符串 / 注释 / 数字 / diff 增删；其余原样。颜色由调用方按 kind 映射到语义 token class。
 */
export type TokenKind = 'plain' | 'keyword' | 'string' | 'comment' | 'number' | 'add' | 'del' | 'meta'
export interface CodeToken {
  text: string
  kind: TokenKind
}

const KW_JS = 'const let var function return if else for while do switch case break continue new class extends import from export default async await try catch finally throw typeof instanceof in of interface type enum implements public private readonly static null undefined true false this void yield'
const KW_PY = 'def class return if elif else for while in not and or is import from as with try except finally raise pass break continue lambda None True False yield async await global nonlocal assert del'
const KW_SH = 'if then else elif fi for while do done case esac function in return export local echo cd exit set unset source'
const KW_JSON = 'true false null'

const set = (s: string) => new Set(s.split(' '))
const LANGS: Record<string, { kw: Set<string>; line: string | null; hashComment?: boolean }> = {
  js: { kw: set(KW_JS), line: '//' },
  py: { kw: set(KW_PY), line: '#' },
  sh: { kw: set(KW_SH), line: '#' },
  json: { kw: set(KW_JSON), line: null },
}
const ALIAS: Record<string, string> = {
  ts: 'js', tsx: 'js', jsx: 'js', javascript: 'js', typescript: 'js', mjs: 'js', cjs: 'js',
  python: 'py', bash: 'sh', shell: 'sh', zsh: 'sh', console: 'sh', jsonc: 'json',
}

export function normalizeLang(lang?: string): string | null {
  if (!lang) return null
  const l = lang.trim().toLowerCase()
  const k = ALIAS[l] ?? l
  return k === 'diff' || k === 'patch' ? 'diff' : k in LANGS ? k : null
}

const push = (out: CodeToken[], text: string, kind: TokenKind) => {
  if (!text) return
  const last = out[out.length - 1]
  if (last && last.kind === kind) last.text += text
  else out.push({ text, kind })
}

/** 把一行代码切成 token；未知语言返回单个 plain token。 */
export function highlightLine(line: string, lang?: string): CodeToken[] {
  const k = normalizeLang(lang)
  if (k === null) return [{ text: line, kind: 'plain' }]
  if (k === 'diff') {
    if (/^(\+\+\+|---|diff |index )/.test(line)) return [{ text: line, kind: 'meta' }]
    if (line.startsWith('@@')) return [{ text: line, kind: 'meta' }]
    if (line.startsWith('+')) return [{ text: line, kind: 'add' }]
    if (line.startsWith('-')) return [{ text: line, kind: 'del' }]
    return [{ text: line, kind: 'plain' }]
  }
  const def = LANGS[k]!
  const out: CodeToken[] = []
  let i = 0
  while (i < line.length) {
    const rest = line.slice(i)
    if (def.line && rest.startsWith(def.line) && (def.line !== '#' || i === 0 || /\s/.test(line[i - 1]!))) {
      push(out, rest, 'comment')
      break
    }
    const c = line[i]!
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1
      while (j < line.length && line[j] !== c) j += line[j] === '\\' ? 2 : 1
      push(out, line.slice(i, Math.min(j + 1, line.length)), 'string')
      i = Math.min(j + 1, line.length)
      continue
    }
    const num = /^-?\d[\d_]*(\.\d+)?([eE][+-]?\d+)?\b/.exec(rest)
    if (num && (i === 0 || !/[\w$]/.test(line[i - 1]!))) {
      push(out, num[0], 'number')
      i += num[0].length
      continue
    }
    const word = /^[A-Za-z_$][\w$]*/.exec(rest)
    if (word) {
      push(out, word[0], def.kw.has(word[0]) ? 'keyword' : 'plain')
      i += word[0].length
      continue
    }
    push(out, c, 'plain')
    i++
  }
  return out
}

/** token 种类 -> 语义 token class（无字面颜色） */
export const TOKEN_CLASS: Record<TokenKind, string> = {
  plain: '',
  keyword: 'text-syntax-keyword font-medium',
  string: 'text-syntax-string',
  comment: 'italic text-syntax-comment',
  number: 'text-syntax-number',
  add: 'text-success bg-success/10',
  del: 'text-destructive bg-destructive/10',
  meta: 'text-syntax-type',
}
