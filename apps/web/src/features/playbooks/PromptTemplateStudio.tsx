import { useMemo, useState } from 'react'
import { Check, Copy, Sparkles } from 'lucide-react'
import { copyTextToClipboard, EmptyLiveState } from '../../primitives'
import {
  MOCK_PROMPT_TEMPLATES,
  isPlaybookMockMode,
  type PromptTemplate,
} from './playbooks-mock-data'

export interface PromptTemplateStudioProps {
  mockMode?: boolean
  queryOverride?: string
  templates?: PromptTemplate[]
  className?: string
}

export function extractTemplateVariables(body: string): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  const regex = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g
  let match: RegExpExecArray | null = regex.exec(body)
  while (match !== null) {
    const key = match[1]
    if (!seen.has(key)) {
      seen.add(key)
      result.push(key)
    }
    match = regex.exec(body)
  }
  return result
}

export function interpolateTemplate(
  body: string,
  values: Record<string, string>,
): string {
  return body.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_full, key: string) => {
    const val = values[key]
    return val !== undefined && val !== '' ? val : `{{${key}}}`
  })
}

export function PromptTemplateStudio({
  mockMode,
  queryOverride,
  templates,
  className = '',
}: PromptTemplateStudioProps) {
  const isMock = isPlaybookMockMode(mockMode, queryOverride)
  const items = templates ?? (isMock ? MOCK_PROMPT_TEMPLATES : [])
  const [selectedId, setSelectedId] = useState(items[0]?.id ?? '')
  const [bodyOverride, setBodyOverride] = useState<string | null>(null)
  const [varValues, setVarValues] = useState<Record<string, string>>({
    branch_name: 'feat/workflow-playbook-v2',
    goal_id: 'goal-v2-release',
    file_lease: 'apps/web/src/features/playbooks/',
    verify_command: 'bun test apps/web/src/__tests__/playbooks.test.tsx',
  })
  const [copied, setCopied] = useState(false)

  const selectedTemplate = items.find((t) => t.id === selectedId) ?? items[0]
  const currentBody = bodyOverride ?? selectedTemplate?.body ?? ''

  const variables = useMemo(
    () => extractTemplateVariables(currentBody),
    [currentBody],
  )

  const interpolatedOutput = useMemo(
    () => interpolateTemplate(currentBody, varValues),
    [currentBody, varValues],
  )

  if (!isMock && !templates) {
    return (
      <EmptyLiveState
        title="提示词模板工作室（Live Mode 未连接）"
        description="Fail-Closed：未连接控制面 PromptApp 仓库，绝不捏造团队模板；追加 ?mode=mock 可预览。"
        className={className}
      />
    )
  }

  async function handleCopy() {
    await copyTextToClipboard(interpolatedOutput)
    setCopied(true)
    setTimeout(() => setCopied(false), 1600)
  }

  return (
    <section
      data-testid="prompt-template-studio"
      className={`flex flex-col gap-4 rounded-lg border border-hairline bg-card p-4 shadow-hud-float ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-brand" aria-hidden="true" />
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              Prompt 模板工作室
            </h2>
            <p className="text-xs text-muted-foreground">
              自动提取 {'{{variable}}'} 占位符、实时插值预览并支持一键复制。
            </p>
          </div>
        </div>

        <button
          type="button"
          data-testid="prompt-copy-btn"
          onClick={() => void handleCopy()}
          className="inline-flex h-7 items-center gap-1.5 rounded-md bg-brand px-2.5 text-xs font-medium text-brand-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {copied ? (
            <Check className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>{copied ? '已复制' : '一键复制'}</span>
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {items.map((tpl) => (
          <button
            key={tpl.id}
            type="button"
            data-testid={`prompt-tpl-${tpl.id}`}
            onClick={() => {
              setSelectedId(tpl.id)
              setBodyOverride(null)
            }}
            className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              selectedTemplate?.id === tpl.id
                ? 'border-brand/40 bg-brand-soft text-brand'
                : 'border-hairline bg-surface-sunken text-muted-foreground hover:text-foreground'
            }`}
          >
            {tpl.title}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="flex flex-col gap-2">
          <label className="flex flex-col gap-1 text-xs">
            <span className="font-medium text-foreground">模板正文 (支持 {'{{var}}'})</span>
            <textarea
              data-testid="prompt-template-editor"
              rows={6}
              value={currentBody}
              onChange={(e) => setBodyOverride(e.target.value)}
              className="rounded-md border border-hairline bg-surface-raised p-2.5 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </label>

          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-foreground">
              自动提取变量 ({variables.length})
            </span>
            {variables.length === 0 ? (
              <p className="text-xs text-muted-foreground">未检测到 {'{{variable}}'} 占位符。</p>
            ) : (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {variables.map((v) => (
                  <label key={v} className="flex flex-col gap-1 text-xs">
                    <span className="font-mono text-muted-foreground">{v}</span>
                    <input
                      type="text"
                      data-testid={`prompt-var-${v}`}
                      value={varValues[v] ?? ''}
                      onChange={(e) =>
                        setVarValues((prev) => ({ ...prev, [v]: e.target.value }))
                      }
                      placeholder={`输入 ${v}...`}
                      className="h-8 rounded-md border border-hairline bg-surface-raised px-2 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  </label>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-foreground">实时插值预览</span>
          <pre
            data-testid="prompt-interpolated-preview"
            className="h-full min-h-40 whitespace-pre-wrap rounded-md border border-hairline bg-surface-sunken p-3 font-mono text-xs text-foreground"
          >
            {interpolatedOutput}
          </pre>
        </div>
      </div>
    </section>
  )
}
