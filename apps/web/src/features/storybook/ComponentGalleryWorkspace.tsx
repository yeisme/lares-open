import { Check, Copy, FileCode2, Folder, Inbox, Layers, Sparkles } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import {
  Badge,
  CollapsibleSection,
  DiffStatBar,
  DrawerSheet,
  EmptyStateCard,
  FilterBar,
  HotkeyHint,
  JsonTreeViewer,
  KbdShortcut,
  Popover,
  ProgressRing,
  SkeletonBlock,
  Tabs,
  TagInput,
  TreeView,
  type PopoverPlacement,
  type TreeNode,
} from '../../primitives/kit-v2'

type GalleryDensity = 'compact' | 'comfortable'
type GallerySurface = 'background' | 'card' | 'sunken'

const SURFACE_CLASS: Record<GallerySurface, string> = {
  background: 'bg-background',
  card: 'bg-card',
  sunken: 'bg-surface-sunken',
}

const SAMPLE_TREE: TreeNode[] = [
  {
    id: 'src',
    label: 'apps/web/src',
    icon: <Folder className="size-3.5" aria-hidden="true" />,
    badge: 3,
    children: [
      {
        id: 'kit-v2',
        label: 'primitives/kit-v2',
        icon: <Folder className="size-3.5" aria-hidden="true" />,
        badge: 12,
        children: [
          {
            id: 'drawer-file',
            label: 'DrawerSheet.tsx',
            icon: <FileCode2 className="size-3.5" aria-hidden="true" />,
          },
          {
            id: 'tabs-file',
            label: 'Tabs.tsx',
            icon: <FileCode2 className="size-3.5" aria-hidden="true" />,
          },
        ],
      },
      {
        id: 'storybook-file',
        label: 'ComponentGalleryWorkspace.tsx',
        icon: <FileCode2 className="size-3.5" aria-hidden="true" />,
      },
    ],
  },
]

const SAMPLE_JSON = {
  kit: 'graphite-studio-v2',
  version: '2.0.0',
  tokens: {
    accent: 'bg-brand',
    hairline: 'border-hairline',
  },
  features: ['DrawerSheet', 'Tabs', 'ProgressRing', 'JsonTreeViewer'],
  strictMode: true,
  unknownValue: null,
}

const SNIPPETS: Record<string, string> = {
  drawer: `<DrawerSheet open={open} onClose={() => setOpen(false)} side="right" title="节点详情">
  <p>Graphite slide-over content</p>
</DrawerSheet>`,
  tabs: `<Tabs
  variant="underline"
  items={[
    { id: 'overview', label: '概览', badge: 3, content: <div>概览内容</div> },
    { id: 'logs', label: '日志', badge: 12, content: <div>日志内容</div> },
  ]}
/>`,
  tags: `<TagInput defaultTags={['graphite', 'oss-kit']} onChange={setTags} />`,
  tree: `<TreeView nodes={nodes} searchQuery={query} defaultExpandedIds={['src']} onSelect={setNode} />`,
  filter: `<FilterBar
  search={search}
  onSearchChange={setSearch}
  facets={facets}
  selectedFacets={selected}
  onToggleFacet={toggleFacet}
  onReset={resetAll}
/>`,
  diff: `<DiffStatBar insertions={42} deletions={11} />`,
  kbd: `<HotkeyHint label="全局搜索" keys={['⌘', '⇧', 'F']} />`,
  ring: `<ProgressRing value={72} tone="brand" label="构建进度" />
<ProgressRing value={null} label="未知状态" />`,
  collapsible: `<CollapsibleSection title="运行时配置" badge="3" storageKey="kit.demo.section">
  <div>可持久化折叠内容</div>
</CollapsibleSection>`,
  popover: `<Popover placement="bottom-start" trigger={<button>打开浮层</button>}>
  <div>轻量 Popover 内容</div>
</Popover>`,
  json: `<JsonTreeViewer data={payload} defaultExpandDepth={2} onCopyPath={handleCopy} />`,
  empty: `<EmptyStateCard title="暂无记录" description="尝试调整筛选条件或新建任务" actionLabel="新建任务" onAction={create} />
<SkeletonBlock variant="card" />`,
}

interface GalleryCardProps {
  id: string
  title: string
  subtitle: string
  snippet: string
  copiedId: string | null
  onCopySnippet: (id: string, code: string) => void
  children: ReactNode
}

function GalleryCard({
  id,
  title,
  subtitle,
  snippet,
  copiedId,
  onCopySnippet,
  children,
}: GalleryCardProps) {
  const [showCode, setShowCode] = useState(false)
  const isCopied = copiedId === id

  return (
    <article
      id={`kit-card-${id}`}
      data-testid={`gallery-card-${id}`}
      className="flex flex-col rounded-lg border border-hairline bg-card shadow-hud-control"
    >
      <header className="flex items-start justify-between gap-2 border-b border-hairline px-4 py-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-foreground">{title}</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowCode((prev) => !prev)}
            className="h-7 rounded-md bg-control px-2.5 text-[11px] font-medium text-foreground transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
          >
            {showCode ? '隐藏代码' : 'TSX 代码'}
          </button>
          <button
            type="button"
            onClick={() => onCopySnippet(id, snippet)}
            aria-label={`复制 ${title} 代码`}
            className="inline-flex h-7 items-center gap-1 rounded-md bg-control px-2.5 text-[11px] font-medium text-foreground transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
          >
            {isCopied ? (
              <>
                <Check className="size-3 text-success" aria-hidden="true" />
                <span className="text-success">已复制</span>
              </>
            ) : (
              <>
                <Copy className="size-3" aria-hidden="true" />
                <span>复制代码</span>
              </>
            )}
          </button>
        </div>
      </header>

      <div className="flex-1 p-4">{children}</div>

      {showCode ? (
        <pre className="overflow-x-auto border-t border-hairline bg-surface-sunken px-4 py-3 font-mono text-[11px] leading-5 text-foreground">
          <code>{snippet}</code>
        </pre>
      ) : null}
    </article>
  )
}

export function ComponentGalleryWorkspace() {
  const [density, setDensity] = useState<GalleryDensity>('compact')
  const [surface, setSurface] = useState<GallerySurface>('background')
  const [copiedId, setCopiedId] = useState<string | null>(null)

  // 1. DrawerSheet state
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerSide, setDrawerSide] = useState<'right' | 'bottom'>('right')

  // 2. Tabs state
  const [tabVariant, setTabVariant] = useState<'underline' | 'pill'>('underline')

  // 3. TagInput state
  const [tags, setTags] = useState<string[]>(['graphite', 'react-19', 'oss-v2'])

  // 4. TreeView state
  const [treeQuery, setTreeQuery] = useState('')
  const [selectedTreeId, setSelectedTreeId] = useState('drawer-file')

  // 5. FilterBar state
  const [filterSearch, setFilterSearch] = useState('')
  const [selectedFacets, setSelectedFacets] = useState<string[]>(['ready'])
  const [sortBy, setSortBy] = useState('recent')

  // 6. DiffStatBar state
  const [diffUnknown, setDiffUnknown] = useState(false)
  const [insertions, setInsertions] = useState(48)
  const [deletions, setDeletions] = useState(14)

  // 8. ProgressRing state
  const [ringValue, setRingValue] = useState<number | null>(72)

  // 10. Popover state
  const [popoverPlacement, setPopoverPlacement] = useState<PopoverPlacement>('bottom-start')

  // 11. JsonTreeViewer state
  const [lastCopiedPath, setLastCopiedPath] = useState<string | null>(null)

  // 12. Empty vs Skeleton state
  const [showSkeleton, setShowSkeleton] = useState(false)

  const handleCopySnippet = (id: string, code: string) => {
    setCopiedId(id)
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(code).catch(() => {})
    }
  }

  const toggleFacet = (id: string) => {
    setSelectedFacets((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    )
  }

  return (
    <div
      data-testid="component-gallery-workspace"
      data-density={density}
      className={`min-h-full space-y-5 p-5 text-foreground ${SURFACE_CLASS[surface]}`}
    >
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-hairline bg-card px-5 py-4 shadow-hud-float">
        <div>
          <div className="flex items-center gap-2">
            <Layers className="size-4 text-brand" aria-hidden="true" />
            <h1 className="text-base font-semibold text-foreground">
              Graphite Studio Component Kit v2
            </h1>
            <Badge variant="brand">12 Primitives</Badge>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            开源 Graphite 工程工作台组件库实时预览：支持密度切换、表面层预览与 TSX 代码片段复制。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 rounded-md border border-hairline bg-surface-sunken p-1">
            <span className="px-1.5 text-[11px] text-muted-foreground">密度</span>
            {(['compact', 'comfortable'] as const).map((item) => (
              <button
                key={item}
                type="button"
                aria-pressed={density === item}
                onClick={() => setDensity(item)}
                className={`h-6 rounded-sm px-2 text-[11px] font-medium transition-colors ${
                  density === item
                    ? 'bg-card text-foreground shadow-hud-control'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {item === 'compact' ? '紧凑' : '舒适'}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 rounded-md border border-hairline bg-surface-sunken p-1">
            <span className="px-1.5 text-[11px] text-muted-foreground">画布</span>
            {(['background', 'card', 'sunken'] as const).map((item) => (
              <button
                key={item}
                type="button"
                aria-pressed={surface === item}
                onClick={() => setSurface(item)}
                className={`h-6 rounded-sm px-2 text-[11px] font-medium transition-colors ${
                  surface === item
                    ? 'bg-card text-foreground shadow-hud-control'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {item}
              </button>
            ))}
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <GalleryCard
          id="drawer"
          title="1. DrawerSheet"
          subtitle="右侧滑出 / 底部抽屉，支持 Esc、遮罩关闭与焦点恢复"
          snippet={SNIPPETS.drawer}
          copiedId={copiedId}
          onCopySnippet={handleCopySnippet}
        >
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setDrawerSide('right')
                setDrawerOpen(true)
              }}
              className="h-8 rounded-md bg-brand px-3 text-xs font-medium text-brand-foreground hover:opacity-90"
            >
              打开右侧抽屉
            </button>
            <button
              type="button"
              onClick={() => {
                setDrawerSide('bottom')
                setDrawerOpen(true)
              }}
              className="h-8 rounded-md bg-control px-3 text-xs font-medium text-foreground hover:bg-control-hover"
            >
              打开底部抽屉
            </button>
          </div>
          <DrawerSheet
            open={drawerOpen}
            onClose={() => setDrawerOpen(false)}
            side={drawerSide}
            title="抽屉示例面板"
            description="支持键盘 Escape 关闭并自动恢复触发按钮焦点。"
            footer={
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="h-7 rounded-md bg-brand px-3 text-xs font-medium text-brand-foreground"
              >
                完成
              </button>
            }
          >
            <p className="text-xs text-muted-foreground">
              当前方向：<span className="font-mono text-foreground">{drawerSide}</span>
            </p>
          </DrawerSheet>
        </GalleryCard>

        <GalleryCard
          id="tabs"
          title="2. Tabs"
          subtitle="ARIA tablist/tab/tabpanel，支持方向键漫游与 underline/pill 变体"
          snippet={SNIPPETS.tabs}
          copiedId={copiedId}
          onCopySnippet={handleCopySnippet}
        >
          <div className="mb-3 flex items-center gap-2">
            <button
              type="button"
              onClick={() =>
                setTabVariant((prev) => (prev === 'underline' ? 'pill' : 'underline'))
              }
              className="h-7 rounded-md bg-control px-2.5 text-[11px] font-medium text-foreground hover:bg-control-hover"
            >
              切换样式：{tabVariant}
            </button>
          </div>
          <Tabs
            variant={tabVariant}
            items={[
              { id: 'overview', label: '概览', badge: 3, content: <p className="text-xs text-muted-foreground">概览面板内容</p> },
              { id: 'events', label: '事件流', badge: 18, content: <p className="text-xs text-muted-foreground">实时事件流面板</p> },
              { id: 'disabled', label: '禁用项', disabled: true, content: <p>不可访问</p> },
            ]}
          />
        </GalleryCard>

        <GalleryCard
          id="tags"
          title="3. Badge & TagInput"
          subtitle="语义徽章与可交互标签输入（Enter 新增、Backspace 删除末项、自动去重）"
          snippet={SNIPPETS.tags}
          copiedId={copiedId}
          onCopySnippet={handleCopySnippet}
        >
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="neutral">Neutral</Badge>
              <Badge variant="brand">Brand</Badge>
              <Badge variant="success">Success</Badge>
              <Badge variant="warning">Warning</Badge>
              <Badge variant="destructive">Destructive</Badge>
              <Badge variant="info">Info</Badge>
            </div>
            <TagInput tags={tags} onChange={setTags} />
          </div>
        </GalleryCard>

        <GalleryCard
          id="tree"
          title="4. TreeView"
          subtitle="层级树导航（role=tree/treeitem），支持方向键展开/折叠与搜索高亮"
          snippet={SNIPPETS.tree}
          copiedId={copiedId}
          onCopySnippet={handleCopySnippet}
        >
          <div className="space-y-2.5">
            <input
              type="search"
              value={treeQuery}
              onChange={(event) => setTreeQuery(event.target.value)}
              placeholder="高亮节点名称..."
              aria-label="TreeView 搜索高亮"
              className="h-8 w-full rounded-md border border-hairline bg-surface-sunken px-2.5 text-xs text-foreground placeholder:text-muted-foreground"
            />
            <TreeView
              nodes={SAMPLE_TREE}
              selectedId={selectedTreeId}
              onSelect={(node) => setSelectedTreeId(node.id)}
              defaultExpandedIds={['src', 'kit-v2']}
              searchQuery={treeQuery}
            />
          </div>
        </GalleryCard>

        <GalleryCard
          id="filter"
          title="5. FilterBar"
          subtitle="搜索框 + 分面胶囊 + 排序 + 生效计数 + 一键清除筛选"
          snippet={SNIPPETS.filter}
          copiedId={copiedId}
          onCopySnippet={handleCopySnippet}
        >
          <FilterBar
            search={filterSearch}
            onSearchChange={setFilterSearch}
            facets={[
              { id: 'ready', label: '就绪', count: 8 },
              { id: 'running', label: '运行中', count: 3 },
              { id: 'failed', label: '失败', count: 1 },
            ]}
            selectedFacets={selectedFacets}
            onToggleFacet={toggleFacet}
            sortOptions={[
              { id: 'recent', label: '最近更新' },
              { id: 'name', label: '名称排序' },
            ]}
            sortBy={sortBy}
            onSortChange={setSortBy}
            onReset={() => {
              setFilterSearch('')
              setSelectedFacets([])
            }}
          />
        </GalleryCard>

        <GalleryCard
          id="diff"
          title="6. DiffStatBar"
          subtitle="比例化 +insertions / -deletions 微型条（tabular-nums + unknown 状态）"
          snippet={SNIPPETS.diff}
          copiedId={copiedId}
          onCopySnippet={handleCopySnippet}
        >
          <div className="space-y-3">
            <DiffStatBar
              insertions={diffUnknown ? null : insertions}
              deletions={diffUnknown ? null : deletions}
            />
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setInsertions((v) => v + 12)}
                className="h-7 rounded-md bg-control px-2.5 text-[11px] text-foreground hover:bg-control-hover"
              >
                +12 新增
              </button>
              <button
                type="button"
                onClick={() => setDeletions((v) => v + 8)}
                className="h-7 rounded-md bg-control px-2.5 text-[11px] text-foreground hover:bg-control-hover"
              >
                +8 删除
              </button>
              <button
                type="button"
                onClick={() => setDiffUnknown((prev) => !prev)}
                className="h-7 rounded-md bg-control px-2.5 text-[11px] text-foreground hover:bg-control-hover"
              >
                {diffUnknown ? '恢复数值' : '切换为未知'}
              </button>
            </div>
          </div>
        </GalleryCard>

        <GalleryCard
          id="kbd"
          title="7. KbdShortcut & HotkeyHint"
          subtitle="多键组合渲染器与快捷键提示行"
          snippet={SNIPPETS.kbd}
          copiedId={copiedId}
          onCopySnippet={handleCopySnippet}
        >
          <div className="flex flex-wrap items-center gap-4">
            <KbdShortcut keys={['⌘', '⇧', 'F']} />
            <KbdShortcut keys={['Ctrl', 'K']} separator="+" size="md" />
            <HotkeyHint label="命令面板" keys={['⌘', 'K']} />
          </div>
        </GalleryCard>

        <GalleryCard
          id="ring"
          title="8. ProgressRing"
          subtitle="纯 SVG 环形进度指示器（unknown=null 时渲染虚线环，永不显示 0%）"
          snippet={SNIPPETS.ring}
          copiedId={copiedId}
          onCopySnippet={handleCopySnippet}
        >
          <div className="flex flex-wrap items-center gap-4">
            <ProgressRing value={ringValue} tone="brand" label="示例进度" />
            <ProgressRing value={null} label="未知进度" />
            <div className="flex flex-col gap-2">
              <input
                type="range"
                min={0}
                max={100}
                value={ringValue ?? 0}
                onChange={(event) => setRingValue(Number(event.target.value))}
                aria-label="调整进度百分比"
                className="w-36"
              />
              <button
                type="button"
                onClick={() => setRingValue((prev) => (prev === null ? 72 : null))}
                className="h-7 rounded-md bg-control px-2.5 text-[11px] text-foreground hover:bg-control-hover"
              >
                {ringValue === null ? '恢复 72%' : '设为 unknown (null)'}
              </button>
            </div>
          </div>
        </GalleryCard>

        <GalleryCard
          id="collapsible"
          title="9. CollapsibleSection"
          subtitle="Graphite 折叠面板，支持徽章、操作槽与 localStorage 状态持久化"
          snippet={SNIPPETS.collapsible}
          copiedId={copiedId}
          onCopySnippet={handleCopySnippet}
        >
          <CollapsibleSection
            title="工作区环境变量"
            subtitle="自动保存展开状态至 localStorage"
            badge={2}
            storageKey="kit-v2.gallery.collapsible"
            headerAction={
              <span className="rounded-sm bg-brand-soft px-1.5 py-0.5 text-[10px] font-medium text-brand">
                Synced
              </span>
            }
          >
            <p className="text-xs text-muted-foreground">
              展开内容区：遵循 hairline 边框与 Graphite 层级规范。
            </p>
          </CollapsibleSection>
        </GalleryCard>

        <GalleryCard
          id="popover"
          title="10. Popover"
          subtitle="零外部依赖轻量弹出层，支持外部 pointerdown 与 Esc 关闭"
          snippet={SNIPPETS.popover}
          copiedId={copiedId}
          onCopySnippet={handleCopySnippet}
        >
          <div className="flex flex-wrap items-center gap-3">
            <Popover
              placement={popoverPlacement}
              trigger={
                <span className="inline-flex h-8 items-center rounded-md border border-hairline bg-control px-3 text-xs font-medium text-foreground hover:bg-control-hover">
                  打开 Popover ({popoverPlacement})
                </span>
              }
            >
              <div className="space-y-1.5">
                <p className="font-medium text-foreground">轻量浮层内容</p>
                <p className="text-muted-foreground">点击外部或按 Escape 自动关闭。</p>
              </div>
            </Popover>

            <select
              aria-label="Popover 位置"
              value={popoverPlacement}
              onChange={(event) => setPopoverPlacement(event.target.value as PopoverPlacement)}
              className="h-8 rounded-md border border-hairline bg-surface-sunken px-2 text-xs text-foreground"
            >
              <option value="bottom-start">bottom-start</option>
              <option value="bottom-end">bottom-end</option>
              <option value="top-start">top-start</option>
            </select>
          </div>
        </GalleryCard>

        <GalleryCard
          id="json"
          title="11. JsonTreeViewer"
          subtitle="可折叠语法着色 JSON 检查器，支持过滤与一键复制 JSONPath"
          snippet={SNIPPETS.json}
          copiedId={copiedId}
          onCopySnippet={handleCopySnippet}
        >
          <div className="space-y-2">
            <JsonTreeViewer
              data={SAMPLE_JSON}
              defaultExpandDepth={2}
              onCopyPath={(path) => setLastCopiedPath(path)}
            />
            {lastCopiedPath ? (
              <p className="font-mono text-[11px] text-muted-foreground">
                最近复制路径：<span className="text-brand">{lastCopiedPath}</span>
              </p>
            ) : null}
          </div>
        </GalleryCard>

        <GalleryCard
          id="empty"
          title="12. EmptyStateCard & SkeletonBlock"
          subtitle="平静 Graphite 空状态卡片与 reduced-motion 安全骨架屏"
          snippet={SNIPPETS.empty}
          copiedId={copiedId}
          onCopySnippet={handleCopySnippet}
        >
          <div className="space-y-3">
            <button
              type="button"
              onClick={() => setShowSkeleton((prev) => !prev)}
              className="h-7 rounded-md bg-control px-2.5 text-[11px] font-medium text-foreground hover:bg-control-hover"
            >
              {showSkeleton ? '显示 EmptyStateCard' : '切换为 SkeletonBlock'}
            </button>
            {showSkeleton ? (
              <SkeletonBlock variant="card" />
            ) : (
              <EmptyStateCard
                icon={<Inbox className="size-5" aria-hidden="true" />}
                title="暂无待处理任务"
                description="当前队列为空，您可以发起新任务或刷新状态。"
                actionLabel="创建示例任务"
                onAction={() => setShowSkeleton(true)}
              />
            )}
          </div>
        </GalleryCard>
      </div>

      <footer className="flex items-center justify-between border-t border-hairline pt-3 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <Sparkles className="size-3.5 text-brand" aria-hidden="true" />
          Graphite Engineering Studio · Zero-hex semantic token compliant
        </span>
        <span className="tabular-nums">12/12 primitives active</span>
      </footer>
    </div>
  )
}
