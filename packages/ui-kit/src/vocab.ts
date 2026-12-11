/**
 * 界面用语表：状态、开关、能力等机器标识到中文的唯一映射。
 * 规则：界面上只显示中文；英文原名 / 原始标识放在 title（悬停）里，供排障对照。
 * 新增文案先加在这里，页面里不要再各写一份。
 */

import { getLocale, t, type MessageKey } from './i18n'

export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'destructive' | 'primary'

/** 通用状态：中文标签 + 英文原名（悬停）+ 色调 */
const STATUS_DATA: Record<string, { label: string; en: string; tone: Tone }> = {
  active: { label: '进行中', en: 'Active', tone: 'info' },
  running: { label: '执行中', en: 'Running', tone: 'info' },
  working: { label: '工作中', en: 'Working', tone: 'info' },
  idle: { label: '空闲', en: 'Idle', tone: 'neutral' },
  waiting: { label: '等待中', en: 'Waiting', tone: 'neutral' },
  due: { label: '今日到期', en: 'Due', tone: 'warning' },
  at_risk: { label: '有风险', en: 'At Risk', tone: 'warning' },
  waiting_approval: { label: '待审批', en: 'Waiting Approval', tone: 'warning' },
  awaiting_approval: { label: '待确认预览', en: 'Awaiting Approval · Tier 2', tone: 'warning' },
  queued: { label: '已排队', en: 'Queued（非终态）', tone: 'info' },
  delivered: { label: '已送达', en: 'Delivered', tone: 'info' },
  completed: { label: '已完成', en: 'Completed', tone: 'success' },
  succeeded: { label: '已生效', en: 'Succeeded', tone: 'success' },
  rescheduled: { label: '已改期', en: 'Rescheduled', tone: 'info' },
  unknown: { label: '结果未知', en: 'Unknown', tone: 'warning' },
  reconcile_required: { label: '需先对账', en: 'Reconcile Required', tone: 'warning' },
  blocked: { label: '受阻', en: 'Blocked', tone: 'destructive' },
  tier3_disabled: { label: '三级操作已禁用', en: 'Tier 3 Disabled', tone: 'destructive' },
  permission_denied: { label: '没有权限', en: 'Permission Denied · 409', tone: 'destructive' },
  events_lost: { label: '事件丢失', en: 'Events Lost', tone: 'destructive' },
  disconnected: { label: '已断开', en: 'Disconnected', tone: 'destructive' },
  cancelled: { label: '已取消', en: 'Cancelled', tone: 'neutral' },
  failed: { label: '失败', en: 'Failed', tone: 'destructive' },
  tombstoned: { label: '已抹除', en: 'Tombstoned', tone: 'neutral' },
  online: { label: '在线', en: 'Online', tone: 'success' },
  offline: { label: '离线', en: 'Offline', tone: 'neutral' },
  locked: { label: '已锁屏', en: 'Locked', tone: 'warning' },
  unsupported: { label: '无法识别', en: 'Unsupported · Fail-Closed', tone: 'destructive' },
}

/** 英文标签列（English column）：与 STATUS_DATA 同键，i18n.test.ts 校验 */
export const STATUS_LABEL_EN: Record<string, string> = {
  active: 'In progress', running: 'Running', working: 'Working', idle: 'Idle', waiting: 'Waiting', due: 'Due today', at_risk: 'At risk',
  waiting_approval: 'Needs approval', awaiting_approval: 'Preview awaiting confirmation', queued: 'Queued', delivered: 'Delivered',
  completed: 'Completed', succeeded: 'Took effect', rescheduled: 'Rescheduled', unknown: 'Outcome unknown', reconcile_required: 'Reconcile first',
  blocked: 'Blocked', tier3_disabled: 'Tier 3 disabled', permission_denied: 'No permission', events_lost: 'Events lost', disconnected: 'Disconnected',
  cancelled: 'Cancelled', failed: 'Failed', tombstoned: 'Erased', online: 'Online', offline: 'Offline', locked: 'Locked', unsupported: 'Unrecognized',
}

/** 对象的 label 是 getter：读取时按当前语言返回，原有 STATUS_VOCAB[x].label 用法不变 */
export const STATUS_VOCAB: Record<string, { label: string; en: string; tone: Tone }> = Object.fromEntries(
  Object.entries(STATUS_DATA).map(([k, v]) => [
    k,
    {
      get label() {
        return getLocale() === 'en' ? (STATUS_LABEL_EN[k] ?? v.en) : v.label
      },
      en: v.en,
      tone: v.tone,
    },
  ]),
)

/** 未收录的状态：不猜测含义，按受阻处理（fail-closed） */
export function statusVocab(status: string): { label: string; en: string; tone: Tone } {
  return STATUS_VOCAB[status] ?? { label: t('vocab.status.unrecognized'), en: status, tone: 'destructive' }
}

/** 五个熔断开关 */
const KILL_SWITCH_DATA = {
  wake: { label: '设备唤醒', desc: '熔断后所有设备都不能被唤醒', en: 'Wake Kill-Switch' },
  runtime: { label: 'Agent 运行', desc: '熔断后停止模型推理和定时巡检', en: 'Runtime Kill-Switch' },
  writer: { label: '对外写入', desc: '熔断后不再向任何外部系统写入', en: 'Writer Domain Kill-Switch' },
  notification: { label: '通知快捷操作', desc: '熔断后通知里的快捷按钮不能直接执行', en: 'Notification Action Kill-Switch' },
  surface: { label: '其他入口', desc: '熔断后只有主控客户端能操作', en: 'Surface Kill-Switch' },
} as const

const KILL_SWITCH_EN = {
  wake: { label: 'Device wake', desc: 'When tripped, no device can be woken' },
  runtime: { label: 'Agent runtime', desc: 'When tripped, model inference and scheduled sweeps stop' },
  writer: { label: 'Outbound writes', desc: 'When tripped, nothing is written to any external system' },
  notification: { label: 'Notification quick actions', desc: 'When tripped, buttons in notifications cannot run directly' },
  surface: { label: 'Other surfaces', desc: 'When tripped, only the primary client can act' },
} as const

export const KILL_SWITCH_VOCAB = Object.fromEntries(
  Object.entries(KILL_SWITCH_DATA).map(([k, v]) => [
    k,
    {
      get label(): string {
        return getLocale() === 'en' ? KILL_SWITCH_EN[k as keyof typeof KILL_SWITCH_EN].label : v.label
      },
      get desc(): string {
        return getLocale() === 'en' ? KILL_SWITCH_EN[k as keyof typeof KILL_SWITCH_EN].desc : v.desc
      },
      en: v.en,
    },
  ]),
) as { [K in keyof typeof KILL_SWITCH_DATA]: { readonly label: string; readonly desc: string; readonly en: string } }

/** 熔断开关状态：开 = 已熔断（通道关闭），关 = 未熔断（正常） */
export const KILL_SWITCH_STATE = {
  get on(): string {
    return t('killswitch.on')
  },
  get off(): string {
    return t('killswitch.off')
  },
}

/** 设备能力 / 入口机制 */
export const CAPABILITY_VOCAB: Record<string, string> = {
  local_wake: '本机唤醒词',
  global_hotkey: '全局快捷键',
  tray: '托盘',
  app_button: '应用内按钮',
  quick_settings: '快捷设置',
  quick_settings_tile: '快捷设置磁贴',
  launcher_shortcut: '桌面快捷方式',
  widget: '桌面小组件',
  lock_screen_notification: '锁屏通知',
  notification_action: '通知按钮',
  notification_actions: '通知按钮',
  headset_button: '耳机按键',
  shortcut: '快捷指令',
  remote_chat: '远程对话',
  lock_state_bridge: '锁屏状态同步',
  microphone_foreground_service: '前台麦克风',
  device_unlock_auth: '解锁验证',
  ui_snapshot_projection: '界面快照',
  typed_intent_handoff: '文字指令转交',
  sse_cursor_recovery: '断线续传',
  unspecified: '未说明',
}

/** 未收录的能力原样显示标识，绝不编造中文名 */
export const capabilityLabel = (id: string) => CAPABILITY_VOCAB[id] ?? id

/** 设备信任级别 */
export const TRUST_TIER_VOCAB: Record<string, string> = {
  trusted_primary: '主力设备',
  companion_verified: '已验证副设备',
  readonly_browser: '只读浏览器',
}

/** 设备平台 */
export const SURFACE_VOCAB: Record<string, string> = {
  windows: 'Windows',
  android: 'Android',
  ios: 'iOS',
  web: '浏览器',
}

/** 唤醒仲裁的裁决 */
export const WAKE_DECISION_VOCAB: Record<string, string> = {
  granted: '已授权一台响应',
  suppressed: '已压下',
  no_grant: '没有授权',
  paused_locked: '锁屏暂停',
  paused_permission: '缺权限暂停',
  offline_local_only: '离线，只在本机响应',
}

/** 唤醒仲裁 / 删除档案的原因；未收录的只说「其他原因」，原名放悬停 */
export const REASON_VOCAB: Record<string, string> = {
  trusted_foreground_preferred: '优先在前台的主力设备',
  os_session_locked_microphone_paused: '系统锁屏，麦克风已暂停',
  user_requested: '你要求删除',
  user_requested_delete: '你要求删除',
  user_verified_privacy_purge: '你确认过的隐私清除',
}
export const reasonLabel = (code: string) => (code ? (REASON_VOCAB[code] ?? '其他原因') : '未说明')

/** 控制面连接状态 */
const localized = <K extends string>(keys: readonly K[], key: (k: K) => MessageKey): Readonly<Record<K, string>> => {
  const o = {} as Record<K, string>
  for (const k of keys) Object.defineProperty(o, k, { enumerable: true, get: () => t(key(k)) })
  return o
}

export const CONNECTION_LABEL = localized(['probing', 'synchronized', 'recovering', 'unavailable'] as const, (k) => `connection.${k}`)

/** 恢复同步的原因 */
export const RECOVERY_REASON = localized(['cursor_expired', 'events_lost', 'revision_gap', 'stream_disconnected'] as const, (k) => `recovery.${k}`)

/** 目标完成规则：整张列表顶部说一次即可 */
export const GOAL_COMPLETION_NOTE = '目标是否完成只认控制面的判定；检查点只是进度提示，运行结束或待办完成都不等于目标完成。'

/** 人才蓝图的性格原型 / 语气 / 模型档 / 摆件 / 权限：市场与试用抽屉只显示中文，原始标识放 title */
export const SOUL_ARCHETYPE_VOCAB: Record<string, string> = {
  strategist: '谋划型', executor: '执行型', guardian: '守护型', challenger: '挑战型', creator: '创作型', steward: '管家型',
}
export const SOUL_TONE_VOCAB: Record<string, string> = {
  executive_concise: '简洁干练', warm_supportive: '温暖体贴', rigorous_analytical: '严谨分析', socratic_challenger: '追问式',
}
export const MODEL_TIER_VOCAB: Record<string, string> = {
  fast_daily: '快速日常', balanced_work: '均衡办公', deep_reasoning: '深度推理',
}
export const STATION_PROP_VOCAB: Record<string, string> = {
  coder_dual_screen: '双屏工位', executive_desk: '行政办公桌', artist_easel: '画架', family_bar: '家庭吧台', scholar_bookshelf: '书架', town_stall: '小镇摊位',
}
export const BLUEPRINT_PERMISSION_VOCAB: Record<string, string> = {
  read_memory_scoped: '读取限定记忆', read_files_scoped: '读取限定文件', propose_writes: '提出写入提案', use_connector_readonly: '只读连接器', join_group_chat: '加入群聊', spend_budget_capped: '限额内花费',
}
export const BOT_ANIMATION_SLOT_VOCAB: Record<string, string> = {
  typing: '敲键盘', discussing: '讨论', off_duty: '下班', reading: '阅读', talking: '发言', holding_sign: '举牌', archiving: '归档', napping: '小憩', coffee: '喝咖啡', walking: '走动', reconciling: '对账', idle: '空闲',
}
export const vocabOr = (table: Record<string, string>, key: string): string => table[key] ?? '其他'

/**
 * 引用用语：`@`、「+」、页面按钮、拖放共用一张表。
 * 引用 = 总称；提及 = 正文里的 Bot / 编队 / 待办 token；附带 = 资产芯片；引用消息 = 引文芯片。
 */
export const REF_VOCAB = {
  reference: '引用',
  addReference: '添加引用',
  mention: '提及',
  attach: '附带',
  quote: '引用消息',
  copyId: '复制 ID',
  attachToComposer: '附带到输入框',
  attachToThread: '附带到会话…',
  kind: { bot: 'Bot', team: '编队', artifact: '资产', todo: '待办', quote: '引用消息', scope: '范围' } as Record<string, string>,
} as const
