import { useMemo } from 'react'
import type { DiagnosticItem, GitHunkPatch } from '@pa/contracts'
import { AlertTriangle, Check, Edit3, ExternalLink, Eye, RotateCcw, Save } from 'lucide-react'
import { useAppState } from '../../app/app-store'
import { Keycap } from '../../primitives'
import {
  isSensitiveOwnerConfigPath,
  SensitiveFileMaskBanner,
  SensitiveValueSpan,
  splitSensitiveConfigLine,
} from './SensitiveFileMask'

export interface IdeFileDocument {
  path: string
  resolved_path?: string
  content: string
  language: string
  size: number
  mtime_ms: number
  is_sensitive_env?: boolean
}

export interface MtimeConflictInfo {
  message: string
  expected_mtime_ms: number
  code: string
}

export interface ReadOnlyCodeViewProps {
  file: IdeFileDocument | null
  loading?: boolean
  activeLine: number
  onSelectLine: (line: number) => void
  diagnostics?: DiagnosticItem[]
  diffHunks?: GitHunkPatch[]
  editing: boolean
  draftContent: string
  dirty: boolean
  saving: boolean
  saveNotice?: string | null
  mtimeConflict?: MtimeConflictInfo | null
  sensitiveRevealed: boolean
  onToggleSensitiveReveal: () => void
  onToggleEditing: () => void
  onChangeDraft: (next: string) => void
  onSave: () => void
  onReloadFile: () => void
  onOpenExternal?: (editor: 'vscode' | 'cursor', uri: string) => void
}

type TokenKind = 'plain' | 'keyword' | 'string' | 'number' | 'comment' | 'type'

interface CodeToken {
  kind: TokenKind
  text: string
}

const KEYWORD_SET = new Set([
  'import', 'export', 'from', 'default', 'const', 'let', 'var', 'function', 'return',
  'if', 'else', 'for', 'while', 'switch', 'case', 'break', 'continue', 'try', 'catch',
  'finally', 'throw', 'new', 'class', 'extends', 'implements', 'interface', 'type',
  'enum', 'async', 'await', 'true', 'false', 'null', 'undefined', 'func', 'package',
  'struct', 'defer', 'go', 'select', 'range', 'def', 'elif', 'pass', 'with', 'as',
  'pub', 'fn', 'mut', 'impl', 'match', 'use', 'mod',
])

const TOKEN_CLASS: Record<TokenKind, string> = {
  plain: 'text-foreground',
  keyword: 'text-[var(--bg-syntax-keyword)]',
  string: 'text-[var(--bg-syntax-string)]',
  number: 'text-[var(--bg-syntax-number)]',
  comment: 'text-[var(--bg-syntax-comment)] italic',
  type: 'text-[var(--bg-syntax-type)]',
}

const TOKEN_RE =
  /(\/\/.*$|#.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Z][A-Za-z0-9_]*\b|\b[a-z_][A-Za-z0-9_]*\b)/g

function tokenizeLine(line: string, language: string): CodeToken[] {
  if (!line) return [{ kind: 'plain', text: '' }]
  const tokens: CodeToken[] = []
  let lastIndex = 0

  for (const match of line.matchAll(TOKEN_RE)) {
    const start = match.index ?? 0
    if (start > lastIndex) {
      tokens.push({ kind: 'plain', text: line.slice(lastIndex, start) })
    }
    const text = match[0]
    let kind: TokenKind = 'plain'
    if (text.startsWith('//') || (text.startsWith('#') && language !== 'typescript' && language !== 'javascript')) {
      kind = 'comment'
    } else if (text.startsWith('"') || text.startsWith("'") || text.startsWith('`')) {
      kind = 'string'
    } else if (/^\d/.test(text)) {
      kind = 'number'
    } else if (KEYWORD_SET.has(text)) {
      kind = 'keyword'
    } else if (/^[A-Z]/.test(text)) {
      kind = 'type'
    }
    tokens.push({ kind, text })
    lastIndex = start + text.length
  }

  if (lastIndex < line.length) {
    tokens.push({ kind: 'plain', text: line.slice(lastIndex) })
  }
  return tokens
}

export function buildExternalEditorUri(
  editor: 'vscode' | 'cursor',
  filePath: string,
  line: number,
  column = 1,
): string {
  const safePath = filePath.replace(/\\/g, '/')
  const normalizedPath = safePath.startsWith('/') ? safePath : `/${safePath}`
  const safeLine = Math.max(1, Math.trunc(line))
  const safeCol = Math.max(1, Math.trunc(column))
  return `${editor}://file${normalizedPath}:${safeLine}:${safeCol}`
}

export function ReadOnlyCodeView({
  file,
  loading = false,
  activeLine,
  onSelectLine,
  diagnostics = [],
  diffHunks = [],
  editing,
  draftContent,
  dirty,
  saving,
  saveNotice,
  mtimeConflict,
  sensitiveRevealed,
  onToggleSensitiveReveal,
  onToggleEditing,
  onChangeDraft,
  onSave,
  onReloadFile,
  onOpenExternal,
}: ReadOnlyCodeViewProps) {
  const globalScreenShareMasked = useAppState((s) => s.screenShareMasked)

  const isSensitive = Boolean(file && (file.is_sensitive_env || isSensitiveOwnerConfigPath(file.path)))
  const effectiveMasked = isSensitive && (globalScreenShareMasked || !sensitiveRevealed)

  const lines = useMemo(() => (file ? file.content.split(/\r?\n/) : []), [file])

  const diagnosticsByLine = useMemo(() => {
    const map = new Map<number, DiagnosticItem[]>()
    for (const d of diagnostics) {
      if (file && d.path !== file.path) continue
      const list = map.get(d.line) ?? []
      list.push(d)
      map.set(d.line, list)
    }
    return map
  }, [diagnostics, file])

  const diffKindByLine = useMemo(() => {
    const map = new Map<number, 'add' | 'del'>()
    for (const hunk of diffHunks) {
      for (const l of hunk.lines) {
        if (l.kind === 'add' && l.new_line) map.set(l.new_line, 'add')
        if (l.kind === 'del' && l.old_line && !map.has(l.old_line)) map.set(l.old_line, 'del')
      }
    }
    return map
  }, [diffHunks])

  const jumpTargetPath = file?.resolved_path ?? file?.path ?? ''
  const vscodeUri = file ? buildExternalEditorUri('vscode', jumpTargetPath, activeLine) : ''
  const cursorUri = file ? buildExternalEditorUri('cursor', jumpTargetPath, activeLine) : ''

  const triggerExternal = (editor: 'vscode' | 'cursor', uri: string) => {
    if (onOpenExternal) {
      onOpenExternal(editor, uri)
      return
    }
    if (typeof window !== 'undefined') {
      window.open(uri, '_self')
    }
  }

  if (loading && !file) {
    return (
      <div className="flex h-full items-center justify-center bg-surface-sunken p-6 text-xs text-muted-foreground">
        正在读取源码文件...
      </div>
    )
  }

  if (!file) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 bg-surface-sunken p-6 text-center">
        <p className="text-sm font-medium text-foreground">从左侧文件树或 ⌘P 选择一个文件开始审阅</p>
        <p className="text-xs text-muted-foreground">
          零重型编辑器壳 · 原生 &lt;pre&gt;&lt;code&gt; 分词视图 + 乐观锁写回 + 一键跳转本地 IDE
        </p>
      </div>
    )
  }

  return (
    <div data-testid="ide-code-view" className="flex h-full min-h-0 flex-col bg-surface-sunken">
      {/* File header bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-card px-3 py-2">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          <span className="truncate font-mono font-medium text-foreground" data-testid="ide-active-file-path">
            {file.path}
          </span>
          <span className="rounded-sm bg-surface-raised px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
            {file.language}
          </span>
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
            L{activeLine}
          </span>
          {dirty ? (
            <span
              data-testid="ide-dirty-indicator"
              className="rounded-sm bg-brand-soft px-1.5 py-0.5 text-[10px] font-medium text-brand"
            >
              未保存
            </span>
          ) : null}
          {saveNotice ? (
            <span className="inline-flex items-center gap-1 text-[11px] text-success">
              <Check className="h-3 w-3" aria-hidden="true" />
              {saveNotice}
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="ide-toggle-edit-mode"
            onClick={onToggleEditing}
            disabled={isSensitive && effectiveMasked && !editing}
            title={isSensitive && effectiveMasked ? '请先在安全环境下解除本会话遮罩后再编辑' : '切换只读/受限编辑'}
            className={`inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline px-2 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
              editing
                ? 'bg-selected text-brand'
                : 'bg-control text-foreground hover:bg-control-hover'
            }`}
          >
            {editing ? <Eye className="h-3.5 w-3.5" aria-hidden="true" /> : <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />}
            <span>{editing ? '只读视图' : '受限编辑'}</span>
          </button>

          {editing ? (
            <button
              type="button"
              data-testid="ide-save-button"
              onClick={onSave}
              disabled={saving || !dirty}
              className="inline-flex h-7 items-center gap-1.5 rounded-md bg-brand px-2.5 text-xs font-medium text-brand-foreground hover:opacity-90 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{saving ? '保存中...' : '保存'}</span>
              <Keycap>⌘S</Keycap>
            </button>
          ) : null}

          <button
            type="button"
            data-testid="jump-vscode"
            onClick={() => triggerExternal('vscode', vscodeUri)}
            title={`在 VS Code 打开 ${file.path}:${activeLine}`}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-xs text-foreground hover:bg-control-hover"
          >
            <ExternalLink className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
            <span>VS Code</span>
          </button>
          <button
            type="button"
            data-testid="jump-cursor"
            onClick={() => triggerExternal('cursor', cursorUri)}
            title={`在 Cursor 打开 ${file.path}:${activeLine}`}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-xs text-foreground hover:bg-control-hover"
          >
            <ExternalLink className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
            <span>Cursor</span>
          </button>
        </div>
      </div>

      {/* Sensitive file ScreenShareMask banner */}
      {isSensitive ? (
        <SensitiveFileMaskBanner
          path={file.path}
          revealed={sensitiveRevealed}
          onToggleReveal={onToggleSensitiveReveal}
        />
      ) : null}

      {/* expected_mtime_ms conflict block banner */}
      {mtimeConflict ? (
        <div
          role="alert"
          data-testid="mtime-conflict-banner"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-destructive/40 bg-card px-3 py-2 text-xs"
        >
          <div className="flex min-w-0 items-center gap-2 text-destructive">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <p className="font-medium">
                写回已阻断：文件在外部发生变更（expected_mtime_ms={mtimeConflict.expected_mtime_ms} 冲突）
              </p>
              <p className="truncate text-[11px] text-muted-foreground">{mtimeConflict.message}</p>
            </div>
          </div>
          <button
            type="button"
            data-testid="mtime-conflict-reload"
            onClick={onReloadFile}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-control px-2.5 text-xs font-medium text-foreground hover:bg-control-hover"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>重新加载磁盘版本</span>
          </button>
        </div>
      ) : null}

      {/* Code viewport: native <textarea> for inline edit OR native <pre><code> tokenized read-only */}
      <div className="min-h-0 flex-1 overflow-auto">
        {editing ? (
          <textarea
            data-testid="ide-inline-editor-textarea"
            aria-label={`编辑 ${file.path}`}
            value={draftContent}
            onChange={(e) => onChangeDraft(e.target.value)}
            spellCheck={false}
            className="h-full min-h-[320px] w-full resize-none bg-surface-sunken p-3 font-mono text-xs leading-6 text-foreground focus:outline-none"
          />
        ) : (
          <pre
            data-testid="ide-code-pre"
            className="m-0 min-w-full py-2 font-mono text-xs leading-6"
          >
            <code className="block min-w-full">
              {lines.map((lineText, idx) => {
                const lineNumber = idx + 1
                const isSelected = lineNumber === activeLine
                const lineDiagnostics = diagnosticsByLine.get(lineNumber) ?? []
                const hasError = lineDiagnostics.some((d) => d.severity === 'error')
                const hasWarning = !hasError && lineDiagnostics.some((d) => d.severity === 'warning')
                const diffKind = diffKindByLine.get(lineNumber)
                const sensitiveSplit = isSensitive
                  ? splitSensitiveConfigLine(lineText, file.path)
                  : null

                return (
                  <div
                    key={lineNumber}
                    data-line-number={lineNumber}
                    onClick={() => onSelectLine(lineNumber)}
                    className={`group flex min-w-full cursor-pointer items-start px-2 ${
                      isSelected ? 'bg-selected' : 'hover:bg-control'
                    }`}
                  >
                    {/* Diff gutter bar */}
                    <span
                      aria-hidden="true"
                      className={`mr-1.5 mt-1 h-4 w-1 shrink-0 rounded-full ${
                        diffKind === 'add'
                          ? 'bg-success'
                          : diffKind === 'del'
                            ? 'bg-destructive'
                            : 'bg-transparent'
                      }`}
                    />
                    {/* Line number */}
                    <span className="w-10 shrink-0 select-none pr-3 text-right tabular-nums text-muted-foreground">
                      {lineNumber}
                    </span>
                    {/* Diagnostic dot */}
                    <span className="mr-1.5 flex w-2.5 shrink-0 items-center justify-center pt-2">
                      {hasError ? (
                        <span
                          data-testid={`diag-error-line-${lineNumber}`}
                          title={lineDiagnostics.map((d) => d.message).join(' | ')}
                          className="h-2 w-2 rounded-full bg-destructive"
                        />
                      ) : hasWarning ? (
                        <span
                          data-testid={`diag-warn-line-${lineNumber}`}
                          title={lineDiagnostics.map((d) => d.message).join(' | ')}
                          className="h-2 w-2 rounded-full bg-warning"
                        />
                      ) : null}
                    </span>
                    {/* Code content */}
                    <span className="min-w-0 flex-1 whitespace-pre">
                      {sensitiveSplit?.hasSensitiveValue ? (
                        <>
                          <span className="text-[var(--bg-syntax-type)]">{sensitiveSplit.prefix}</span>
                          <SensitiveValueSpan
                            value={sensitiveSplit.secretValue}
                            masked={effectiveMasked}
                          />
                        </>
                      ) : (
                        tokenizeLine(lineText, file.language).map((tok, tIdx) => (
                          <span key={tIdx} className={TOKEN_CLASS[tok.kind]}>
                            {tok.text}
                          </span>
                        ))
                      )}
                    </span>
                  </div>
                )
              })}
            </code>
          </pre>
        )}
      </div>
    </div>
  )
}
