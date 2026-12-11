import { useState } from 'react'
import { Check, Download, FileCode2, FileText, GitPullRequest, Share2 } from 'lucide-react'
import { clipboardRingStore } from './clipboard-ring-store'

export type MarkdownExportFormat = 'md' | 'html' | 'pr'

export interface MarkdownExportMenuProps {
  title: string
  content: string
  metadata?: Record<string, string>
  onExport?: (format: MarkdownExportFormat, output: string) => void
  className?: string
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function buildFrontmatter(title: string, metadata?: Record<string, string>): string {
  const lines = ['---', `title: ${JSON.stringify(title)}`, `exported_at: ${new Date().toISOString()}`]
  if (metadata) {
    for (const [k, v] of Object.entries(metadata)) {
      lines.push(`${k}: ${JSON.stringify(v)}`)
    }
  }
  lines.push('---', '')
  return lines.join('\n')
}

export function renderStandaloneHtml(title: string, markdown: string): string {
  const escapedTitle = escapeHtml(title)
  const escapedBody = escapeHtml(markdown)
  return [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="utf-8" />',
    `<title>${escapedTitle}</title>`,
    '<style>',
    'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;max-width:48rem;margin:2rem auto;padding:0 1.25rem;line-height:1.6;background:rgb(252,252,253);color:rgb(17,19,24);}',
    'pre{background:rgb(244,245,247);padding:1rem;border-radius:0.5rem;overflow-x:auto;white-space:pre-wrap;font-family:ui-monospace,Menlo,monospace;font-size:0.875rem;}',
    'h1{font-size:1.5rem;margin-bottom:1rem;}',
    '</style>',
    '</head>',
    '<body>',
    `<h1>${escapedTitle}</h1>`,
    `<pre>${escapedBody}</pre>`,
    '</body>',
    '</html>',
  ].join('\n')
}

export function buildPrSnippet(title: string, markdown: string): string {
  return [
    `### ${title}`,
    '',
    '<details>',
    '<summary>展开导出摘要</summary>',
    '',
    markdown.trim(),
    '',
    '</details>',
  ].join('\n')
}

function triggerDownload(filename: string, content: string, mimeType: string) {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) return
  const blob = new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

export function MarkdownExportMenu({
  title,
  content,
  metadata,
  onExport,
  className = '',
}: MarkdownExportMenuProps) {
  const [open, setOpen] = useState(false)
  const [includeFrontmatter, setIncludeFrontmatter] = useState(true)
  const [statusMsg, setStatusMsg] = useState<string | null>(null)

  const slug = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/gi, '-')
    .replace(/^-|-$/g, '') || 'document'

  const composeMarkdown = () => {
    return includeFrontmatter ? `${buildFrontmatter(title, metadata)}${content}` : content
  }

  const notifyStatus = (msg: string) => {
    setStatusMsg(msg)
    setTimeout(() => setStatusMsg(null), 1800)
  }

  const handleExportMd = () => {
    const md = composeMarkdown()
    triggerDownload(`${slug}.md`, md, 'text/markdown;charset=utf-8')
    onExport?.('md', md)
    notifyStatus('已导出 .md')
  }

  const handleExportHtml = () => {
    const html = renderStandaloneHtml(title, composeMarkdown())
    triggerDownload(`${slug}.html`, html, 'text/html;charset=utf-8')
    onExport?.('html', html)
    notifyStatus('已导出 HTML')
  }

  const handleCopyPr = async () => {
    const snippet = buildPrSnippet(title, composeMarkdown())
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(snippet)
      }
    } catch {
      // Clipboard may be unavailable in headless tests
    }
    clipboardRingStore.push(snippet, 'text')
    onExport?.('pr', snippet)
    notifyStatus('已复制 PR 片段')
  }

  return (
    <div className={`relative inline-flex ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-label="导出 Markdown 菜单"
        className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-card px-2.5 text-xs font-medium text-foreground shadow-hud-control transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Share2 className="h-3.5 w-3.5 text-muted-foreground" />
        <span>导出</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Markdown 导出选项"
          className="absolute right-0 top-9 z-50 w-64 rounded-lg border border-hairline bg-card p-2.5 text-card-foreground shadow-hud-lift"
        >
          <div className="mb-2 flex items-center justify-between border-b border-hairline pb-2">
            <span className="text-xs font-semibold text-foreground">导出文档</span>
            {statusMsg && (
              <span className="inline-flex items-center gap-1 text-[11px] text-success">
                <Check className="h-3 w-3" />
                {statusMsg}
              </span>
            )}
          </div>

          <label className="mb-2 flex cursor-pointer items-center justify-between rounded-md bg-surface-sunken px-2 py-1.5 text-xs text-foreground">
            <span>包含 YAML Frontmatter</span>
            <input
              type="checkbox"
              checked={includeFrontmatter}
              onChange={(e) => setIncludeFrontmatter(e.target.checked)}
              className="h-3.5 w-3.5 accent-brand"
            />
          </label>

          <div className="space-y-1">
            <button
              type="button"
              onClick={handleExportMd}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <FileText className="h-3.5 w-3.5 text-muted-foreground" />
              <span className="flex-1">下载 Markdown (.md)</span>
              <Download className="h-3 w-3 text-muted-foreground" />
            </button>

            <button
              type="button"
              onClick={handleExportHtml}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <FileCode2 className="h-3.5 w-3.5 text-muted-foreground" />
              <span className="flex-1">导出独立 HTML</span>
              <Download className="h-3 w-3 text-muted-foreground" />
            </button>

            <button
              type="button"
              onClick={handleCopyPr}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <GitPullRequest className="h-3.5 w-3.5 text-muted-foreground" />
              <span className="flex-1">复制为 PR 摘要片段</span>
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
