import * as React from 'react'
import { en } from './en'
import { zhCN } from './zh-CN'

/**
 * 极小的内置 i18n：zh-CN 为默认与键的真源，en 必须同键（i18n.test.ts 校验）。
 * 语言偏好 `locale` 属于非敏感 UI 偏好（经 client-core 白名单落 localStorage）；这里只持有内存里的当前值。
 */
export type Locale = 'zh-CN' | 'en'
export type LocalePref = Locale | 'system'
export type MessageKey = keyof typeof zhCN

export const LOCALES: readonly Locale[] = ['zh-CN', 'en']
export const LOCALE_PREFS: readonly LocalePref[] = ['zh-CN', 'en', 'system']
export const MESSAGES: Record<Locale, Record<MessageKey, string>> = { 'zh-CN': zhCN, en }

/** 纯函数：偏好 + 浏览器语言 -> 实际语言。system 下 zh* 走中文，其余走英文 */
export function resolveLocale(pref: LocalePref, navigatorLanguage?: string): Locale {
  if (pref === 'zh-CN' || pref === 'en') return pref
  return (navigatorLanguage ?? 'zh-CN').toLowerCase().startsWith('zh') ? 'zh-CN' : 'en'
}

/** 纯函数：把 {name} 占位符替换为 vars；缺变量保留原占位符 */
export function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m))
}

/** 纯函数：指定语言取文案；缺键返回键本身，绝不抛错 */
export function translate(locale: Locale, key: string, vars?: Record<string, string | number>): string {
  const table = MESSAGES[locale] as Record<string, string>
  return interpolate(table[key] ?? (MESSAGES['zh-CN'] as Record<string, string>)[key] ?? key, vars)
}

let pref: LocalePref = 'zh-CN'
let current: Locale = 'zh-CN'
const listeners = new Set<() => void>()

const navLang = () => (typeof navigator !== 'undefined' ? navigator.language : undefined)

export function getLocale(): Locale {
  return current
}
export function getLocalePref(): LocalePref {
  return pref
}

/** 设置语言偏好：更新内存值、<html lang>，并通知订阅者 */
export function setLocalePref(next: LocalePref): void {
  pref = next
  const resolved = resolveLocale(next, navLang())
  if (typeof document !== 'undefined') document.documentElement.lang = resolved
  if (resolved === current) return
  current = resolved
  for (const l of Array.from(listeners)) l()
}

export function subscribeLocale(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

export type TFunction = (key: MessageKey, vars?: Record<string, string | number>) => string

/** 当前语言取文案（非 React 场景；React 里用 useT 才会随语言切换重渲染） */
export const t: TFunction = (key, vars) => translate(current, key, vars)

/** 订阅当前语言并返回 t；语言切换时组件重渲染 */
export function useT(): TFunction {
  const locale = React.useSyncExternalStore(subscribeLocale, getLocale, () => 'zh-CN' as Locale)
  return React.useMemo<TFunction>(() => (key, vars) => translate(locale, key, vars), [locale])
}

export function useLocale(): Locale {
  return React.useSyncExternalStore(subscribeLocale, getLocale, () => 'zh-CN' as Locale)
}
