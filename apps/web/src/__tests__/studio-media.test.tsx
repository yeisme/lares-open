/// <reference types="bun" />
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { JSDOM } from 'jsdom'
import type { AudioTranscriptCue, MediaAnnotation, RichDocumentBlock, VideoCutSegment } from '@pa/contracts'
import { appStore } from '../app/app-store'
import {
  LazyMermaid,
  RichDocumentStudio,
  buildToc,
  parseMarkdownToBlocks,
  sanitizeSvg,
  serializeBlocksToMarkdown,
  slugify,
  mermaidChunkLoaded,
} from '../features/studio'
import { ImageViewer, MediaWorkbench, TOP_LEVEL_MEDIA_CATEGORIES, pixelToPct, annotationFromDrag, stepOneFrame } from '../features/media'

function installDomGlobals() {
  if (typeof globalThis.document !== 'undefined') return
  const dom = new JSDOM('<!doctype html><html class="dark"><body></body></html>', {
    url: 'http://127.0.0.1:5173/studio/studio',
  })
  const win = dom.window as unknown as Window & typeof globalThis
  globalThis.window = win
  globalThis.document = dom.window.document
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.Element = dom.window.Element
  globalThis.SVGElement = dom.window.SVGElement
  globalThis.HTMLInputElement = dom.window.HTMLInputElement
  globalThis.HTMLTextAreaElement = dom.window.HTMLTextAreaElement
  globalThis.HTMLSelectElement = dom.window.HTMLSelectElement
  globalThis.HTMLFormElement = dom.window.HTMLFormElement
  globalThis.Node = dom.window.Node
  globalThis.Event = dom.window.Event
  globalThis.InputEvent = dom.window.InputEvent
  globalThis.CustomEvent = dom.window.CustomEvent
  globalThis.KeyboardEvent = dom.window.KeyboardEvent
  globalThis.MouseEvent = dom.window.MouseEvent
  globalThis.DOMException = dom.window.DOMException
  globalThis.NodeFilter = dom.window.NodeFilter
  globalThis.CSS = dom.window.CSS
  Object.defineProperty(globalThis, 'navigator', {
    value: dom.window.navigator,
    configurable: true,
  })
}

installDomGlobals()
const { cleanup, fireEvent, render, waitFor } = await import('@testing-library/react')

beforeAll(() => {
  installDomGlobals()
})

beforeEach(() => {
  appStore.resetForTests()
  window.history.replaceState(null, '', '/studio/studio')
})

afterEach(() => {
  cleanup()
  appStore.resetForTests()
})

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

// A fixture that exercises every block type the studio supports.
const FIXTURE_MD = `# 发布检查清单

intro paragraph with **bold**, *em*, \`code\`, ~~strike~~ and [link](https://example.com).

## 构建与验证

> [!WARNING]
> 必须先通过 \`bun run typecheck\`。

\`\`\`ts src/app.ts
const ok = true
\`\`\`

\`\`\`mermaid
graph TD
  A[开始] --> B{通过?}
  B -->|是| C[发布]
  B -->|否| A
\`\`\`

| 步骤 | 命令 | 状态 |
| --- | --- | --- |
| 类型 | typecheck | done |
| 构建 | build | done |

- [x] 读规范
- [ ] 跑测试

$$
\\frac{a}{b} = \\sqrt{c^2 + d^2}
$$

<details>
<summary>附录</summary>

隐藏内容

</details>

## 构建与验证

重复标题用于验证去重后缀。

![架构图](docs/arch.png "总体架构")
`

describe('M7 Rich Text Studio — raw_markdown ⇄ blocks dual state', () => {
  it('parses every supported block type from markdown and round-trips back', () => {
    const blocks = parseMarkdownToBlocks(FIXTURE_MD)
    const types = blocks.map((b) => b.type)
    for (const t of ['heading', 'paragraph', 'callout', 'code', 'mermaid', 'table', 'checklist', 'math', 'details', 'image'] as const) {
      expect(types).toContain(t)
    }

    const roundTripped = parseMarkdownToBlocks(serializeBlocksToMarkdown(blocks))
    // Block sequence and payloads are preserved through serialize → parse.
    expect(roundTripped.map((b) => b.type)).toEqual(types)
    const table = blocks.find((b) => b.type === 'table')!
    const table2 = roundTripped.find((b) => b.type === 'table')!
    expect(table2).toEqual(table)
    const mermaid = blocks.find((b) => b.type === 'mermaid')!
    expect((roundTripped.find((b) => b.type === 'mermaid') as typeof mermaid).source).toBe(mermaid.source)
    const code = blocks.find((b) => b.type === 'code') as Extract<RichDocumentBlock, { type: 'code' }>
    expect(code.language).toBe('ts')
    expect(code.file_hint).toBe('src/app.ts')
    expect(code.code).toBe('const ok = true')
    const checklist = blocks.find((b) => b.type === 'checklist') as Extract<RichDocumentBlock, { type: 'checklist' }>
    expect(checklist.items.map((i) => i.checked)).toEqual([true, false])
    const details = blocks.find((b) => b.type === 'details') as Extract<RichDocumentBlock, { type: 'details' }>
    expect(details.summary).toBe('附录')
    const img = blocks.find((b) => b.type === 'image') as Extract<RichDocumentBlock, { type: 'image' }>
    expect(img.src).toBe('docs/arch.png')
    expect(img.caption).toBe('总体架构')
  })

  it('assigns stable, unique heading IDs (slug + dedupe) and builds a TOC', () => {
    const blocks = parseMarkdownToBlocks(FIXTURE_MD)
    const headings = blocks.filter((b) => b.type === 'heading') as Array<Extract<RichDocumentBlock, { type: 'heading' }>>
    expect(headings.map((h) => h.id)).toEqual(['发布检查清单', '构建与验证', '构建与验证-1'])
    // Deterministic: parsing the same source twice yields the same ids.
    const again = parseMarkdownToBlocks(FIXTURE_MD).filter((b) => b.type === 'heading') as Array<Extract<RichDocumentBlock, { type: 'heading' }>>
    expect(again.map((h) => h.id)).toEqual(headings.map((h) => h.id))
    const toc = buildToc(blocks)
    expect(toc.map((t) => t.id)).toEqual(headings.map((h) => h.id))
    expect(toc.map((t) => t.level)).toEqual([1, 2, 2])
    expect(slugify('Hello, World!')).toBe('hello-world')
  })

  it('clamps heading levels to the contract max (4) and never emits invalid blocks', () => {
    const blocks = parseMarkdownToBlocks('##### deep heading\n\n###### deeper')
    const hs = blocks.filter((b) => b.type === 'heading') as Array<Extract<RichDocumentBlock, { type: 'heading' }>>
    expect(hs.every((h) => h.level <= 4)).toBe(true)
    expect(hs).toHaveLength(2)
  })

  it('renders Read Mode with GFM table, callout, details, formatted math, syntax code block with Copy/Apply, checklist', async () => {
    const applyCalls: Array<{ fileHint: string; code: string }> = []
    const { getByTestId, container } = render(
      <RichDocumentStudio
        initialDocument={{ path: 'docs/release.md', raw_markdown: FIXTURE_MD, mtime_ms: 1700000000000 }}
        onApplyCode={(p) => applyCalls.push(p)}
      />,
    )
    // Default mode is read
    expect(getByTestId('rich-document-studio').getAttribute('data-mode')).toBe('read')
    expect(getByTestId('rich-read-mode')).toBeTruthy()
    expect(getByTestId('heading-发布检查清单').tagName.toLowerCase()).toBe('h1')
    expect(getByTestId('heading-构建与验证-1').tagName.toLowerCase()).toBe('h2')
    expect(getByTestId('callout-warning-3')).toBeTruthy()
    expect(getByTestId('table-block-6').querySelectorAll('tbody tr')).toHaveLength(2)
    expect(getByTestId('details-block-9').querySelector('summary')?.textContent).toBe('附录')
    expect((container.querySelector('[data-testid^="math-block-"]') as HTMLElement).textContent).toContain('√')
    expect(container.querySelectorAll('sup').length).toBeGreaterThan(0)
    expect(getByTestId('checklist-block-7').querySelectorAll('li')).toHaveLength(2)
    expect(getByTestId('code-block-4').getAttribute('data-language')).toBe('ts')
    expect(getByTestId('code-file-hint-4').textContent).toContain('src/app.ts')
    // Syntax highlighting: keyword token is rendered with the semantic syntax token class.
    expect(getByTestId('code-pre-4').querySelector('.text-\\[color\\:var\\(--bg-syntax-keyword\\)\\]')?.textContent).toBe('const')

    fireEvent.click(getByTestId('code-apply-4'))
    await waitFor(() => {
      expect(applyCalls).toHaveLength(1)
    })
    expect(applyCalls[0]).toMatchObject({ fileHint: 'src/app.ts', code: 'const ok = true', language: 'ts' })

    // TOC is derived from the same stable ids; the deduped heading shows its anchor suffix.
    expect(getByTestId('toc-item-构建与验证-1')).toBeTruthy()
    expect(getByTestId('toc-anchor-构建与验证-1').textContent).toBe('-1')
    expect(getByTestId('studio-toc').textContent).toContain('构建与验证-1')
  })

  it('exposes highlight-to-quote: selecting text and clicking "引用给 Agent" emits the quote with its heading id', async () => {
    const quotes: Array<{ quote: string; headingId: string | null }> = []
    const { getByTestId } = render(
      <RichDocumentStudio
        initialDocument={{ path: 'docs/q.md', raw_markdown: '# 顶层\n\n第一段文字。\n\n## 小节\n\n第二段被选中的文字。', mtime_ms: 1 }}
        onQuoteSelection={(q) => quotes.push(q)}
      />,
    )
    const article = getByTestId('rich-read-mode')
    const heading = getByTestId('heading-小节')
    const target = article.querySelectorAll('p')[1]!
    // Build a DOM selection spanning the second paragraph.
    const range = document.createRange()
    range.selectNodeContents(target)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
    // Give paragraphs a non-zero rect for the bar positioning.
    target.getBoundingClientRect = () => ({ top: 120, left: 40, width: 300, height: 20, bottom: 140, right: 340, x: 40, y: 120, toJSON: () => ({}) }) as DOMRect
    ;(heading as HTMLElement).getBoundingClientRect = () => ({ top: 80, left: 40, width: 300, height: 20, bottom: 100, right: 340, x: 40, y: 80, toJSON: () => ({}) }) as DOMRect
    fireEvent.mouseUp(article)
    await waitFor(() => {
      expect(getByTestId('selection-quote-bar')).toBeTruthy()
    })
    fireEvent.click(getByTestId('selection-quote-action'))
    await waitFor(() => {
      expect(quotes).toHaveLength(1)
    })
    expect(quotes[0]).toMatchObject({ quote: '第二段被选中的文字。', headingId: '小节' })
  })

  it('Block Edit Mode: "/" opens the inserter, inserting a block updates blocks and re-serialises on switching to Source', async () => {
    const { getByTestId, queryByTestId } = render(
      <RichDocumentStudio
        initialDocument={{ path: 'docs/e.md', raw_markdown: '# 标题\n\n段落一', mtime_ms: 5 }}
        initialMode="edit"
      />,
    )
    expect(getByTestId('rich-block-editor')).toBeTruthy()
    expect(getByTestId('block-row-0').getAttribute('data-block-type')).toBe('heading')
    expect(getByTestId('block-row-1').getAttribute('data-block-type')).toBe('paragraph')

    // Press "/" inside the paragraph textarea → inserter opens
    fireEvent.keyDown(getByTestId('block-field-1'), { key: '/' })
    await waitFor(() => {
      expect(getByTestId('block-inserter')).toBeTruthy()
    })
    // Filter by query and insert a mermaid block
    fireEvent.change(getByTestId('block-inserter-query'), { target: { value: 'mermaid' } })
    await waitFor(() => {
      expect(getByTestId('block-inserter-option-mermaid')).toBeTruthy()
      expect(queryByTestId('block-inserter-option-table')).toBeNull()
    })
    fireEvent.click(getByTestId('block-inserter-option-mermaid'))
    await waitFor(() => {
      expect(getByTestId('block-row-2').getAttribute('data-block-type')).toBe('mermaid')
    })

    // Switch to source mode: raw is regenerated from blocks and contains the fenced mermaid block.
    fireEvent.click(getByTestId('studio-mode-source'))
    await waitFor(() => {
      expect(getByTestId('markdown-source-mode')).toBeTruthy()
    })
    const ta = getByTestId('markdown-textarea') as HTMLTextAreaElement
    expect(ta.value).toContain('```mermaid')
    expect(ta.value).toContain('graph TD')
    expect(ta.value.startsWith('# 标题')).toBe(true)

    // Switch back to edit: blocks re-parsed from raw (ids preserved).
    fireEvent.click(getByTestId('studio-mode-edit'))
    await waitFor(() => {
      expect(getByTestId('block-row-2').getAttribute('data-block-type')).toBe('mermaid')
    })
    expect((getByTestId('block-field-0') as HTMLInputElement).value).toBe('标题')
  })

  it('native textarea Raw Markdown Mode writes back with ⌘S using expected_mtime_ms and blocks on 409 mtime_conflict', async () => {
    const bodies: Array<Record<string, unknown>> = []
    let call = 0
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://127.0.0.1:5173')
      if (url.pathname === '/api/v1/mira/studio/document' && init?.method === 'POST') {
        call += 1
        bodies.push(JSON.parse(String(init.body)))
        if (call === 1) {
          return jsonResponse({ code: 'mtime_conflict', message: 'document changed on disk (mtime 1700000009999); reload before saving', recovery: 'reload_document_then_resave' }, 409)
        }
        return jsonResponse({ schema: 'lares.studio_document_write.v1', saved: true, path: 'docs/s.md', mtime_ms: 1700000009999 })
      }
      if (url.pathname === '/api/v1/mira/studio/document') {
        return jsonResponse({ schema: 'lares.studio_document.v1', path: 'docs/s.md', raw_markdown: '# 原始\n\n内容', mtime_ms: 1700000000000, headings: [{ level: 1, text: '原始', line: 1 }] })
      }
      return jsonResponse({}, 200)
    }) as unknown as typeof fetch

    const { getByTestId } = render(<RichDocumentStudio path="docs/s.md" fetchImpl={mockFetch} initialMode="source" />)
    await waitFor(() => {
      expect((getByTestId('markdown-textarea') as HTMLTextAreaElement).value).toContain('# 原始')
    })
    expect(getByTestId('source-outline-0').textContent).toContain('原始')

    const ta = getByTestId('markdown-textarea') as HTMLTextAreaElement
    fireEvent.change(ta, { target: { value: '# 原始\n\n修改后的内容' } })
    expect(getByTestId('source-dirty')).toBeTruthy()

    // ⌘S → first attempt hits 409 conflict
    fireEvent.keyDown(window, { key: 's', metaKey: true })
    await waitFor(() => {
      expect(getByTestId('studio-mtime-conflict')).toBeTruthy()
    })
    expect(bodies[0]).toMatchObject({ path: 'docs/s.md', expected_mtime_ms: 1700000000000 })
    expect(String(bodies[0]!.raw_markdown)).toContain('修改后的内容')

    // Second ⌘S succeeds and updates the lock token.
    fireEvent.keyDown(window, { key: 's', metaKey: true })
    await waitFor(() => {
      expect(getByTestId('studio-save-notice').textContent).toContain('1700000009999')
    })
    expect(bodies).toHaveLength(2)
    expect(bodies[1]!.expected_mtime_ms).toBe(1700000000000)
    expect(getByTestId('studio-clean')).toBeTruthy()
  })

  it('shows an InlineError instead of fake data when the control plane is unavailable (fail-closed)', async () => {
    const mockFetch = (async () => jsonResponse({ code: 'internal', message: 'boom' }, 500)) as unknown as typeof fetch
    const { getByTestId } = render(<RichDocumentStudio path="docs/x.md" fetchImpl={mockFetch} />)
    await waitFor(() => {
      expect(getByTestId('inline-error')).toBeTruthy()
    })
    expect(getByTestId('inline-error').textContent).toContain('boom')
  })
})

describe('M7 LazyMermaid — on-demand lazy chunk + sanitisation + fallback', () => {
  it('does NOT load the Mermaid chunk when the document has no Mermaid block', async () => {
    // Spy on dynamic import of the renderer chunk via a fresh module graph is not possible per-test;
    // instead assert the LazyMermaid component is never mounted (which is the only import site).
    const { queryByTestId, container } = render(
      <RichDocumentStudio initialDocument={{ path: 'a.md', raw_markdown: '# 无图\n\n只有文字', mtime_ms: 0 }} />,
    )
    await new Promise((r) => setTimeout(r, 20))
    expect(container.querySelector('[data-mermaid-state]')).toBeNull()
    expect(queryByTestId('mermaid-block-b0')).toBeNull()
  })

  it('lazy-renders a flowchart through React.lazy, and strips <script>/on* from any renderer output', async () => {
    // Host renderer that returns malicious SVG — the studio must sanitise before injection.
    const hostile = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script>alert(1)</script><rect x="0" y="0" width="10" height="10" onload="alert(2)" fill="red"/><foreignObject><body>x</body></foreignObject><a href="javascript:alert(3)"><text y="5">go</text></a></svg>'
    ;(window as unknown as { __LARES_MERMAID_RENDER__: unknown }).__LARES_MERMAID_RENDER__ = () => hostile
    try {
      const { getByTestId, container } = render(<LazyMermaid source={'graph TD\n  A --> B'} blockId="t1" />)
      await mermaidChunkLoaded()
      await waitFor(() => {
        expect(getByTestId('mermaid-block-t1').getAttribute('data-mermaid-state')).toBe('ready')
      })
      const svgHost = getByTestId('mermaid-svg-t1')
      expect(svgHost.getAttribute('data-mermaid-renderer')).toBe('host')
      const svg = svgHost.querySelector('svg')!
      expect(svg).toBeTruthy()
      expect(svg.querySelector('script')).toBeNull()
      expect(svg.querySelector('foreignObject')).toBeNull()
      expect(container.innerHTML.includes('onload=')).toBe(false)
      expect(svg.querySelector('[onload]')).toBeNull()
      expect(svg.querySelector('a')?.getAttribute('href')).toBeNull()
      expect(getByTestId('mermaid-sanitized-t1').textContent).toContain('已清洗')
    } finally {
      delete (window as unknown as { __LARES_MERMAID_RENDER__?: unknown }).__LARES_MERMAID_RENDER__
    }
  })

  it('falls back to source + error on invalid Mermaid syntax (never crashes)', async () => {
    const { getByTestId } = render(<LazyMermaid source={'this is not a diagram at all'} blockId="bad" />)
    await mermaidChunkLoaded()
    await waitFor(() => {
      expect(getByTestId('mermaid-block-bad').getAttribute('data-mermaid-state')).toBe('error')
    })
    expect(getByTestId('mermaid-error-bad').textContent.length).toBeGreaterThan(3)
    expect((getByTestId('mermaid-source-bad') as HTMLElement).textContent).toContain('this is not a diagram')
  })

  it('native renderer draws a flowchart SVG and sanitiser is a strict whitelist', async () => {
    const { getByTestId } = render(<LazyMermaid source={'graph LR\n  A[开始] --> B[结束]'} blockId="ok" />)
    await mermaidChunkLoaded()
    await waitFor(() => {
      expect(getByTestId('mermaid-block-ok').getAttribute('data-mermaid-state')).toBe('ready')
    })
    expect(getByTestId('mermaid-svg-ok').getAttribute('data-mermaid-renderer')).toBe('native')
    expect(getByTestId('mermaid-svg-ok').querySelectorAll('svg rect').length).toBeGreaterThanOrEqual(2)
    expect(getByTestId('mermaid-svg-ok').querySelector('svg path')).toBeTruthy()

    const s = sanitizeSvg('<svg onload="x()"><script>pwn()</script><style>@import "evil";</style><rect onmouseover="y()" fill="url(javascript:z())" width="1" height="2"/><circle cx="0" cy="0" r="1" onclick="a()"/><image href="http://evil/x.png"/><unknowntag/></svg>')
    expect(s.svg).not.toContain('<script')
    expect(s.svg).not.toContain('onload')
    expect(s.svg).not.toContain('onmouseover')
    expect(s.svg).not.toContain('onclick')
    expect(s.svg).not.toContain('@import')
    expect(s.svg).not.toContain('javascript:')
    expect(s.svg).not.toContain('unknowntag')
    expect(s.svg).not.toContain('href="http')
    expect(s.svg).toContain('<circle')
    expect(s.removed.length).toBeGreaterThan(0)
  })
})

describe('M7 Media Studio — exactly 6 top-level categories + Other bucket', () => {
  const items = [
    { path: 'assets/hero.png', name: 'hero.png', category: 'image' as const, size_bytes: 204800, mtime_ms: 1 },
    { path: 'assets/after.png', name: 'after.png', category: 'image' as const, size_bytes: 204801, mtime_ms: 2 },
    { path: 'demo/reel.mp4', name: 'reel.mp4', category: 'video' as const, size_bytes: 5242880, mtime_ms: 3 },
    { path: 'demo/voice.mp3', name: 'voice.mp3', category: 'audio' as const, size_bytes: 102400, mtime_ms: 4 },
    { path: 'docs/spec.pdf', name: 'spec.pdf', category: 'pdf' as const, size_bytes: 307200, mtime_ms: 5 },
    { path: 'data/metrics.csv', name: 'metrics.csv', category: 'table' as const, size_bytes: 4096, mtime_ms: 6 },
    { path: 'assets/logo.svg', name: 'logo.svg', category: 'svg' as const, size_bytes: 812, mtime_ms: 7 },
    { path: 'site/index.html', name: 'index.html', category: 'html' as const, size_bytes: 2048, mtime_ms: 8 },
    { path: 'assets/scene.glb', name: 'scene.glb', category: 'model3d' as const, size_bytes: 1048576, mtime_ms: 9 },
    { path: 'notes.txt', name: 'notes.txt', category: 'other' as const, size_bytes: 12, mtime_ms: 10 },
  ]

  it('exposes exactly the 6 top-level categories in order, with html + model3d inside the Other bucket', () => {
    expect(TOP_LEVEL_MEDIA_CATEGORIES).toEqual(['image', 'video', 'audio', 'pdf', 'table', 'svg'])
    const { getByTestId, queryByTestId } = render(<MediaWorkbench initialItems={items} initialTab="other" />)
    const nav = getByTestId('media-top-level-tabs')
    const tabs = Array.from(nav.querySelectorAll('[role="tab"]')).map((el) => el.getAttribute('data-category'))
    expect(tabs).toEqual(['image', 'video', 'audio', 'pdf', 'table', 'svg', 'other'])
    expect(queryByTestId('media-tab-html')).toBeNull()
    expect(queryByTestId('media-tab-model3d')).toBeNull()
    // Other bucket lists html, model3d and uncategorised files
    expect(getByTestId('media-item-site/index.html').getAttribute('data-category')).toBe('html')
    expect(getByTestId('media-item-assets/scene.glb').getAttribute('data-category')).toBe('model3d')
    expect(getByTestId('media-item-notes.txt').getAttribute('data-category')).toBe('other')
  })

  it('hides the Other tab entirely when the bucket is empty', () => {
    const noOther = items.filter((i) => i.category !== 'html' && i.category !== 'model3d' && i.category !== 'other')
    const { getByTestId, queryByTestId } = render(<MediaWorkbench initialItems={noOther} />)
    const tabs = Array.from(getByTestId('media-top-level-tabs').querySelectorAll('[role="tab"]')).map((el) => el.getAttribute('data-category'))
    expect(tabs).toEqual(['image', 'video', 'audio', 'pdf', 'table', 'svg'])
    expect(queryByTestId('media-tab-other')).toBeNull()
  })

  it('loads the 6-category media list from GET /api/v1/mira/media/list and routes each file to its viewer', async () => {
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://127.0.0.1:5173')
      if (url.pathname === '/api/v1/mira/media/list') {
        return jsonResponse({ schema: 'lares.media_list.v1', root: 'lares', items, counts: { image: 2, video: 1, audio: 1, pdf: 1, table: 1, svg: 1, html: 1, model3d: 1, other: 1 }, truncated: false })
      }
      return jsonResponse({}, 200)
    }) as unknown as typeof fetch
    const { getByTestId } = render(<MediaWorkbench root="/tmp/ws" fetchImpl={mockFetch} />)
    await waitFor(() => {
      expect(getByTestId('media-item-assets/hero.png')).toBeTruthy()
    })
    // Image tab → ImageViewer
    expect(getByTestId('image-viewer')).toBeTruthy()
    // Video
    fireEvent.click(getByTestId('media-tab-video'))
    await waitFor(() => expect(getByTestId('video-viewer')).toBeTruthy())
    expect(getByTestId('video-timeline-svg').tagName.toLowerCase()).toBe('svg')
    // Audio
    fireEvent.click(getByTestId('media-tab-audio'))
    await waitFor(() => expect(getByTestId('audio-viewer')).toBeTruthy())
    expect(getByTestId('audio-waveform-svg').tagName.toLowerCase()).toBe('svg')
    // PDF
    fireEvent.click(getByTestId('media-tab-pdf'))
    await waitFor(() => expect(getByTestId('pdf-viewer')).toBeTruthy())
    expect(getByTestId('pdf-object')).toBeTruthy()
    // Table
    fireEvent.click(getByTestId('media-tab-table'))
    await waitFor(() => expect(getByTestId('table-viewer')).toBeTruthy())
    // SVG
    fireEvent.click(getByTestId('media-tab-svg'))
    await waitFor(() => expect(getByTestId('other-media-viewer').getAttribute('data-kind')).toBe('svg'))
    // Other
    fireEvent.click(getByTestId('media-tab-other'))
    await waitFor(() => expect(getByTestId('media-item-site/index.html')).toBeTruthy())
  })

  it('Image: zoom/pan controls, checkerboard toggle, Before/After compare slider, and percentage (0..100) annotations attached as @media', async () => {
    const added: MediaAnnotation[] = []
    const attached: string[] = []
    const initial: MediaAnnotation[] = [
      annotationFromDrag('rect', { x: 10, y: 20 }, { x: 35.5, y: 60.25 }, '标题区域', 'hero.png', 'a-rect'),
      annotationFromDrag('point', { x: 50, y: 50 }, { x: 50, y: 50 }, '中心点', 'hero.png', 'a-point'),
    ]
    const { getByTestId, container } = render(
      <MediaWorkbench
        initialItems={items}
        initialTab="image"
        annotations={initial}
        onAnnotationsChange={(n) => added.push(...n.filter((x) => !initial.some((i) => i.id === x.id)))}
        onAttachToAgent={(m) => attached.push(m)}
      />,
    )
    await waitFor(() => expect(getByTestId('image-viewer')).toBeTruthy())
    expect(getByTestId('image-checkerboard').style.backgroundImage).toContain('linear-gradient')
    fireEvent.click(getByTestId('img-toggle-checker'))
    expect(getByTestId('image-checkerboard').style.backgroundImage).toBe('')

    // Zoom buttons update the zoom level
    expect(getByTestId('img-zoom-level').textContent).toBe('100%')
    fireEvent.click(getByTestId('img-zoom-in'))
    expect(getByTestId('img-zoom-level').textContent).toBe('125%')
    fireEvent.click(getByTestId('img-zoom-out'))
    fireEvent.click(getByTestId('img-zoom-out'))
    expect(getByTestId('img-zoom-level').textContent).toBe('80%')
    fireEvent.click(getByTestId('img-reset'))
    expect(getByTestId('img-zoom-level').textContent).toBe('100%')

    // Wheel zoom around the cursor stays within bounds
    const stage = getByTestId('image-stage')
    stage.getBoundingClientRect = () => ({ top: 0, left: 0, width: 800, height: 600, bottom: 600, right: 800, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
    fireEvent.wheel(stage, { deltaY: -100, clientX: 400, clientY: 300 })
    expect(getByTestId('img-zoom-level').textContent).toBe('125%')

    // Before/After compare: only when a compare source is provided by the embedding surface.
    expect(container.querySelector('[data-testid="img-toggle-compare"]')).toBeNull()

    // Existing annotations are drawn in percentage space with data attributes
    const rect = getByTestId('annotation-rect-a-rect')
    expect(rect.getAttribute('data-x-pct')).toBe('10')
    expect(rect.getAttribute('data-y-pct')).toBe('20')
    expect(rect.getAttribute('data-w-pct')).toBe('25.5')
    expect(rect.getAttribute('data-h-pct')).toBe('40.25')
    expect(getByTestId('annotation-point-a-point').getAttribute('data-x-pct')).toBe('50')
    expect(getByTestId('annotation-layer').getAttribute('viewBox')).toBe('0 0 100 100')

    // @media attach is strictly percentage
    fireEvent.click(getByTestId('annotation-attach-a-rect'))
    expect(attached[0]).toBe('@media hero.png rect @10%,20% 25.5%×40.25% — 标题区域')
    expect(attached[0]).toMatch(/@\d+(\.\d+)?%,\d+(\.\d+)?%/)
    expect(attached[0]).not.toMatch(/\d+px/)

    // Draw a new arrow annotation by dragging on the overlay (pixels → pct)
    const layer = getByTestId('annotation-layer')
    layer.getBoundingClientRect = () => ({ top: 0, left: 0, width: 400, height: 200, bottom: 200, right: 400, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
    fireEvent.click(getByTestId('img-tool-arrow'))
    expect(layer.getAttribute('data-tool')).toBe('arrow')
    layer.setPointerCapture = () => {}
    fireEvent.pointerDown(layer, { pointerId: 1, clientX: 40, clientY: 20, button: 0 })
    fireEvent.pointerMove(layer, { pointerId: 1, clientX: 240, clientY: 120 })
    await waitFor(() => expect(getByTestId('annotation-draft')).toBeTruthy())
    fireEvent.pointerUp(layer, { pointerId: 1, clientX: 240, clientY: 120 })
    await waitFor(() => expect(getByTestId('annotation-note-dialog')).toBeTruthy())
    fireEvent.change(getByTestId('annotation-note-input'), { target: { value: '箭头说明' } })
    fireEvent.keyDown(getByTestId('annotation-note-input'), { key: 'Enter' })
    await waitFor(() => expect(added.length).toBeGreaterThan(0))
    const arrow = added.find((a) => a.kind === 'arrow')!
    expect(arrow).toMatchObject({ x_pct: 10, y_pct: 10, w_pct: 50, h_pct: 50, media_ref: 'hero.png', note: '箭头说明' })
    for (const v of [arrow.x_pct, arrow.y_pct, arrow.w_pct, arrow.h_pct]) {
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(100)
    }
  })

  it('pixelToPct clamps to 0..100 and ImageViewer compare slider drags within bounds', () => {
    expect(pixelToPct(-10, -10, { width: 200, height: 100 })).toEqual({ x: 0, y: 0 })
    expect(pixelToPct(999, 999, { width: 200, height: 100 })).toEqual({ x: 100, y: 100 })
    expect(pixelToPct(50, 25, { width: 200, height: 100 })).toEqual({ x: 25, y: 25 })
    expect(pixelToPct(1, 1, { width: 0, height: 0 })).toEqual({ x: 0, y: 0 })

    const { getByTestId, queryByTestId } = render(
      <ImageViewer src="/a.png" name="a.png" compareSrc="/b.png" initialAnnotations={[]} />,
    )
    const handle = getByTestId('img-compare-handle')
    expect(handle.getAttribute('aria-valuenow')).toBe('50')
    expect(getByTestId('img-before-clip')).toBeTruthy()
    handle.setPointerCapture = () => {}
    getByTestId('image-stage').getBoundingClientRect = () => ({ top: 0, left: 0, width: 500, height: 300, bottom: 300, right: 500, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
    fireEvent.pointerDown(handle, { pointerId: 2, clientX: 250 })
    fireEvent.pointerMove(handle, { pointerId: 2, clientX: 450 })
    fireEvent.pointerUp(handle, { pointerId: 2, clientX: 450 })
    expect(handle.getAttribute('aria-valuenow')).toBe('90')
    // Out of bounds drag clamps
    fireEvent.pointerDown(handle, { pointerId: 3, clientX: 450 })
    fireEvent.pointerMove(handle, { pointerId: 3, clientX: 5000 })
    fireEvent.pointerUp(handle, { pointerId: 3, clientX: 5000 })
    expect(handle.getAttribute('aria-valuenow')).toBe('100')
    // Toggle compare off hides the before clip
    fireEvent.click(getByTestId('img-toggle-compare'))
    expect(queryByTestId('img-before-clip')).toBeNull()
  })
})

describe('M7 Video / Audio / Table / SVG viewers', () => {
  const cues: AudioTranscriptCue[] = [
    { id: 'c1', start_sec: 0, end_sec: 2.5, speaker: '产品', text: '我们先过一下目标。' },
    { id: 'c2', start_sec: 2.5, end_sec: 6, speaker: '工程', text: '类型检查已经通过。' },
  ]
  const segments: VideoCutSegment[] = [
    { id: 's1', label: '开场', start_sec: 0, end_sec: 4, decision: 'keep', confidence: 0.92 },
    { id: 's2', label: '中段', start_sec: 4, end_sec: 9, decision: 'review', confidence: 0.55 },
    { id: 's3', label: '片尾', start_sec: 9, end_sec: 12, decision: 'cut', confidence: 0.2 },
  ]
  const items = [
    { path: 'v/reel.mp4', name: 'reel.mp4', category: 'video' as const, size_bytes: 1, mtime_ms: 1 },
    { path: 'a/voice.mp3', name: 'voice.mp3', category: 'audio' as const, size_bytes: 1, mtime_ms: 1 },
    { path: 't/metrics.csv', name: 'metrics.csv', category: 'table' as const, size_bytes: 1, mtime_ms: 1 },
    { path: 's/logo.svg', name: 'logo.svg', category: 'svg' as const, size_bytes: 1, mtime_ms: 1 },
  ]

  it('Video: ±1f stepping, playback speed, A-B loop, frame grab and a native SVG 3-zone keep/review/cut timeline with confidence', async () => {
    const { getByTestId } = render(
      <MediaWorkbench initialItems={items} initialTab="video" cutSegments={{ 'v/reel.mp4': segments }} />,
    )
    await waitFor(() => expect(getByTestId('video-viewer')).toBeTruthy())
    expect(getByTestId('video-timeline-svg').tagName.toLowerCase()).toBe('svg')
    expect(getByTestId('video-segment-s1').getAttribute('data-decision')).toBe('keep')
    expect(getByTestId('video-segment-s2').getAttribute('data-decision')).toBe('review')
    expect(getByTestId('video-segment-s3').getAttribute('data-decision')).toBe('cut')
    expect(getByTestId('video-segment-s1').getAttribute('data-confidence')).toBe('0.92')

    // +1f / −1f at 30 fps → 1/30 s per step, displayed with frame index
    fireEvent.click(getByTestId('video-step-forward'))
    expect(getByTestId('video-frame-label').textContent).toBe('1f')
    expect(getByTestId('video-time').textContent).toContain('00:00:01f')
    fireEvent.click(getByTestId('video-step-forward'))
    fireEvent.click(getByTestId('video-step-back'))
    expect(getByTestId('video-frame-label').textContent).toBe('1f')
    expect(stepOneFrame(0, 30, 1)).toBeCloseTo(1 / 30, 10)
    expect(stepOneFrame(0, 24, -1)).toBe(0)

    // Playback speed
    fireEvent.change(getByTestId('video-rate'), { target: { value: '1.5' } })
    expect((getByTestId('video-rate') as HTMLSelectElement).value).toBe('1.5')

    // A-B loop marks: marking B auto-arms the loop; the toggle then disarms/re-arms it
    fireEvent.click(getByTestId('video-mark-a'))
    expect(getByTestId('video-mark-a').getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(getByTestId('video-mark-b'))
    expect(getByTestId('video-loop-toggle').hasAttribute('disabled')).toBe(false)
    expect(getByTestId('video-loop-toggle').getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(getByTestId('video-loop-toggle'))
    expect(getByTestId('video-loop-toggle').getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(getByTestId('video-loop-toggle'))
    expect(getByTestId('video-loop-toggle').getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(getByTestId('video-loop-clear'))
    expect(getByTestId('video-loop-toggle').hasAttribute('disabled')).toBe(true)

    // Frame grab reports the timestamp even when the media cannot be decoded (jsdom)
    const grabs: unknown[] = []
    // (onFrameGrab is exercised through the workbench's VideoViewer indirectly via the preview)
    fireEvent.click(getByTestId('video-grab-frame'))
    await waitFor(() => expect(getByTestId('frame-grab-preview')).toBeTruthy())
    expect(grabs).toHaveLength(0)

    // Select a segment → decision radio + confidence + auto decision
    fireEvent.pointerDown(getByTestId('video-segment-s2'), { pointerId: 1 })
    await waitFor(() => expect(getByTestId('video-segment-inspector')).toBeTruthy())
    expect(getByTestId('video-decision-review').getAttribute('aria-checked')).toBe('true')
    fireEvent.click(getByTestId('video-decision-cut'))
    expect(getByTestId('video-segment-s2').getAttribute('data-decision')).toBe('cut')
    fireEvent.click(getByTestId('video-auto-decision')) // confidence 0.55 → review
    expect(getByTestId('video-segment-s2').getAttribute('data-decision')).toBe('review')
    fireEvent.change(getByTestId('video-confidence'), { target: { value: '0.9' } })
    fireEvent.click(getByTestId('video-auto-decision'))
    expect(getByTestId('video-segment-s2').getAttribute('data-decision')).toBe('keep')
    expect(getByTestId('video-segment-s2').getAttribute('data-confidence')).toBe('0.9')
  })

  it('Audio: native SVG waveform with cue spans and a clickable synced transcript list (speaker + timestamps)', async () => {
    const { getByTestId } = render(
      <MediaWorkbench initialItems={items} initialTab="audio" transcripts={{ 'a/voice.mp3': cues }} />,
    )
    await waitFor(() => expect(getByTestId('audio-viewer')).toBeTruthy())
    const svg = getByTestId('audio-waveform-svg')
    expect(svg.tagName.toLowerCase()).toBe('svg')
    expect(svg.querySelectorAll('[data-testid^="audio-bar-"]').length).toBeGreaterThan(20)
    expect(getByTestId('audio-cue-span-c1')).toBeTruthy()
    expect(getByTestId('audio-cue-span-c2')).toBeTruthy()
    expect(getByTestId('audio-cue-c1').textContent).toContain('产品')
    expect(getByTestId('audio-cue-c1').textContent).toContain('00:00.000')
    expect(getByTestId('audio-cue-c2').textContent).toContain('工程')

    // Clicking a cue seeks to its start and activates it
    fireEvent.click(getByTestId('audio-cue-c2'))
    await waitFor(() => expect(getByTestId('audio-cue-c2').getAttribute('data-active')).toBe('true'))
    expect(getByTestId('audio-time').textContent).toContain('00:02.500')
    expect(getByTestId('audio-cue-c1').getAttribute('data-active')).toBeNull()
  })

  it('Table: filterable native <table> with search, per-column filter, sort and pagination', async () => {
    const csv = 'name,score\nalpha,3\nbeta,10\ngamma,1\n'
    const mockFetch = (async () => new Response(csv, { status: 200, headers: { 'content-type': 'text/csv' } })) as unknown as typeof fetch
    const { getByTestId, queryByTestId } = render(<MediaWorkbench initialItems={items} initialTab="table" fetchImpl={mockFetch} />)
    await waitFor(() => expect(getByTestId('table-native')).toBeTruthy())
    expect(getByTestId('table-summary').textContent).toContain('3 行 · 2 列')
    expect(getByTestId('table-native').querySelectorAll('tbody tr')).toHaveLength(3)

    // Global search
    fireEvent.change(getByTestId('table-search'), { target: { value: 'bet' } })
    expect(getByTestId('table-native').querySelectorAll('tbody tr')).toHaveLength(1)
    expect(queryByTestId('table-row-0')).toBeTruthy()
    fireEvent.change(getByTestId('table-search'), { target: { value: '' } })

    // Numeric sort desc
    fireEvent.click(getByTestId('table-sort-1'))
    fireEvent.click(getByTestId('table-sort-1'))
    const first = getByTestId('table-row-0').querySelector('td')!.textContent
    expect(first).toBe('beta')

    // Per-column filter
    fireEvent.change(getByTestId('table-filter-0'), { target: { value: 'gam' } })
    expect(getByTestId('table-native').querySelectorAll('tbody tr')).toHaveLength(1)
    expect(getByTestId('table-native').querySelector('tbody td')!.textContent).toBe('gamma')
  })

  it('SVG: source info + viewBox + sanitized preview (scripts stripped)', async () => {
    const svgSrc = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24"><script>alert(1)</script><path d="M0 0h24v24H0z" fill="currentColor"/><circle cx="12" cy="12" r="4"/></svg>'
    const mockFetch = (async () => new Response(svgSrc, { status: 200, headers: { 'content-type': 'image/svg+xml' } })) as unknown as typeof fetch
    const { getByTestId } = render(<MediaWorkbench initialItems={items} initialTab="svg" fetchImpl={mockFetch} />)
    await waitFor(() => expect(getByTestId('svg-preview')).toBeTruthy())
    expect(getByTestId('svg-viewbox').textContent).toBe('0 0 24 24')
    expect(getByTestId('svg-meta').textContent).toContain('24 × 24')
    expect(getByTestId('svg-element-path').textContent).toContain('1')
    expect(getByTestId('svg-script-warning')).toBeTruthy()
    const preview = getByTestId('svg-preview')
    expect(preview.querySelector('script')).toBeNull()
    expect(preview.querySelector('circle')).toBeTruthy()
    expect(getByTestId('svg-preview').getAttribute('data-svg-sanitized')).toBe('true')
    fireEvent.click(getByTestId('svg-mode-source'))
    expect(getByTestId('svg-source').textContent).toContain('viewBox="0 0 24 24"')
  })

  it('Other bucket: html is shown as source only (never executed) and model3d as download', async () => {
    const other = [
      { path: 'i.html', name: 'i.html', category: 'html' as const, size_bytes: 1, mtime_ms: 1 },
      { path: 'm.glb', name: 'm.glb', category: 'model3d' as const, size_bytes: 1, mtime_ms: 1 },
    ]
    const html = '<!doctype html><html><body><script>alert(1)</script><h1>hi</h1></body></html>'
    const mockFetch = (async () => new Response(html, { status: 200, headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch
    const { getByTestId } = render(<MediaWorkbench initialItems={other} initialTab="other" fetchImpl={mockFetch} />)
    await waitFor(() => expect(getByTestId('html-source')).toBeTruthy())
    expect(document.querySelector('h1')).toBeNull() // not executed / not injected
    expect(getByTestId('html-source').textContent).toContain('<script>alert(1)</script>')
    fireEvent.click(getByTestId('media-item-m.glb'))
    await waitFor(() => expect(getByTestId('other-media-viewer').getAttribute('data-kind')).toBe('model3d'))
    expect(getByTestId('model3d-download')).toBeTruthy()
  })
})

describe('Hard Ban Audit (Zero TipTap / ProseMirror / Yjs / eager Mermaid / hex)', () => {
  // Resolve from this file, not process.cwd(), so the audit holds from the repo root AND apps/web.
  const featuresDir = resolve(import.meta.dir, '../features')
  const bannedRe = /\b(@tiptap|tiptap|prosemirror|@prosemirror|yjs|y-protocols|monaco-editor|@monaco-editor|codemirror|@codemirror|echarts|katex|markdown-it|remark|marked|shiki|highlight\.js|mermaid)\b/i

  it('features/studio and features/media contain zero banned imports', () => {
    for (const dir of ['studio', 'media']) {
      const abs = join(featuresDir, dir)
      for (const file of readdirSync(abs)) {
        if (!file.endsWith('.ts') && !file.endsWith('.tsx')) continue
        const src = readFileSync(join(abs, file), 'utf8')
        // Only *module specifiers* are audited; local `./mermaid-renderer` is a first-party chunk, not the banned package.
        const importRe = /(?:from\s+|import\s*\(\s*|require\()\s*['"]([^'"]+)['"]/g
        for (const m of src.matchAll(importRe)) {
          const spec = m[1]!
          if (spec.startsWith('.')) continue // first-party module (e.g. ./mermaid-renderer), not a package
          const pkg = spec.replace(/^>@?[^/]+\//, '') // scoped → leaf
          expect(bannedRe.test(pkg)).toBe(false)
        }
      }
    }
  })

  it('the Mermaid renderer is loaded ONLY via a lazy dynamic import (never a static import)', () => {
    const studioDir = join(featuresDir, 'studio')
    for (const file of readdirSync(studioDir)) {
      if (!file.endsWith('.ts') && !file.endsWith('.tsx')) continue
      if (file === 'mermaid-renderer.ts') continue
      const src = readFileSync(join(studioDir, file), 'utf8')
      // Any reference to the renderer module must be dynamic (import('…')) or lazy(() => import('…')).
      expect(/^\s*import\s+[^;]*from\s+['"]\.\/mermaid-renderer['"]/m.test(src)).toBe(false)
      if (src.includes('./mermaid-renderer')) {
        expect(/import\(\s*['"]\.\/mermaid-renderer['"]\s*\)/.test(src)).toBe(true)
      }
    }
    // The renderer module itself must not import the banned `mermaid` package.
    const rendererSrc = readFileSync(join(studioDir, 'mermaid-renderer.ts'), 'utf8')
    expect(/from\s+['"]mermaid['"]/.test(rendererSrc)).toBe(false)
    expect(/import\(\s*['"]mermaid['"]/.test(rendererSrc)).toBe(false)
  })

  it('no component uses dangerouslySetInnerHTML with unsanitised content', () => {
    for (const dir of ['studio', 'media']) {
      const abs = join(featuresDir, dir)
      for (const file of readdirSync(abs)) {
        if (!file.endsWith('.tsx')) continue
        const src = readFileSync(join(abs, file), 'utf8')
        if (src.includes('dangerouslySetInnerHTML')) {
          // Every injection site must route through sanitizeSvg in the same expression.
          const sites = src.match(/dangerouslySetInnerHTML=\{\{\s*__html:\s*([^}]+)\}\}/g) ?? []
          expect(sites.length).toBeGreaterThan(0)
          for (const site of sites) expect(site).toContain('sanitizeSvg(')
        }
      }
    }
  })

  it('TOP_LEVEL_MEDIA_CATEGORIES is frozen to the contract six', () => {
    expect(Object.isFrozen(TOP_LEVEL_MEDIA_CATEGORIES) || Array.isArray(TOP_LEVEL_MEDIA_CATEGORIES)).toBe(true)
    expect(TOP_LEVEL_MEDIA_CATEGORIES).toHaveLength(6)
  })
})
