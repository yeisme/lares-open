import type { SlashCommandItem, UiSnapshot } from '@pa/contracts'

/**
 * 输入框的 `/` 命令菜单与 `@` / `#` 提及菜单。
 * 分级匹配：名字全等 > 前缀 > 词首 > 包含 > 说明包含 > 拼音首字母 / 跳字模糊。
 */

const PINYIN_BOUNDARIES = '阿八嚓哒妸发旮哈讥咔垃妈拏噢妑七呥仨他屲夕丫帀'
const PINYIN_LETTERS = 'abcdefghjklmnopqrstwxyz'
const collator = typeof Intl !== 'undefined' ? new Intl.Collator('zh-Hans-CN') : undefined

/** 汉字取拼音首字母（靠中文排序边界字，不带字库）；非汉字原样小写 */
export function pinyinInitials(text: string): string {
  let out = ''
  for (const ch of text) {
    if (/[一-鿿]/.test(ch) && collator) {
      let letter = ''
      for (let i = PINYIN_BOUNDARIES.length - 1; i >= 0; i--) {
        if (collator.compare(ch, PINYIN_BOUNDARIES[i]) >= 0) {
          letter = PINYIN_LETTERS[i]
          break
        }
      }
      out += letter
    } else if (/[a-z0-9]/i.test(ch)) out += ch.toLowerCase()
  }
  return out
}

/** 越小越靠前；不匹配返回 null */
export function matchRank(name: string, query: string, extra = ''): number | null {
  const q = query.trim().toLowerCase()
  if (!q) return 6
  const n = name.toLowerCase()
  if (n === q) return 0
  if (n.startsWith(q)) return 1
  if (n.split(/[-_\s]/).some((w) => w.startsWith(q))) return 2
  if (n.includes(q)) return 3
  if (extra.toLowerCase().includes(q)) return 4
  if (pinyinInitials(name).startsWith(q) || pinyinInitials(extra).startsWith(q)) return 5
  // 模糊：按顺序跳字命中（rvw → review）；只认名字，至少两个字符，免得一个字母什么都命中
  if (q.length >= 2 && isSubsequence(n, q)) return 5
  return null
}

function isSubsequence(text: string, q: string): boolean {
  let j = 0
  for (const ch of text) if (ch === q[j]) j++
  return j >= q.length
}

export type CommandGroupId = 'local' | 'session' | 'control' | 'runtime'

export interface CommandMenu {
  groups: { id: CommandGroupId; label: string; items: SlashCommandItem[] }[]
  /** 键盘顺序（与 groups 展开后一致） */
  flat: SlashCommandItem[]
}

const GROUP_OF = (c: SlashCommandItem): CommandGroupId => (c.scope === 'client' ? 'session' : c.scope === 'control_plane' ? 'control' : 'runtime')

export function buildCommandMenu(commands: SlashCommandItem[], query: string, opts: { runtimeLabel?: string; localNames?: ReadonlySet<string> } = {}): CommandMenu {
  const labels: Record<CommandGroupId, string> = {
    local: '输入框',
    session: '会话',
    control: '控制面',
    runtime: `运行时${opts.runtimeLabel ? ` · ${opts.runtimeLabel}` : ''}`,
  }
  const seen = new Set<string>()
  const ranked = commands
    .filter((c) => (seen.has(c.name) ? false : (seen.add(c.name), true)))
    .map((c, i) => ({ c, i, r: matchRank(c.name, query.replace(/^\//, ''), c.description) }))
    .filter((x): x is { c: SlashCommandItem; i: number; r: number } => x.r !== null)
  const groups = (['local', 'session', 'control', 'runtime'] as const)
    .map((id) => ({
      id,
      label: labels[id],
      items: ranked
        .filter((x) => (opts.localNames?.has(x.c.name) ? 'local' : GROUP_OF(x.c)) === id)
        .sort((a, b) => a.r - b.r || a.i - b.i)
        .map((x) => x.c),
    }))
    .filter((g) => g.items.length > 0)
  // 有查询时整体按匹配度排组：最好的匹配所在组排前面
  if (query.trim()) {
    const best = (g: (typeof groups)[number]) => Math.min(...g.items.map((c) => ranked.find((x) => x.c === c)!.r))
    groups.sort((a, b) => best(a) - best(b))
  }
  return { groups, flat: groups.flatMap((g) => g.items) }
}

export type MentionKind = 'bot' | 'team' | 'artifact' | 'todo'

export interface MentionOption {
  kind: MentionKind | 'scope'
  ref: string
  label: string
  detail?: string
  /** 插进输入框的文字（不含 @）：Bot 是 `bots:名字`、编队 `teams:名字`；不给就用 label */
  token?: string
  /** 选中后落在哪：inline = 正文里的提及 token；tray = 输入框上方的附带芯片（见 reference.ts） */
  placement?: 'inline' | 'tray'
  /** Bot 头像色相（行左侧画头像用） */
  hue?: number
}

const MENTION_LABEL: Record<MentionKind, string> = { bot: 'Bot', team: '编队', artifact: '资产', todo: '待办' }

/** 无范围时每类最多几条：Bot 再多也不能把资产挤出菜单；单栏能滚动，所以资产可以多给 */
const MENTION_CAP: Record<MentionKind, number> = { bot: 6, team: 4, artifact: 30, todo: 50 }

export type MentionScope = 'bot' | 'team' | 'artifact'

/** 范围前缀：`@bots:` 只看 Bot、`@teams:` 只看编队、`@assets:` 只看资产（单复数都认） */
export const MENTION_SCOPES: { scope: MentionScope; prefix: string; label: string; alias: string[] }[] = [
  { scope: 'bot', prefix: 'bots:', label: '只看 Bot', alias: ['bots', 'bot'] },
  { scope: 'team', prefix: 'teams:', label: '只看编队', alias: ['teams', 'team'] },
  { scope: 'artifact', prefix: 'assets:', label: '只看资产', alias: ['assets', 'asset'] },
]

/** 拆出范围前缀：`bots:小` → { scope: 'bot', rest: '小' }；没有前缀时 scope 为 null */
export function parseMentionScope(query: string): { scope: MentionScope | null; rest: string } {
  const m = query.match(/^([a-z]+):(.*)$/i)
  if (m) {
    const word = (m[1] ?? '').toLowerCase()
    const hit = MENTION_SCOPES.find((s) => s.alias.includes(word))
    if (hit) return { scope: hit.scope, rest: m[2] ?? '' }
  }
  return { scope: null, rest: query }
}

/** 插入输入框的文字：Bot / 编队带范围前缀，读的人一眼知道 @ 的是谁 */
export function mentionToken(kind: MentionKind, label: string): string {
  return kind === 'bot' ? `bots:${label}` : kind === 'team' ? `teams:${label}` : label
}

/** `@` 菜单里资产一行的说明：类型 · 来源 */
export interface MentionAsset {
  artifact_ref: string
  title: string
  kind?: string
  bot_ref?: string
}

export interface MentionMenuOptions {
  /** 资产库里的资产（比快照的「最近成果」多）；与快照里的去重合并 */
  assets?: MentionAsset[]
  /** 最近附带过的资产，排在前面 */
  recentAssetRefs?: string[]
  /** 资产类型的中文名 */
  kindLabel?: (kind: string) => string
  limit?: number
  /** 只要这几类（例如任务负责人只要 Bot + 编队） */
  kinds?: MentionKind[]
  /** 浏览模式（「+」引用面板）：不按类限额，总数放宽到 limit */
  browse?: boolean
  /** 最近用过的对象（`bot:` / `team:` / `artifact:` + ref，新的在前）：空查询时顶上给「最近」一组 */
  recent?: { key: string; at: number }[]
  /** 「最近」行说明里的时间（例如「刚刚」「2 天前」）；不给就只写类型 */
  agoLabel?: (at: number) => string
}

/** `@` 菜单顶部「最近」最多几条 */
export const MENTION_RECENT_CAP = 5

/**
 * `@`：Bot、编队、资产（一列，上下滚动）；`#`：待办。
 * `@bots:` / `@teams:` / `@assets:` 只看一类；只打了前缀的一部分（如 `@b`）时，顶上给「只看 Bot」这样的范围行。
 */
export function buildMentionMenu(snapshot: UiSnapshot, query: string, trigger: '@' | '#' = '@', opts: MentionMenuOptions | number = {}) {
  const o: MentionMenuOptions = typeof opts === 'number' ? { limit: opts } : opts
  const limit = o.limit ?? (o.browse ? 200 : 40)
  const { scope, rest } = trigger === '@' ? parseMentionScope(query) : { scope: null, rest: query }
  const botName = new Map(snapshot.bots.map((b) => [b.bot_ref, b.display_name]))
  const recent = o.recentAssetRefs ?? []
  const seen = new Set<string>()
  const assets = [...snapshot.artifacts_recent, ...(o.assets ?? [])]
    .filter((a) => (seen.has(a.artifact_ref) ? false : (seen.add(a.artifact_ref), true)))
    .map((a, i) => ({ a, i, r: recent.indexOf(a.artifact_ref) }))
    .sort((x, y) => (x.r < 0 ? 1e6 : x.r) - (y.r < 0 ? 1e6 : y.r) || x.i - y.i)
    .map(({ a }) => {
      const parts = [a.kind ? (o.kindLabel?.(a.kind) ?? a.kind) : '', a.bot_ref ? botName.get(a.bot_ref) ?? '' : '', recent.includes(a.artifact_ref) ? '最近用过' : '']
      return { kind: 'artifact' as const, ref: a.artifact_ref, label: a.title, detail: parts.filter(Boolean).join(' · ') || undefined, placement: 'tray' as const }
    })
  const kindOf = new Map([...snapshot.artifacts_recent, ...(o.assets ?? [])].map((a) => [a.artifact_ref, a.kind ? (o.kindLabel?.(a.kind) ?? a.kind) : '']))
  const pool: MentionOption[] =
    trigger === '#'
      ? (snapshot.todos ?? [])
          .filter((t) => t.status !== 'done' && t.status !== 'cancelled')
          .map((t) => ({ kind: 'todo' as const, ref: t.todo_ref, label: t.title, placement: 'inline' as const }))
      : [
          ...snapshot.bots.map((b) => ({ kind: 'bot' as const, ref: b.bot_ref, label: b.display_name, detail: b.role_summary, token: mentionToken('bot', b.display_name), placement: 'inline' as const, hue: b.avatar_hue })),
          ...(snapshot.agent_teams ?? []).filter((t) => t.state !== 'archived').map((t) => ({ kind: 'team' as const, ref: t.team_ref, label: t.display_name, detail: t.purpose, token: mentionToken('team', t.display_name), placement: 'inline' as const })),
          ...assets,
        ].filter((m) => (!scope || m.kind === scope) && (!o.kinds || o.kinds.includes(m.kind)))
  const taken: Record<MentionKind, number> = { bot: 0, team: 0, artifact: 0, todo: 0 }
  const ranked = pool
    .map((m, i) => ({ m, i, r: matchRank(m.label, rest, `${m.ref} ${m.detail ?? ''}`) }))
    .filter((x): x is { m: MentionOption; i: number; r: number } => x.r !== null)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .filter((x) => {
      const k = x.m.kind as MentionKind
      if (scope || o.browse) return true
      return taken[k] < MENTION_CAP[k] ? (taken[k]++, true) : false
    })
    .slice(0, limit)
    .map((x) => x.m)
  // 「最近」：只在 `@` 空查询、没限定范围时出现；不在当前列表里的（已删、没权限、能力关了）直接跳过
  const recentRows: MentionOption[] = []
  if (trigger === '@' && !scope && !rest.trim() && o.recent?.length) {
    const byKey = new Map(pool.map((m) => [`${m.kind}:${m.ref}`, m]))
    for (const r of o.recent) {
      const m = byKey.get(r.key)
      if (!m || recentRows.some((x) => x.ref === m.ref && x.kind === m.kind)) continue
      // 行右侧已有类型标签：说明写「多久前 · 角色 / 资产类型」
      const about = m.kind === 'artifact' ? kindOf.get(m.ref) : m.detail
      recentRows.push({ ...m, detail: [o.agoLabel?.(r.at) ?? '', about ?? ''].filter(Boolean).join(' · ') || undefined })
      if (recentRows.length >= MENTION_RECENT_CAP) break
    }
  }
  const inRecent = new Set(recentRows.map((m) => `${m.kind}:${m.ref}`))
  const groups: { id: MentionKind | 'scope' | 'recent'; label: string; items: MentionOption[] }[] = (['bot', 'team', 'artifact', 'todo'] as const)
    .map((kind) => ({ id: kind, label: MENTION_LABEL[kind], items: ranked.filter((m) => m.kind === kind && !inRecent.has(`${m.kind}:${m.ref}`)) }))
    .filter((g) => g.items.length)
  if (recentRows.length) groups.unshift({ id: 'recent', label: '最近', items: recentRows })
  // 打了范围前缀的开头（`@b`、`@as`）：顶上给范围行，选中后变成 `@bots:` 继续筛
  const q = query.trim().toLowerCase()
  if (trigger === '@' && !scope && q && !o.kinds) {
    const scopes = MENTION_SCOPES.filter((s) => s.alias[0]!.startsWith(q)).map((s) => ({ kind: 'scope' as const, ref: s.prefix, label: `@${s.prefix}`, detail: s.label, token: s.prefix }))
    if (scopes.length) groups.unshift({ id: 'scope', label: '范围', items: scopes })
  }
  return { groups, flat: groups.flatMap((g) => g.items), scope }
}

/** 光标前的触发词：`/cmd`（只认行首）、`@名字`、`#待办`；没有返回 null */
export function triggerAt(text: string, caret: number): { trigger: '/' | '@' | '#'; query: string; start: number } | null {
  const before = text.slice(0, caret)
  const slash = before.match(/^\/([^\s/]*)$/)
  if (slash) return { trigger: '/', query: slash[1], start: 0 }
  const m = before.match(/(^|\s)([@#])([^\s@#]*)$/)
  if (!m) return null
  return { trigger: m[2] as '@' | '#', query: m[3], start: caret - m[3].length - 1 }
}

/** 整条输入是否是一条命令：`/name args` */
export function parseSlashInput(text: string): { name: string; args: string } | null {
  const m = text.trim().match(/^\/([a-z0-9][a-z0-9_-]{0,31})(?:\s+([\s\S]*))?$/i)
  return m ? { name: m[1].toLowerCase(), args: (m[2] ?? '').trim() } : null
}

export interface CommandOption {
  value: string
  label: string
  detail?: string
}

/**
 * 命令参数候选：hint 写成「ask | code | plan」（至少两项、每项是一个词）时拆成候选；
 * 其余 hint（「待办标题」这类说明）不算候选，仍是自由输入。
 */
export function commandOptions(cmd: Pick<SlashCommandItem, 'hint'> & { options?: CommandOption[] }): CommandOption[] {
  if (cmd.options?.length) return cmd.options
  const parts = (cmd.hint ?? '').split('|').map((x) => x.trim())
  if (parts.length < 2 || !parts.every((x) => /^[\w.:-]{1,32}$/.test(x))) return []
  return [...new Set(parts)].map((value) => ({ value, label: value }))
}
