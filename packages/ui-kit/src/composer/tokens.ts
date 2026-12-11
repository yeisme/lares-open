import type { ComposerMention } from './types'

/** 输入框里被高亮的一段：已选中的 @提及 / #待办、行首认得的 /命令；其余是普通文字 */
export interface ComposerSegment {
  text: string
  kind?: 'mention' | 'todo' | 'command'
  /** 提及段对应的选中对象（染角色色用） */
  mention?: ComposerMention
}

/**
 * 把输入切成高亮段（纯函数）。只高亮「真的会生效」的东西：
 *   @ / # 只认从菜单里选过的对象（手打的 @xxx 不会被当成提及发出去，所以也不染色）；
 *   / 只认行首、名字在命令表里的（commandKnown 判断）。
 * 段落拼起来恒等于原文，镜像层逐字对齐 textarea。
 */
export function tokenizeComposer(text: string, mentions: readonly ComposerMention[], commandKnown: (name: string) => boolean): ComposerSegment[] {
  const marks: { start: number; end: number; kind: NonNullable<ComposerSegment['kind']>; mention?: ComposerMention }[] = []
  const cmd = text.match(/^\/([a-z0-9][a-z0-9_-]{0,31})(?=\s|$)/i)
  if (cmd && commandKnown(cmd[1] ?? '')) marks.push({ start: 0, end: cmd[0].length, kind: 'command' })
  // 长标签优先，避免「小助」吃掉「小助手」的前缀
  const labels = [...mentions].filter((m) => m.kind !== 'scope').sort((a, b) => (b.token ?? b.label).length - (a.token ?? a.label).length)
  for (const m of labels) {
    const sym = m.kind === 'todo' ? '#' : '@'
    const needle = `${sym}${m.token ?? m.label}`
    let from = 0
    for (;;) {
      const at = text.indexOf(needle, from)
      if (at < 0) break
      const end = at + needle.length
      const prev = at === 0 ? '' : text[at - 1]
      if ((prev === '' || /\s/.test(prev ?? '')) && !marks.some((k) => at < k.end && end > k.start)) marks.push({ start: at, end, kind: sym === '#' ? 'todo' : 'mention', mention: m })
      from = end
    }
  }
  marks.sort((a, b) => a.start - b.start)
  const out: ComposerSegment[] = []
  let pos = 0
  for (const k of marks) {
    if (k.start > pos) out.push({ text: text.slice(pos, k.start) })
    out.push(k.mention ? { text: text.slice(k.start, k.end), kind: k.kind, mention: k.mention } : { text: text.slice(k.start, k.end), kind: k.kind })
    pos = k.end
  }
  if (pos < text.length) out.push({ text: text.slice(pos) })
  return out
}

/**
 * 退格整块删：光标（无选区）正好落在 @提及 / #待办 段末尾（或紧跟它插入时带的那个空格之后），
 * 一次删掉整段，不让人一个字一个字地拆坏一个引用。命令段不算（命令有自己的参数态）。返回 null = 照常退格。
 */
export function tokenBackspace(text: string, segments: readonly ComposerSegment[], caret: number, selectionEnd: number): { text: string; caret: number } | null {
  if (caret !== selectionEnd || caret === 0) return null
  let pos = 0
  for (const s of segments) {
    const start = pos
    const end = pos + s.text.length
    pos = end
    if (s.kind !== 'mention' && s.kind !== 'todo') continue
    const trailingSpace = caret === end + 1 && text[end] === ' '
    if (caret === end || trailingSpace) return { text: text.slice(0, start) + text.slice(caret), caret: start }
  }
  return null
}
