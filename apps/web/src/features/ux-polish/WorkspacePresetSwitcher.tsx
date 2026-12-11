import { useEffect, useState } from 'react'
import { Check, ChevronDown, LayoutGrid, Plus, RotateCcw, Trash2 } from 'lucide-react'

export interface WorkspacePresetLayout {
  sidebarOpen: boolean
  inspectorOpen: boolean
  density: 'compact' | 'comfortable'
  activePanel: string
}

export interface WorkspacePreset {
  id: string
  name: string
  layout: WorkspacePresetLayout
  isDefault?: boolean
}

export const WORKSPACE_PRESETS_STORAGE_KEY = 'lares.ux.workspace-presets.v1'

export const DEFAULT_WORKSPACE_PRESETS: WorkspacePreset[] = [
  {
    id: 'preset-code-review',
    name: '代码审阅',
    isDefault: true,
    layout: { sidebarOpen: true, inspectorOpen: true, density: 'compact', activePanel: 'diff' },
  },
  {
    id: 'preset-swarm',
    name: 'Swarm 编排',
    isDefault: true,
    layout: { sidebarOpen: true, inspectorOpen: true, density: 'compact', activePanel: 'swarm' },
  },
  {
    id: 'preset-media',
    name: '媒体剪辑',
    isDefault: true,
    layout: { sidebarOpen: false, inspectorOpen: true, density: 'comfortable', activePanel: 'media' },
  },
  {
    id: 'preset-writing',
    name: '专注写作',
    isDefault: true,
    layout: { sidebarOpen: false, inspectorOpen: false, density: 'comfortable', activePanel: 'docs' },
  },
]

function loadPresetsFromStorage(storageKey: string): WorkspacePreset[] {
  if (typeof window === 'undefined' || !window.localStorage) {
    return DEFAULT_WORKSPACE_PRESETS
  }
  try {
    const raw = window.localStorage.getItem(storageKey)
    if (!raw) return DEFAULT_WORKSPACE_PRESETS
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed
    }
  } catch {
    // Ignore corrupted storage and fall back to defaults
  }
  return DEFAULT_WORKSPACE_PRESETS
}

function savePresetsToStorage(storageKey: string, presets: WorkspacePreset[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(presets))
  } catch {
    // Ignore storage quota errors
  }
}

export interface WorkspacePresetSwitcherProps {
  activePresetId?: string
  currentLayout?: WorkspacePresetLayout
  onApplyPreset?: (preset: WorkspacePreset) => void
  storageKey?: string
  className?: string
}

export function WorkspacePresetSwitcher({
  activePresetId,
  currentLayout = { sidebarOpen: true, inspectorOpen: true, density: 'compact', activePanel: 'diff' },
  onApplyPreset,
  storageKey = WORKSPACE_PRESETS_STORAGE_KEY,
  className = '',
}: WorkspacePresetSwitcherProps) {
  const [presets, setPresets] = useState<WorkspacePreset[]>(() => loadPresetsFromStorage(storageKey))
  const [selectedId, setSelectedId] = useState<string>(activePresetId ?? presets[0]?.id ?? '')
  const [open, setOpen] = useState(false)
  const [newName, setNewName] = useState('')

  useEffect(() => {
    if (activePresetId) {
      setSelectedId(activePresetId)
    }
  }, [activePresetId])

  const activePreset = presets.find((p) => p.id === selectedId) ?? presets[0]

  const updatePresets = (next: WorkspacePreset[]) => {
    setPresets(next)
    savePresetsToStorage(storageKey, next)
  }

  const handleApply = (preset: WorkspacePreset) => {
    setSelectedId(preset.id)
    onApplyPreset?.(preset)
    setOpen(false)
  }

  const handleSaveNew = () => {
    const trimmed = newName.trim()
    if (!trimmed) return
    const created: WorkspacePreset = {
      id: `preset-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: trimmed,
      layout: { ...currentLayout },
      isDefault: false,
    }
    const next = [...presets, created]
    updatePresets(next)
    setSelectedId(created.id)
    setNewName('')
    onApplyPreset?.(created)
  }

  const handleDelete = (id: string) => {
    const next = presets.filter((p) => p.id !== id)
    updatePresets(next)
    if (selectedId === id && next[0]) {
      setSelectedId(next[0].id)
    }
  }

  const handleResetDefaults = () => {
    updatePresets(DEFAULT_WORKSPACE_PRESETS)
    setSelectedId(DEFAULT_WORKSPACE_PRESETS[0].id)
  }

  return (
    <div className={`relative inline-flex ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-label="工作区布局预设"
        className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-card px-2 text-xs font-medium text-foreground shadow-hud-control transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <LayoutGrid className="h-3.5 w-3.5 text-muted-foreground" />
        <span className="max-w-28 truncate">{activePreset?.name ?? '选择预设'}</span>
        <ChevronDown className="h-3 w-3 text-muted-foreground" />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="工作区布局预设面板"
          className="absolute left-0 bottom-9 z-50 w-72 rounded-lg border border-hairline bg-card p-2.5 text-card-foreground shadow-hud-lift"
        >
          <div className="mb-2 flex items-center justify-between border-b border-hairline pb-1.5">
            <span className="text-xs font-semibold text-foreground">工作区布局预设</span>
            <button
              type="button"
              onClick={handleResetDefaults}
              aria-label="恢复默认预设"
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <RotateCcw className="h-3 w-3" />
              <span>恢复默认</span>
            </button>
          </div>

          <ul className="max-h-52 space-y-1 overflow-y-auto">
            {presets.map((preset) => {
              const isSelected = preset.id === activePreset?.id
              return (
                <li
                  key={preset.id}
                  className={`flex items-center justify-between gap-1 rounded-md px-2 py-1.5 text-xs ${
                    isSelected ? 'bg-selected text-foreground' : 'hover:bg-control-hover'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleApply(preset)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-none"
                  >
                    <Check
                      className={`h-3.5 w-3.5 shrink-0 ${
                        isSelected ? 'text-brand opacity-100' : 'opacity-0'
                      }`}
                    />
                    <span className="truncate font-medium">{preset.name}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(preset.id)}
                    aria-label={`删除预设 ${preset.name}`}
                    className="rounded p-1 text-muted-foreground hover:bg-control-active hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </li>
              )
            })}
          </ul>

          <div className="mt-2.5 flex items-center gap-1.5 border-t border-hairline pt-2">
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleSaveNew()
              }}
              placeholder="输入新预设名称..."
              aria-label="新预设名称"
              className="h-7 min-w-0 flex-1 rounded-md border border-hairline bg-surface-sunken px-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <button
              type="button"
              onClick={handleSaveNew}
              disabled={!newName.trim()}
              aria-label="保存当前布局预设"
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-brand px-2 text-xs font-medium text-brand-foreground disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>保存</span>
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
