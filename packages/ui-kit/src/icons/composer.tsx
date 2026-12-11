import { createIcon } from './base'

/**
 * 助手与输入框图标：24 网格、描边 1.75、圆角端点，与 lucide 和本目录其它图标同一套笔画。
 * AgentMark 是助手的头像标（圆头、两根信号小耳朵、一道项圈），在提及芯片与空状态里共用。
 */

export const AgentMark = createIcon('AgentMark', <><path d="M8.2 5.8 7.4 3.2M15.8 5.8l.8-2.6" /><circle cx="7.2" cy="2.8" r=".9" /><circle cx="16.8" cy="2.8" r=".9" /><path d="M5 12.2a7 7 0 0 1 14 0v.6a7 7 0 0 1-14 0z" /><path d="M5.8 16.4c1.6 1.6 3.8 2.4 6.2 2.4s4.6-.8 6.2-2.4" /><path d="M7 19.4c1.4.9 3.1 1.4 5 1.4s3.6-.5 5-1.4" /><circle cx="9.5" cy="11.6" r=".9" /><circle cx="14.5" cy="11.6" r=".9" /></>)

export const MentionGlyph = createIcon('MentionGlyph', <><circle cx="12" cy="12" r="3.4" /><path d="M15.4 12v1.3a2.4 2.4 0 0 0 4.8 0V12a8.2 8.2 0 1 0-3.4 6.6" /></>)
export const CommandGlyph = createIcon('CommandGlyph', <><rect x="3.5" y="3.5" width="17" height="17" rx="4.5" /><path d="M14.5 7.5l-5 9" /></>)
export const TodoHashGlyph = createIcon('TodoHashGlyph', <><path d="M9 4 7.5 20M16.5 4 15 20M4.5 9h16M3.5 15h9" /><path d="M15 17.2l1.8 1.8 3.7-3.8" /></>)
