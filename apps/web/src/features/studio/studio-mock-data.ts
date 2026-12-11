/**
 * Studio `?mode=mock` Architecture Spec + live document statistics (Lane D · items 7–8).
 * Mock content is only used when the URL explicitly carries `?mode=mock`.
 */

export interface DocumentStats {
  words: number
  chars: number
  lines: number
  headings: number
  blocks: number
  readingTimeMin: number
}

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/gu
const WORD_RE = /[A-Za-z0-9_\u00C0-\u024F]+(?:['’-][A-Za-z0-9_\u00C0-\u024F]+)*/gu

/** Counts CJK characters individually and Latin words by whitespace tokens (mixed-script aware). */
export function countWords(text: string): number {
  const noCode = text.replace(/```[\s\S]*?```/g, ' ') // fenced code is not "prose"
  const cjk = noCode.match(CJK_RE)?.length ?? 0
  const noCjk = noCode.replace(CJK_RE, ' ')
  const latin = noCjk.match(WORD_RE)?.length ?? 0
  return cjk + latin
}

/** 300 wpm for Latin scripts; ~400 CJK chars/min. Scaled by the script mix in the text. */
export function readingTimeMinutes(text: string): number {
  const noCode = text.replace(/```[\s\S]*?```/g, ' ')
  const cjk = noCode.match(CJK_RE)?.length ?? 0
  const noCjk = noCode.replace(CJK_RE, ' ')
  const latin = noCjk.match(WORD_RE)?.length ?? 0
  const minutes = latin / 300 + cjk / 400
  return Math.max(text.trim() ? 1 / 60 : 0, minutes)
}

/** Live stats for the status strip. `blocks` is the parsed block count passed in by the studio. */
export function documentStats(rawMarkdown: string, blocks: number): DocumentStats {
  const words = countWords(rawMarkdown)
  const chars = rawMarkdown.replace(/\s/g, '').length
  const lines = rawMarkdown.split(/\r?\n/).length
  const headings = (rawMarkdown.match(/^#{1,4}\s+\S/gm) ?? []).length
  return { words, chars, lines, headings, blocks, readingTimeMin: readingTimeMinutes(rawMarkdown) }
}

/** Human-friendly reading time, e.g. `<1 分钟` / `3 分钟`. */
export function formatReadingTime(minutes: number): string {
  if (minutes < 1 / 60) return '0 分钟'
  if (minutes < 1) return '<1 分钟'
  return `${Math.round(minutes)} 分钟`
}

/** Triggers a browser download of the canonical raw Markdown. */
export function downloadMarkdown(rawMarkdown: string, filename: string): void {
  const mime = 'text/markdown;charset=utf-8'
  const blob = new Blob([rawMarkdown], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename.endsWith('.md') ? filename : `${filename}.md`
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

export const STUDIO_MOCK_DOC_PATH = 'docs/architecture-spec.md'

/**
 * Interactive Architecture Spec exercising every block type: GFM table, Callout, <details>, Checklist,
 * LaTeX math, a syntax-highlighted code block with Apply, and a lazy-loaded Mermaid flowchart.
 */
export const STUDIO_MOCK_DOC = `# Lares 控制面架构规范 v7

本文档描述 Lares 控制面、多机节点与体验消费端的边界与关键不变量。所有工作台在 \`?mode=mock\` 下使用确定性夹具，Live Mode 始终 Fail-Closed。

> [!IMPORTANT]
> 任何 \`Goal\` 完成必须有显式 \`CompletionEvidence\`；状态未知只能对账，不得盲目重试。

## 1. 模块边界

| 模块 | 运行时 | 职责 | 监听端口 |
| --- | --- | --- | --- |
| \`server/\` | Bun + TypeScript | 唯一控制面与执行宿主（Drizzle / PGlite） | 127.0.0.1 |
| \`node/\` | Go \`lares-node\` | herdr PTY、遥测、git、只读文件、隧道复用 | 零（stdio NDJSON） |
| \`apps/web\` | React 19 + Vite | 工作台与终端透传（仅 \`@xterm/xterm\`） | — |
| \`desktop/\` | MyGo v0.6.3 | PGlite 守护、胶囊、热键、本机端口转发 | 127.0.0.1 |

### 1.1 隧道协议

节点只经 stdio 通信，隧道目标默认仅限回环地址。流控通过 \`lares.node.v1\` 帧的 \`credit\` 字段完成：

$$
\\frac{throughput}{latency} = \\sqrt{credit^2 + window^3}
$$

- [x] \`lares-node\` 零监听端口
- [x] 预览 Origin 隔离（不暴露 \`pa_session\` Cookie）
- [ ] Web 预览转发 DLP 脱敏的集成测试证据

<details>
<summary>禁止事项（硬门禁）</summary>

1. 禁止运行 \`-race\` 检测
2. 禁止引入 Monaco / CodeMirror / TipTap / Yjs 等重型壳
3. \`develop\` 受保护，禁止直推

</details>

## 2. 请求生命周期

\`\`\`ts server/src/routes/mira-v7-routes.ts
import { Hono } from 'hono'
import { GitChangesSnapshotSchema } from '@pa/contracts'

export const gitRoutes = new Hono()

gitRoutes.get('/changes', async (c) => {
  const snapshot = await readChanges(c.req.query('cwd'))
  return c.json(GitChangesSnapshotSchema.parse(snapshot))
})
\`\`\`

\`\`\`mermaid
graph TD
  A[Owner 发起 Goal] --> B{控制面鉴权}
  B -->|拒绝| X[Approval 待办]
  B -->|通过| C[ProductRun 调度]
  C --> D[lares-node stdio]
  D --> E{CompletionEvidence?}
  E -->|缺失| C
  E -->|齐备| F[Done + 证据落盘]
\`\`\`

## 3. 写域与证据

- 验收证据写入 \`temp/integration-test-runs/<run-id>/\`，并自动脱敏。
- 前端不允许裸 CSS 选择器或硬编码 hex（\`scripts/check-ui-selectors.mjs\`）。
- Owner 本人会话允许直接读写 \`.env*\` 与 \`~/.ssh/config\`，默认 \`ScreenShareMask\` 遮罩。
`
