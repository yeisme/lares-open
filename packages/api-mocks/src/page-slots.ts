/** ?mode=mock：默认没有插件页（不打扰既有演示）；`page_slots=demo` 时给一个声明式页和一个沙箱页 */
export class MockPageSlotTransport {
  readonly mode = 'mock' as const
  constructor(private readonly demo = false) {}

  async listPageSlots(): Promise<unknown> {
    return { schema: 'lares.page_slots.v1', revision: 1, slots: this.demo ? DEMO_SLOTS : [] }
  }
}

const DEMO_SLOTS = [
  {
    slot_ref: 'page:lares-example-weekly:report',
    plugin_id: 'lares-example-weekly',
    page_id: 'report',
    title: '周报看板',
    icon: 'layout-dashboard',
    nav_group: 'work',
    kind: 'declarative',
    layout: 'stack',
    permissions: ['event.read'],
    tier: 'ui_declarative',
    state: 'enabled',
    blocks: [
      { type: 'metrics', items: [{ label: '完成', value: 12, unit: '项' }, { label: '进行中', value: 3, unit: '项', hint: '含 1 项待你' }, { label: '阻塞', value: null }] },
      { type: 'table', columns: [{ key: 'title', label: '事项' }, { key: 'owner', label: '负责人' }], rows: [{ title: '整理评审纪要', owner: 'Researcher' }], empty_copy: '本周还没有事项' },
      { type: 'board', columns: [{ key: 'todo', label: '待办' }, { key: 'doing', label: '进行中' }, { key: 'done', label: '完成' }], cards: [{ title: '同步飞书日程', column: 'doing' }, { title: '归档周报', column: 'done' }] },
      { type: 'timeline', items: [{ at: '2026-11-20T09:00:00Z', title: '站会', detail: '三人到齐' }] },
      { type: 'doc', blocks: [{ type: 'h2', text: '说明' }, { type: 'p', text: '这是一个声明式页面插件示例。' }, { type: 'list', items: ['只交 JSON', '宿主负责渲染'] }] },
      { type: 'form', fields: [{ name: 'note', label: '补充一句', type: 'text' }], submit_intent: '记录周报补充' },
    ],
  },
  {
    slot_ref: 'page:lares-example-apparatus-lab:lab',
    plugin_id: 'lares-example-apparatus-lab',
    page_id: 'lab',
    title: '装置实验室',
    icon: 'flask-conical',
    nav_group: 'work',
    kind: 'sandbox',
    layout: 'custom',
    entry_html: '<!doctype html><html><body style="font:14px system-ui;margin:16px">装置实验室（沙箱示例）</body></html>',
    height: 320,
    permissions: ['event.read'],
    tier: 'ui_sandbox',
    state: 'enabled',
  },
]
