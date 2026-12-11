/**
 * Alma-for-Mobile inspired pocket desk.
 *
 * Four surfaces, all phone-width:
 * 1. QR / pairing-code onboarding with a SHA-256 fingerprint verification badge and one-tap
 *    switching between paired computers.
 * 2. `Needs You` home row: questions, Tier 2 approvals and `unknown` reconciles rise to the top.
 * 3. Tap-to-answer sheet + Tier 2 digest approval sheet. Tier 2 approvals go through
 *    `evaluateApprovalGuard` (revision + payload digest lock, `device_locked` block), and an
 *    `unknown` mutation shows ONLY a single-step reconcile — never a blind retry.
 * 4. Wrapped terminal bar: flip between the clean conversation transcript and a phone-width
 *    terminal with tactile Esc / Ctrl+C / Tab / arrow keys (thumb-sized), plus a typed command row.
 * 5. Mira v7 companion additions: 1-tap `1 / 2 / 3` quick-reply cards on `Needs You` questions,
 *    a computers & devices card with one-tap Wake-on-LAN for sleeping machines, and a pure
 *    7-Agent native quota summary.
 *
 * Only semantic Tailwind utility class names are used in markup (no hex colors, no CSS files).
 */
import { useMemo, useState } from 'react'
import { evaluateApprovalGuard, evaluateMutationRecovery } from '@pa/client-core'
import {
  AGENT_RUNTIME_IDS,
  RemoteMachineWakeRequestSchema,
  normalizePairingTicket,
  selectAgentQuestionDisplay,
  type ActionIntentItem,
  type AgentQuestionPrompt,
  type NativeAgentQuotaItem,
  type NativeAgentQuotaSnapshot,
  type PairingTicketItem,
  type RemoteMachineWakeRequest,
} from '@pa/contracts'
import type { MobileCompanionClient, PairedHostSession } from './e2ee-pairing'

export type MobileLanguage = 'zh' | 'en'

const LABELS = {
  zh: {
    appTitle: '我的助理 · 口袋工作台',
    subtitle: '配对电脑，随手批准',
    pairTitle: '扫码 / 输入配对码',
    pairHint: '扫描桌面端二维码，或粘贴配对票据 JSON',
    pairPlaceholder: '粘贴配对票据 JSON',
    pairSubmit: '确认配对',
    pairCancel: '取消',
    pairInvalid: '配对票据无效或已被篡改',
    fingerprint: '公钥指纹',
    verified: '指纹已验证',
    unverified: '指纹未验证',
    addComputer: '添加电脑',
    switchComputer: '切换电脑',
    activeComputer: '当前电脑',
    noHosts: '尚未配对任何电脑',
    needsYou: '需要你',
    needsYouEmpty: '暂时没有需要你处理的事项',
    questionKind: '等待回答',
    approvalKind: 'Tier 2 审批',
    reconcileKind: '结果未知',
    answerTitle: '点按回答',
    freeformPlaceholder: '或用一句话回答',
    sendFreeform: '发送回答',
    approvalTitle: 'Tier 2 审批',
    approve: '批准执行',
    reject: '拒绝',
    staleDigest: '预览已过期：内容已变化，请重新打开审批',
    lockedBlocked: '设备已锁定：解锁后才能批准',
    tier3Blocked: '高风险（Tier 3）动作不能在手机上批准',
    notAwaiting: '该项已不在等待审批',
    reconcile: '发起对账',
    reconcileOnly: '结果未知：只能对账，禁止重试',
    reconcileGuidance: '先执行单步对账，确认前次未写入后才允许携带原幂等键重提。',
    transcript: '对话',
    terminal: '终端',
    transcriptEmpty: '暂无对话',
    terminalHint: '手机终端 · 点按按键发送',
    close: '关闭',
    keyEsc: 'Esc',
    keyCtrlC: 'Ctrl+C',
    keyTab: 'Tab',
    keyLeft: '←',
    keyUp: '↑',
    keyDown: '↓',
    keyRight: '→',
    keyCtrlD: 'Ctrl+D',
    keyEnter: 'Enter',
    machines: '电脑与设备',
    thisComputer: '这台电脑',
    sshHost: 'SSH 主机',
    sleeping: '休眠',
    wake: '唤醒 (WoL)',
    waking: '唤醒中…',
    noMac: '没有登记 MAC 地址，无法唤醒',
    quickReply: '一键回复',
    quickMore: '个选项，点按回答查看全部',
    quickLocked: '解锁后才能一键回复',
    quotaTitle: '7-Agent 配额',
    quotaUnknown: '未探测到',
    quotaResetIn: '后重置',
    quotaResetUnknown: '重置时间未知',
    quotaTokens: '今日',
    quotaSource: '逐个原生运行时读取，不经网关；未探测到的不按 0 计',
    terminalCommand: '输入命令',
    terminalSend: '发送',
  },
  en: {
    appTitle: 'My Assistant · Pocket Desk',
    subtitle: 'Pair a computer, approve on the go',
    pairTitle: 'Scan / enter pairing code',
    pairHint: 'Scan the desktop QR code or paste the pairing ticket JSON',
    pairPlaceholder: 'Paste pairing ticket JSON',
    pairSubmit: 'Confirm pairing',
    pairCancel: 'Cancel',
    pairInvalid: 'Pairing ticket is invalid or tampered with',
    fingerprint: 'Public key fingerprint',
    verified: 'Fingerprint verified',
    unverified: 'Fingerprint unverified',
    addComputer: 'Add computer',
    switchComputer: 'Switch computer',
    activeComputer: 'Active computer',
    noHosts: 'No paired computer yet',
    needsYou: 'Needs You',
    needsYouEmpty: 'Nothing needs you right now',
    questionKind: 'Waiting for answer',
    approvalKind: 'Tier 2 approval',
    reconcileKind: 'Unknown result',
    answerTitle: 'Tap to answer',
    freeformPlaceholder: 'Or answer in one sentence',
    sendFreeform: 'Send answer',
    approvalTitle: 'Tier 2 approval',
    approve: 'Approve',
    reject: 'Reject',
    staleDigest: 'Preview expired: content changed, reopen the approval',
    lockedBlocked: 'Device locked: unlock before approving',
    tier3Blocked: 'High-risk (Tier 3) actions cannot be approved on mobile',
    notAwaiting: 'This item is no longer awaiting approval',
    reconcile: 'Reconcile',
    reconcileOnly: 'Unknown result: reconcile only, never retry',
    reconcileGuidance: 'Run one reconcile step; only after it proves the write never happened may the original idempotency key be resubmitted.',
    transcript: 'Conversation',
    terminal: 'Terminal',
    transcriptEmpty: 'No conversation yet',
    terminalHint: 'Mobile terminal · tap a key to send',
    close: 'Close',
    keyEsc: 'Esc',
    keyCtrlC: 'Ctrl+C',
    keyTab: 'Tab',
    keyLeft: '←',
    keyUp: '↑',
    keyDown: '↓',
    keyRight: '→',
    keyCtrlD: 'Ctrl+D',
    keyEnter: 'Enter',
    machines: 'Computers & devices',
    thisComputer: 'This computer',
    sshHost: 'SSH host',
    sleeping: 'Sleeping',
    wake: 'Wake (WoL)',
    waking: 'Waking…',
    noMac: 'No MAC address on file, cannot wake',
    quickReply: 'Quick reply',
    quickMore: 'options, tap to answer to see them all',
    quickLocked: 'Unlock to use quick replies',
    quotaTitle: '7-Agent quota',
    quotaUnknown: 'Not probed',
    quotaResetIn: 'until reset',
    quotaResetUnknown: 'Reset time unknown',
    quotaTokens: 'Today',
    quotaSource: 'Read per native runtime, no gateway; a runtime that was not probed is never shown as zero',
    terminalCommand: 'Type a command',
    terminalSend: 'Send',
  },
} as const

export type MobileLabelKey = keyof typeof LABELS.zh

export function mobileLabels(language: MobileLanguage = 'zh'): (key: MobileLabelKey) => string {
  return (key) => LABELS[language][key] ?? LABELS.zh[key]
}

export type NeedsYouKind = 'question' | 'approval' | 'reconcile_required'

export interface NeedsYouItem {
  item_id: string
  kind: NeedsYouKind
  title: string
  updated_at: string
  question?: AgentQuestionPrompt
  intent?: ActionIntentItem
  /** Raw action/run status; `unknown` / `reconcile_required` forces reconcile-only. */
  status?: string
  /** Only items explicitly marked lock-screen safe keep their action enabled while the device is locked. */
  lockScreenSafe?: boolean
}

export function isReconcileOnly(item: NeedsYouItem): boolean {
  if (item.kind === 'reconcile_required') return true
  const status = item.status ?? item.intent?.status
  return status === 'unknown' || status === 'reconcile_required'
}

const KIND_PRIORITY: Record<NeedsYouKind, number> = {
  reconcile_required: 0,
  approval: 1,
  question: 2,
}

/** Unknown/reconcile first, then Tier 2 approvals, then questions; newest first inside a group. */
export function sortNeedsYou(items: readonly NeedsYouItem[]): NeedsYouItem[] {
  return [...items].sort((a, b) => {
    const aRank = isReconcileOnly(a) ? -1 : KIND_PRIORITY[a.kind]
    const bRank = isReconcileOnly(b) ? -1 : KIND_PRIORITY[b.kind]
    if (aRank !== bRank) return aRank - bRank
    return Date.parse(b.updated_at) - Date.parse(a.updated_at)
  })
}

export type TerminalKey = 'esc' | 'ctrl_c' | 'tab' | 'left' | 'up' | 'down' | 'right' | 'ctrl_d' | 'enter'

export type MobileMachineKind = 'local' | 'ssh' | 'sleeping'

/** A computer the pocket desk can reach: this one, an SSH host, or a sleeping device that supports Wake-on-LAN. */
export interface MobileMachine {
  ref: string
  label: string
  kind: MobileMachineKind
  host?: string
  /** Needed to send a Wake-on-LAN magic packet. */
  mac_address?: string
  awake: boolean
  os?: string
}

export interface TranscriptLine {
  id: string
  role: 'user' | 'assistant' | 'tool'
  text: string
}

export interface MobileCompanionAppProps {
  client?: MobileCompanionClient
  language?: MobileLanguage
  deviceLocked?: boolean
  needsYou?: readonly NeedsYouItem[]
  pairedHosts?: readonly PairedHostSession[]
  transcript?: readonly TranscriptLine[]
  /** Parse + pair (returns the session that pairs). Rejects with a message when invalid. */
  onPair?: (rawTicket: unknown) => Promise<PairedHostSession | undefined>
  onVerifyFingerprint?: (ticket: PairingTicketItem) => Promise<boolean> | boolean
  onSwitchHost?: (deviceRef: string) => void
  onAnswer?: (questionId: string, optionId: string) => void
  onFreeformAnswer?: (questionId: string, text: string) => void
  onApprove?: (intent: ActionIntentItem) => void
  onReject?: (intent: ActionIntentItem) => void
  onReconcile?: (item: NeedsYouItem) => void
  onTerminalKey?: (key: TerminalKey) => void
  /** Sends a typed terminal command (thumb-friendly alternative to the key grid). */
  onTerminalCommand?: (command: string) => void
  /** Computers and devices for the pocket machines card. */
  machines?: readonly MobileMachine[]
  /** Machine whose Wake-on-LAN request is in flight. */
  wakingMachineRef?: string | null
  onWakeMachine?: (machine: MobileMachine, request: RemoteMachineWakeRequest) => void
  /** Pure 7-Agent native quota snapshot. */
  agentQuota?: NativeAgentQuotaSnapshot
}

const cardClass =
  'flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 text-foreground shadow-sm'
const buttonPrimary =
  'min-h-11 rounded-xl bg-primary px-4 py-2 text-center text-sm font-semibold text-primary-foreground disabled:opacity-50'
const buttonSecondary =
  'min-h-11 rounded-xl border border-border bg-card px-4 py-2 text-center text-sm font-medium text-foreground'
const badgeClass =
  'inline-flex items-center gap-1 rounded-full border border-border bg-muted px-2 py-0.5 text-xs text-muted-foreground'

function FingerprintBadge({
  ticket,
  verified,
  t,
}: {
  ticket: PairingTicketItem
  verified: boolean
  t: (key: MobileLabelKey) => string
}) {
  return (
    <div className="flex flex-col gap-1" data-testid="fingerprint-badge">
      <span className="text-xs text-muted-foreground">{t('fingerprint')}</span>
      <code className="break-all font-mono text-xs text-foreground">{ticket.fingerprint_sha256}</code>
      <span className={badgeClass} data-verified={verified ? 'true' : 'false'}>
        {verified ? t('verified') : t('unverified')}
      </span>
    </div>
  )
}

export function PairingOnboarding({
  language = 'zh',
  onPair,
  onVerifyFingerprint,
}: Pick<MobileCompanionAppProps, 'onPair' | 'onVerifyFingerprint'> & { language?: MobileLanguage }) {
  const t = mobileLabels(language)
  const [raw, setRaw] = useState('')
  const [ticket, setTicket] = useState<PairingTicketItem | undefined>(undefined)
  const [verified, setVerified] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)

  async function readTicket(value: string) {
    setRaw(value)
    setError(undefined)
    setTicket(undefined)
    setVerified(false)
    if (!value.trim()) return
    let parsed: unknown
    try {
      parsed = JSON.parse(value)
    } catch {
      setError(t('pairInvalid'))
      return
    }
    const normalized = normalizePairingTicket(parsed)
    if (!normalized) {
      setError(t('pairInvalid'))
      return
    }
    setTicket(normalized)
    if (onVerifyFingerprint) {
      const ok = await Promise.resolve(onVerifyFingerprint(normalized)).catch(() => false)
      setVerified(ok)
    }
  }

  async function submit() {
    if (!ticket) {
      setError(t('pairInvalid'))
      return
    }
    try {
      await onPair?.(ticket)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('pairInvalid'))
    }
  }

  return (
    <section className={cardClass} aria-label={t('pairTitle')} data-testid="pairing-onboarding">
      <h2 className="text-base font-semibold">{t('pairTitle')}</h2>
      <p className="text-sm text-muted-foreground">{t('pairHint')}</p>
      <label className="flex flex-col gap-1">
        <span className="text-xs text-muted-foreground">{t('pairPlaceholder')}</span>
        <textarea
          className="min-h-24 rounded-xl border border-border bg-card p-3 font-mono text-xs text-foreground"
          value={raw}
          placeholder={t('pairPlaceholder')}
          aria-label={t('pairPlaceholder')}
          onChange={(event) => {
            void readTicket(event.target.value)
          }}
        />
      </label>
      {ticket ? <FingerprintBadge ticket={ticket} verified={verified} t={t} /> : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <button type="button" className={buttonPrimary} disabled={!ticket} onClick={() => void submit()}>
        {t('pairSubmit')}
      </button>
    </section>
  )
}

function HostSwitcher({
  hosts,
  activeDeviceRef,
  onSwitch,
  onAdd,
  t,
}: {
  hosts: readonly PairedHostSession[]
  activeDeviceRef: string | undefined
  onSwitch?: (deviceRef: string) => void
  onAdd: () => void
  t: (key: MobileLabelKey) => string
}) {
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="host-switcher">
      {hosts.length === 0 ? <span className="text-sm text-muted-foreground">{t('noHosts')}</span> : null}
      {hosts.map((host) => {
        const active = host.device_ref === activeDeviceRef
        return (
          <button
            key={host.device_ref}
            type="button"
            className={active ? buttonPrimary : buttonSecondary}
            aria-pressed={active}
            data-testid={`switch-host-${host.device_ref}`}
            title={`${t('switchComputer')} · ${host.transport}`}
            onClick={() => onSwitch?.(host.device_ref)}
          >
            <span>{host.host_label}</span>
            {host.fingerprint_verified ? <span aria-hidden="true"> ✓</span> : null}
          </button>
        )
      })}
      <button type="button" className={buttonSecondary} onClick={onAdd}>
        {t('addComputer')}
      </button>
    </div>
  )
}

export function NeedsYouRow({
  item,
  t,
  onOpen,
  onReconcile,
  onAnswer,
  locked = false,
  deviceLocked = false,
}: {
  item: NeedsYouItem
  t: (key: MobileLabelKey) => string
  onOpen: (item: NeedsYouItem) => void
  onReconcile: (item: NeedsYouItem) => void
  /** Enables the 1-tap `1 / 2 / 3` quick-reply cards on questions. */
  onAnswer?: (questionId: string, optionId: string) => void
  locked?: boolean
  /** Locks only the quick-reply cards; the main action still opens the sheet, which guards itself. */
  deviceLocked?: boolean
}) {
  const reconcileOnly = isReconcileOnly(item)
  const blocked = locked && !item.lockScreenSafe
  // Quick replies only exist for questions; the same lock / redaction rules as the answer sheet apply.
  const quickBlocked = deviceLocked && !item.lockScreenSafe
  // While locked, non-public options are redacted away by the contract helper, so nothing tappable remains.
  const display = item.kind === 'question' && item.question && !reconcileOnly ? selectAgentQuestionDisplay(item.question, quickBlocked) : null
  const quick = display?.options.slice(0, 3) ?? []
  const optionCount = display?.options.length ?? 0
  const kindLabel = reconcileOnly
    ? t('reconcileKind')
    : item.kind === 'approval'
      ? t('approvalKind')
      : t('questionKind')
  return (
    <li
      className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4"
      data-testid={`needs-you-${item.item_id}`}
      data-kind={reconcileOnly ? 'reconcile_required' : item.kind}
    >
      <div className="flex items-center justify-between gap-2">
        <span className={badgeClass}>{kindLabel}</span>
        <span className="text-xs text-muted-foreground">{item.updated_at}</span>
      </div>
      <p className="text-sm font-medium">{item.title}</p>
      {reconcileOnly ? (
        <div className="flex flex-col gap-1">
          <p className="text-xs text-warning">{t('reconcileOnly')}</p>
          <button type="button" className={buttonPrimary} disabled={blocked} onClick={() => onReconcile(item)}>
            {t('reconcile')}
          </button>
        </div>
      ) : (
        <button type="button" className={buttonPrimary} disabled={blocked} onClick={() => onOpen(item)}>
          {item.kind === 'approval' ? t('approvalTitle') : t('answerTitle')}
        </button>
      )}
      {display ? (
        <div className="flex flex-col gap-1.5" role="group" aria-label={t('quickReply')} data-testid={`quick-replies-${item.item_id}`}>
          {quick.map((option, index) => (
            <button
              key={option.option_id}
              type="button"
              className={buttonSecondary}
              data-testid={`quick-reply-${option.option_id}`}
              data-recommended={option.recommended ? 'true' : 'false'}
              disabled={!display.canAnswer || quickBlocked || !onAnswer}
              onClick={() => onAnswer?.(item.question?.question_id ?? '', option.option_id)}
            >
              <span className="mr-2 inline-flex size-6 items-center justify-center rounded-full bg-muted font-mono text-xs font-semibold text-foreground">
                {index + 1}
              </span>
              <span className="font-medium">{option.label}</span>
            </button>
          ))}
          <p className="text-xs text-muted-foreground">
            {quickBlocked
              ? t('quickLocked')
              : optionCount > quick.length
                ? `${optionCount} ${t('quickMore')}`
                : `1 / 2 / 3 · ${t('quickReply')}`}
          </p>
        </div>
      ) : null}
      {blocked ? (
        <p className="text-xs text-muted-foreground" data-testid={`needs-you-locked-${item.item_id}`}>
          {t('lockedBlocked')}
        </p>
      ) : null}
    </li>
  )
}

export function AnswerSheet({
  question,
  deviceLocked = false,
  language = 'zh',
  onAnswer,
  onFreeformAnswer,
  onClose,
}: {
  question: AgentQuestionPrompt
  deviceLocked?: boolean
  language?: MobileLanguage
  onAnswer?: (questionId: string, optionId: string) => void
  onFreeformAnswer?: (questionId: string, text: string) => void
  onClose: () => void
}) {
  const t = mobileLabels(language)
  const display = selectAgentQuestionDisplay(question, deviceLocked)
  const [freeform, setFreeform] = useState('')
  return (
    <section className={cardClass} aria-label={t('answerTitle')} data-testid="answer-sheet">
      <header className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{t('answerTitle')}</h2>
        <button type="button" className={buttonSecondary} onClick={onClose}>
          {t('close')}
        </button>
      </header>
      <p className="text-sm" data-redacted={display.isRedacted ? 'true' : 'false'}>
        {display.prompt}
      </p>
      {display.options.length > 0 ? (
        <div className="flex flex-col gap-2" role="group" aria-label={t('answerTitle')}>
          {display.options.map((option) => (
            <button
              key={option.option_id}
              type="button"
              className={option.recommended ? buttonPrimary : buttonSecondary}
              data-testid={`answer-option-${option.option_id}`}
              data-recommended={option.recommended ? 'true' : 'false'}
              disabled={!display.canAnswer}
              onClick={() => onAnswer?.(question.question_id, option.option_id)}
            >
              <span className="block font-medium">{option.label}</span>
              {option.description ? (
                <span className="block text-xs text-muted-foreground">{option.description}</span>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}
      {question.allow_freeform && display.canAnswer ? (
        <div className="flex items-end gap-2">
          <label className="flex flex-1 flex-col gap-1">
            <span className="text-xs text-muted-foreground">{t('freeformPlaceholder')}</span>
            <input
              className="min-h-11 rounded-xl border border-border bg-card px-3 text-sm text-foreground"
              value={freeform}
              aria-label={t('freeformPlaceholder')}
              onChange={(event) => setFreeform(event.target.value)}
            />
          </label>
          <button
            type="button"
            className={buttonSecondary}
            disabled={freeform.trim().length === 0}
            onClick={() => onFreeformAnswer?.(question.question_id, freeform.trim())}
          >
            {t('sendFreeform')}
          </button>
        </div>
      ) : null}
    </section>
  )
}

export interface ApprovalAnchor {
  intentId: string
  openedRevision: number
  openedDigest: string
}

const GUARD_MESSAGES: Record<string, MobileLabelKey> = {
  stale_digest_or_revision: 'staleDigest',
  device_locked: 'lockedBlocked',
  tier3_or_unsupported: 'tier3Blocked',
  not_awaiting_approval: 'notAwaiting',
  writer_killed: 'notAwaiting',
}

export function ApprovalSheet({
  intent,
  anchor,
  deviceLocked = false,
  language = 'zh',
  onApprove,
  onReject,
  onClose,
}: {
  intent: ActionIntentItem
  anchor: ApprovalAnchor
  deviceLocked?: boolean
  language?: MobileLanguage
  onApprove?: (intent: ActionIntentItem) => void
  onReject?: (intent: ActionIntentItem) => void
  onClose: () => void
}) {
  const t = mobileLabels(language)
  const guard = evaluateApprovalGuard(intent, anchor, { isLocked: deviceLocked })
  const blockedReason = guard.canApprove ? undefined : GUARD_MESSAGES[guard.reason]
  return (
    <section className={cardClass} aria-label={t('approvalTitle')} data-testid="approval-sheet">
      <header className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{t('approvalTitle')}</h2>
        <button type="button" className={buttonSecondary} onClick={onClose}>
          {t('close')}
        </button>
      </header>
      <p className="text-sm font-medium">{intent.preview_title}</p>
      <p className="text-sm text-muted-foreground">{intent.preview_summary}</p>
      <p className="text-xs text-muted-foreground" data-testid="digest-line">
        {intent.payload_digest.slice(0, 16)} · r{intent.revision}
      </p>
      {blockedReason ? (
        <p role="alert" className="text-sm text-warning" data-testid="approval-blocked">
          {t(blockedReason)}
        </p>
      ) : null}
      <div className="flex gap-2">
        <button
          type="button"
          className={buttonPrimary}
          data-testid="approve-intent"
          disabled={!guard.canApprove}
          onClick={() => onApprove?.(intent)}
        >
          {t('approve')}
        </button>
        <button type="button" className={buttonSecondary} data-testid="reject-intent" onClick={() => onReject?.(intent)}>
          {t('reject')}
        </button>
      </div>
    </section>
  )
}

export function ReconcileSheet({
  item,
  language = 'zh',
  onReconcile,
  onClose,
}: {
  item: NeedsYouItem
  language?: MobileLanguage
  onReconcile: (item: NeedsYouItem) => void
  onClose: () => void
}) {
  const t = mobileLabels(language)
  const policy = evaluateMutationRecovery(item.status ?? item.intent?.status ?? 'unknown', item.intent?.reconcile_outcome)
  return (
    <section className={cardClass} aria-label={t('reconcileOnly')} data-testid="reconcile-sheet">
      <header className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{t('reconcileOnly')}</h2>
        <button type="button" className={buttonSecondary} onClick={onClose}>
          {t('close')}
        </button>
      </header>
      <p className="text-sm">{item.title}</p>
      <p className="text-xs text-muted-foreground">{t('reconcileGuidance')}</p>
      <p className="text-xs text-muted-foreground" data-testid="reconcile-policy">
        {policy.guidanceZh}
      </p>
      <button type="button" className={buttonPrimary} data-testid="reconcile-intent" onClick={() => onReconcile(item)}>
        {t('reconcile')}
      </button>
    </section>
  )
}

const TERMINAL_KEYS: { key: TerminalKey; label: MobileLabelKey }[] = [
  { key: 'esc', label: 'keyEsc' },
  { key: 'ctrl_c', label: 'keyCtrlC' },
  { key: 'tab', label: 'keyTab' },
  { key: 'left', label: 'keyLeft' },
  { key: 'up', label: 'keyUp' },
  { key: 'down', label: 'keyDown' },
  { key: 'right', label: 'keyRight' },
  { key: 'ctrl_d', label: 'keyCtrlD' },
  { key: 'enter', label: 'keyEnter' },
]

/** Thumb-sized keys (min 48px) in two rows; the typed command row is the escape hatch for anything else. */
export function MobileTerminalBar({
  language = 'zh',
  lines = [],
  onKey,
  onCommand,
}: {
  language?: MobileLanguage
  lines?: readonly TranscriptLine[]
  onKey?: (key: TerminalKey) => void
  /** Sends a typed command; without it the command row stays disabled rather than pretending to send. */
  onCommand?: (command: string) => void
}) {
  const t = mobileLabels(language)
  const [command, setCommand] = useState('')
  return (
    <div className="flex flex-col gap-2" data-testid="mobile-terminal">
      <pre className="max-h-64 overflow-auto rounded-xl border border-border bg-surface-sunken p-3 font-mono text-xs text-foreground">
        {lines.map((line) => `${line.role}> ${line.text}`).join('\n')}
      </pre>
      <p className="text-xs text-muted-foreground">{t('terminalHint')}</p>
      <form
        className="flex items-center gap-2"
        data-testid="terminal-command-row"
        onSubmit={(event) => {
          event.preventDefault()
          const trimmed = command.trim()
          if (!trimmed || !onCommand) return
          onCommand(trimmed)
          setCommand('')
        }}
      >
        <input
          className="min-h-12 flex-1 rounded-xl border border-border bg-card px-3 font-mono text-base text-foreground"
          value={command}
          placeholder={t('terminalCommand')}
          aria-label={t('terminalCommand')}
          disabled={!onCommand}
          onChange={(event) => setCommand(event.target.value)}
          data-testid="terminal-command-input"
        />
        <button type="submit" className={buttonSecondary} disabled={!command.trim() || !onCommand} data-testid="terminal-command-send">
          {t('terminalSend')}
        </button>
      </form>
      <div className="grid grid-cols-4 gap-2" role="group" aria-label={t('terminal')}>
        {TERMINAL_KEYS.map(({ key, label }) => (
          <button
            key={key}
            type="button"
            className="min-h-12 rounded-xl border border-border bg-card px-2 text-base font-medium text-foreground"
            data-testid={`terminal-key-${key}`}
            aria-label={t(label)}
            onClick={() => onKey?.(key)}
          >
            {t(label)}
          </button>
        ))}
      </div>
    </div>
  )
}

/** Builds a contract-valid Wake-on-LAN request; a machine without a MAC address can never be woken. */
export function buildWakeRequest(machine: MobileMachine): RemoteMachineWakeRequest | null {
  if (!machine.mac_address) return null
  const parsed = RemoteMachineWakeRequestSchema.safeParse({ machine_ref: machine.ref, method: 'wol', mac_address: machine.mac_address })
  return parsed.success ? parsed.data : null
}

export function WakeOnLanButton({
  machine,
  waking = false,
  onWake,
  t,
}: {
  machine: MobileMachine
  waking?: boolean
  onWake?: (machine: MobileMachine, request: RemoteMachineWakeRequest) => void
  t: (key: MobileLabelKey) => string
}) {
  const request = buildWakeRequest(machine)
  return (
    <button
      type="button"
      className={buttonSecondary}
      disabled={!request || !onWake || waking}
      title={request ? undefined : t('noMac')}
      data-testid={`wake-${machine.ref}`}
      onClick={() => request && onWake?.(machine, request)}
    >
      {waking ? t('waking') : t('wake')}
    </button>
  )
}

export function MachinesCard({
  machines,
  wakingMachineRef,
  onWakeMachine,
  language = 'zh',
}: {
  machines: readonly MobileMachine[]
  wakingMachineRef?: string | null
  onWakeMachine?: (machine: MobileMachine, request: RemoteMachineWakeRequest) => void
  language?: MobileLanguage
}) {
  const t = mobileLabels(language)
  return (
    <section className={cardClass} aria-label={t('machines')} data-testid="mobile-machines">
      <h2 className="text-base font-semibold">{t('machines')}</h2>
      <ul className="flex flex-col gap-2">
        {machines.map((machine) => (
          <li key={machine.ref} className="flex flex-wrap items-center justify-between gap-2" data-testid={`machine-${machine.ref}`} data-kind={machine.kind} data-awake={machine.awake ? 'true' : 'false'}>
            <span className="flex min-w-0 flex-col">
              <span className="text-sm font-medium">{machine.kind === 'local' ? t('thisComputer') : machine.label}</span>
              <span className="text-xs text-muted-foreground">
                {machine.kind === 'local' ? machine.os : machine.kind === 'sleeping' ? t('sleeping') : t('sshHost')}
                {machine.host ? ` · ${machine.host}` : ''}
              </span>
            </span>
            {machine.awake ? (
              <span className={badgeClass} data-verified="true">
                ✓
              </span>
            ) : (
              <WakeOnLanButton machine={machine} waking={wakingMachineRef === machine.ref} onWake={onWakeMachine} t={t} />
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Language-neutral reset countdown, for example `2h 05m`. Empty when the reset time is unknown. */
export function formatResetIn(resetsAt: string | undefined, nowMs: number = Date.now()): string {
  if (!resetsAt) return ''
  const target = Date.parse(resetsAt)
  if (!Number.isFinite(target)) return ''
  const minutes = Math.floor((target - nowMs) / 60_000)
  if (minutes <= 0) return '0m'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`
  return `${Math.floor(hours / 24)}d ${hours % 24}h`
}

export function AgentQuotaSummary({ snapshot, language = 'zh', nowMs }: { snapshot?: NativeAgentQuotaSnapshot; language?: MobileLanguage; nowMs?: number }) {
  const t = mobileLabels(language)
  const byRuntime = new Map((snapshot?.items ?? []).map((item) => [item.runtime, item as NativeAgentQuotaItem | undefined]))
  return (
    <section className={cardClass} aria-label={t('quotaTitle')} data-testid="mobile-agent-quota">
      <h2 className="text-base font-semibold">{t('quotaTitle')}</h2>
      <p className="text-xs text-muted-foreground">{t('quotaSource')}</p>
      <ol className="flex flex-col gap-2">
        {AGENT_RUNTIME_IDS.map((runtime) => {
          const item = byRuntime.get(runtime)
          return (
            <li key={runtime} className="flex flex-col gap-1" data-testid={`quota-${runtime}`} data-missing={item ? 'false' : 'true'}>
              <span className="flex items-center justify-between gap-2 text-sm">
                <span className="font-medium">{item?.display_name ?? runtime}</span>
                {item ? (
                  <span className="tabular-nums text-muted-foreground">
                    <span className="font-semibold text-foreground">{item.primary_used_pct}%</span> · {item.primary_window_label}
                  </span>
                ) : (
                  <span className="text-muted-foreground">{t('quotaUnknown')}</span>
                )}
              </span>
              {item ? (
                <span aria-hidden="true" className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
                  <span className="h-full rounded-full bg-foreground/60" style={{ width: `${Math.min(100, Math.max(0, item.primary_used_pct))}%` }} />
                </span>
              ) : null}
              {item ? (
                <span className="text-xs text-muted-foreground" data-testid={`quota-reset-${runtime}`}>
                  {t('quotaTokens')} {item.today_tokens.toLocaleString()} tokens ·{' '}
                  {item.resets_at ? `${formatResetIn(item.resets_at, nowMs)} ${t('quotaResetIn')}` : t('quotaResetUnknown')}
                  {item.supports_swarm ? ' · Swarm' : ''}
                </span>
              ) : null}
            </li>
          )
        })}
      </ol>
    </section>
  )
}

export function MobileCompanionApp(props: MobileCompanionAppProps) {
  const {
    client,
    language = 'zh',
    deviceLocked = false,
    needsYou = [],
    pairedHosts,
    transcript = [],
    onPair,
    onVerifyFingerprint,
    onSwitchHost,
    onAnswer,
    onFreeformAnswer,
    onApprove,
    onReject,
    onReconcile,
    onTerminalKey,
    onTerminalCommand,
    machines,
    wakingMachineRef,
    onWakeMachine,
    agentQuota,
  } = props
  const t = mobileLabels(language)

  const [hosts, setHosts] = useState<PairedHostSession[]>(() => [...(pairedHosts ?? client?.hosts() ?? [])])
  const [activeDeviceRef, setActiveDeviceRef] = useState<string | undefined>(
    () => pairedHosts?.[0]?.device_ref ?? client?.current()?.device_ref,
  )
  const [pairingOpen, setPairingOpen] = useState(hosts.length === 0)
  const [openItem, setOpenItem] = useState<NeedsYouItem | undefined>(undefined)
  const [anchor, setAnchor] = useState<ApprovalAnchor | undefined>(undefined)
  const [view, setView] = useState<'transcript' | 'terminal'>('transcript')

  const ordered = useMemo(() => sortNeedsYou(needsYou), [needsYou])
  const activeHost = hosts.find((host) => host.device_ref === activeDeviceRef) ?? hosts[0]

  function switchTo(deviceRef: string) {
    setActiveDeviceRef(deviceRef)
    client?.switchHost(deviceRef)
    onSwitchHost?.(deviceRef)
  }

  async function pair(rawTicket: unknown) {
    if (!onPair) return
    const session = await onPair(rawTicket)
    if (!session) return
    setHosts((current) => [...current.filter((host) => host.device_ref !== session.device_ref), session])
    setActiveDeviceRef(session.device_ref)
    setPairingOpen(false)
  }

  function open(item: NeedsYouItem) {
    if (isReconcileOnly(item)) {
      setOpenItem(item)
      setAnchor(undefined)
      return
    }
    if (item.kind === 'approval' && item.intent) {
      setAnchor({
        intentId: item.intent.resource_id,
        openedRevision: item.intent.revision,
        openedDigest: item.intent.payload_digest,
      })
    } else {
      setAnchor(undefined)
    }
    setOpenItem(item)
  }

  function closeSheet() {
    setOpenItem(undefined)
    setAnchor(undefined)
  }

  const sheetItem = openItem ? ordered.find((item) => item.item_id === openItem.item_id) ?? openItem : undefined

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col gap-4 overflow-x-hidden bg-backdrop px-3 py-4 text-foreground sm:px-4" data-testid="mobile-companion-app">
      <header className="flex items-end justify-between gap-3 px-1">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-brand">Mira · Alma Herdr</p>
          <h1 className="truncate text-xl font-semibold tracking-tight">{t('appTitle')}</h1>
          <p className="text-sm text-muted-foreground">{t('subtitle')}</p>
        </div>
        <span className="mb-1 inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-border bg-card text-xs font-semibold text-brand shadow-sm" aria-hidden="true">M</span>
      </header>

      <div className={cardClass} data-testid="active-host">
        <span className="text-xs text-muted-foreground">{t('activeComputer')}</span>
        {activeHost ? (
          <div className="flex flex-col gap-1">
            <span className="text-sm font-medium">
              {activeHost.host_label} · {activeHost.transport}
            </span>
            <span className={badgeClass} data-verified={activeHost.fingerprint_verified ? 'true' : 'false'}>
              {activeHost.fingerprint_verified ? t('verified') : t('unverified')}
            </span>
            <code className="break-all font-mono text-xs text-muted-foreground">{activeHost.fingerprint_sha256}</code>
          </div>
        ) : (
          <span className="text-sm text-muted-foreground">{t('noHosts')}</span>
        )}
        <HostSwitcher
          hosts={hosts}
          activeDeviceRef={activeHost?.device_ref}
          onSwitch={switchTo}
          onAdd={() => setPairingOpen(true)}
          t={t}
        />
      </div>

      {pairingOpen ? (
        <PairingOnboarding
          language={language}
          onPair={async (ticket) => {
            await pair(ticket)
          }}
          onVerifyFingerprint={onVerifyFingerprint}
        />
      ) : null}

      {machines && machines.length > 0 ? <MachinesCard machines={machines} wakingMachineRef={wakingMachineRef} onWakeMachine={onWakeMachine} language={language} /> : null}
      {agentQuota ? <AgentQuotaSummary snapshot={agentQuota} language={language} /> : null}

      <section className="flex flex-col gap-2" aria-label={t('needsYou')}>
        <h2 className="text-base font-semibold">{t('needsYou')}</h2>
        {ordered.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('needsYouEmpty')}</p>
        ) : (
          <ol className="flex flex-col gap-2" data-testid="needs-you-list">
            {ordered.map((item) => (
              <NeedsYouRow key={item.item_id} item={item} t={t} onOpen={open} onReconcile={onReconcile ?? open} onAnswer={onAnswer} deviceLocked={deviceLocked} />
            ))}
          </ol>
        )}
      </section>

      {sheetItem && isReconcileOnly(sheetItem) ? (
        <ReconcileSheet item={sheetItem} language={language} onReconcile={onReconcile ?? closeSheet} onClose={closeSheet} />
      ) : null}

      {sheetItem?.kind === 'approval' && sheetItem.intent && anchor ? (
        <ApprovalSheet
          intent={sheetItem.intent}
          anchor={anchor}
          deviceLocked={deviceLocked}
          language={language}
          onApprove={onApprove}
          onReject={onReject}
          onClose={closeSheet}
        />
      ) : null}

      {sheetItem?.kind === 'question' && sheetItem.question ? (
        <AnswerSheet
          question={sheetItem.question}
          deviceLocked={deviceLocked}
          language={language}
          onAnswer={onAnswer}
          onFreeformAnswer={onFreeformAnswer}
          onClose={closeSheet}
        />
      ) : null}

      <section className={cardClass} aria-label={t('terminal')}>
        <div className="flex gap-2" role="group" aria-label={t('terminal')}>
          <button
            type="button"
            className={view === 'transcript' ? buttonPrimary : buttonSecondary}
            aria-pressed={view === 'transcript'}
            data-testid="view-transcript"
            onClick={() => setView('transcript')}
          >
            {t('transcript')}
          </button>
          <button
            type="button"
            className={view === 'terminal' ? buttonPrimary : buttonSecondary}
            aria-pressed={view === 'terminal'}
            data-testid="view-terminal"
            onClick={() => setView('terminal')}
          >
            {t('terminal')}
          </button>
        </div>
        {view === 'transcript' ? (
          transcript.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('transcriptEmpty')}</p>
          ) : (
            <ol className="flex flex-col gap-2" data-testid="transcript">
              {transcript.map((line) => (
                <li key={line.id} className="rounded-xl bg-muted p-2 text-sm" data-role={line.role}>
                  <span className="text-xs text-muted-foreground">{line.role}</span>
                  <p>{line.text}</p>
                </li>
              ))}
            </ol>
          )
        ) : (
          <MobileTerminalBar language={language} lines={transcript} onKey={onTerminalKey} onCommand={onTerminalCommand} />
        )}
      </section>
    </div>
  )
}
