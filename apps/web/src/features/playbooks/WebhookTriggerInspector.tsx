import { useState } from 'react'
import { Webhook, Zap } from 'lucide-react'
import { CopyableCodeChip, EmptyLiveState, StatusPill } from '../../primitives'
import {
  MOCK_WEBHOOK_TRIGGERS,
  isPlaybookMockMode,
  type WebhookTriggerRecord,
} from './playbooks-mock-data'

export interface WebhookTriggerInspectorProps {
  mockMode?: boolean
  queryOverride?: string
  triggers?: WebhookTriggerRecord[]
  className?: string
}

export function WebhookTriggerInspector({
  mockMode,
  queryOverride,
  triggers,
  className = '',
}: WebhookTriggerInspectorProps) {
  const isMock = isPlaybookMockMode(mockMode, queryOverride)
  const [items, setItems] = useState<WebhookTriggerRecord[]>(() =>
    triggers ?? (isMock ? MOCK_WEBHOOK_TRIGGERS : []),
  )
  const [selectedId, setSelectedId] = useState<string>(items[0]?.id ?? '')

  if (!isMock && !triggers) {
    return (
      <EmptyLiveState
        title="Webhook 与事件触发器（Live Mode 未连接）"
        description="Fail-Closed：未连接本地事件总线，绝不捏造 Webhook 投递记录；追加 ?mode=mock 可预览 Schema 与测试触发。"
        className={className}
      />
    )
  }

  const selected = items.find((t) => t.id === selectedId) ?? items[0]

  if (!selected) {
    return (
      <EmptyLiveState
        title="暂无 Webhook 触发器"
        description="当前未配置任何本地事件触发规则。"
        className={className}
      />
    )
  }

  function handleTestFire(triggerId: string) {
    setItems((prev) =>
      prev.map((item) => {
        if (item.id !== triggerId) return item
        const nextDelivery = {
          id: `del-sim-${item.deliveries.length + 1}`,
          timestamp: '2026-12-11T15:05:00Z',
          statusCode: 202,
          latencyMs: 24,
          matchedPlaybook: item.targetPlaybookId,
          outcome: 'dispatched' as const,
        }
        return {
          ...item,
          deliveries: [nextDelivery, ...item.deliveries],
        }
      }),
    )
  }

  return (
    <section
      data-testid="webhook-trigger-inspector"
      className={`flex flex-col gap-4 rounded-lg border border-hairline bg-card p-4 shadow-hud-float ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Webhook className="h-4 w-4 text-brand" aria-hidden="true" />
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              本地优先 Webhook 与事件触发检查器
            </h2>
            <p className="text-xs text-muted-foreground">
              查看 Payload Schema 并执行零副作用的 Mock 触发模拟。
            </p>
          </div>
        </div>

        <button
          type="button"
          data-testid="webhook-test-fire-btn"
          onClick={() => handleTestFire(selected.id)}
          className="inline-flex h-7 items-center gap-1.5 rounded-md bg-brand px-2.5 text-xs font-medium text-brand-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Zap className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Mock 测试触发</span>
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            data-testid={`webhook-select-${item.id}`}
            onClick={() => setSelectedId(item.id)}
            className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              selected.id === item.id
                ? 'border-brand/40 bg-brand-soft text-brand'
                : 'border-hairline bg-surface-sunken text-muted-foreground hover:text-foreground'
            }`}
          >
            {item.name}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-hairline bg-surface-raised px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill
            status={selected.enabled ? 'done' : 'unknown'}
            label={selected.enabled ? '已启用' : '已禁用'}
          />
          <span className="font-mono text-muted-foreground">{selected.eventType}</span>
        </div>
        <CopyableCodeChip value={selected.endpoint} label="Endpoint" />
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-foreground">Payload Schema</span>
          <pre
            data-testid="webhook-payload-schema"
            className="max-h-48 overflow-auto rounded-md border border-hairline bg-surface-sunken p-2.5 font-mono text-xs text-foreground"
          >
            {selected.payloadSchema}
          </pre>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-foreground">示例载荷 (Sample Payload)</span>
          <pre className="max-h-48 overflow-auto rounded-md border border-hairline bg-surface-sunken p-2.5 font-mono text-xs text-foreground">
            {selected.samplePayload}
          </pre>
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-foreground">
          投递记录 ({selected.deliveries.length})
        </span>
        <ul data-testid="webhook-delivery-log" className="flex flex-col gap-1.5">
          {selected.deliveries.map((del) => (
            <li
              key={del.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded border border-hairline bg-surface-raised px-2.5 py-1.5 font-mono text-xs"
            >
              <div className="flex items-center gap-2">
                <span className="text-success">{del.statusCode}</span>
                <span className="text-foreground">{del.matchedPlaybook}</span>
              </div>
              <div className="flex items-center gap-3 text-muted-foreground tabular-nums">
                <span>{del.latencyMs} ms</span>
                <span>{del.timestamp}</span>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
