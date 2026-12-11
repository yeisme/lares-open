/**
 * mock 媒体夹具目录：与 agent/personal-assistant/fixtures/media/catalog.json 同一批文件
 * （副本在 packages/api-mocks/mock-media/，只在 ?mode=mock 下使用）。由夹具目录生成，勿手改。
 */
export interface MockMediaEntry {
  file: string
  kind: string
  mime: string
  title: string
  size_bytes: number
  preview: Record<string, unknown>
}

export const MOCK_MEDIA_CATALOG: MockMediaEntry[] = [
  {
    "file": "dawn-gradient.png",
    "kind": "image",
    "mime": "image/png",
    "title": "黎明配色参考",
    "preview": {
      "width": 640,
      "height": 400
    },
    "size_bytes": 29350
  },
  {
    "file": "fractal-study.png",
    "kind": "image",
    "mime": "image/png",
    "title": "柔光渐变插画",
    "preview": {
      "width": 640,
      "height": 400
    },
    "size_bytes": 149052
  },
  {
    "file": "cell-pattern.png",
    "kind": "image",
    "mime": "image/png",
    "title": "晨间看板",
    "preview": {
      "width": 640,
      "height": 400
    },
    "size_bytes": 85798
  },
  {
    "file": "test-card.png",
    "kind": "image",
    "mime": "image/png",
    "title": "看板截图示意",
    "preview": {
      "width": 640,
      "height": 400
    },
    "size_bytes": 14680
  },
  {
    "file": "desk-layout.svg",
    "kind": "image",
    "mime": "image/svg+xml",
    "title": "工位布局示意",
    "preview": {
      "width": 320,
      "height": 220
    },
    "size_bytes": 6172
  },
  {
    "file": "chime-chord.wav",
    "kind": "audio",
    "mime": "audio/wav",
    "title": "提示和弦小样",
    "preview": {
      "duration_ms": 3200,
      "peaks": [
        1,
        0.85,
        0.91,
        0.94,
        0.9,
        0.76,
        0.85,
        0.86,
        0.74,
        0.75,
        0.77,
        0.74,
        0.61,
        0.7,
        0.7,
        0.66,
        0.6,
        0.65,
        0.64,
        0.54,
        0.59,
        0.59,
        0.56,
        0.48,
        0.53,
        0.53,
        0.45,
        0.48,
        0.5,
        0.48,
        0.4,
        0.45,
        0.45,
        0.39,
        0.4,
        0.41,
        0.39,
        0.33,
        0.37,
        0.37,
        0.35,
        0.32,
        0.35,
        0.34,
        0.29,
        0.31,
        0.32,
        0.3,
        0.26,
        0.28,
        0.28,
        0.24,
        0.26,
        0.26,
        0.26,
        0.22,
        0.24,
        0.24,
        0.21,
        0.22,
        0.22,
        0.21,
        0.18,
        0.2
      ]
    },
    "size_bytes": 102478
  },
  {
    "file": "morning-loop.mp3",
    "kind": "audio",
    "mime": "audio/mpeg",
    "title": "晨间播报配乐",
    "preview": {
      "duration_ms": 8000,
      "peaks": [
        0.88,
        1,
        1,
        0.88,
        0.87,
        1,
        1,
        0.87,
        0.88,
        1,
        1,
        0.88,
        0.88,
        1,
        1,
        0.88,
        0.88,
        1,
        1,
        0.88,
        0.87,
        1,
        1,
        0.87,
        0.88,
        1,
        1,
        0.88,
        0.88,
        1,
        1,
        0.88,
        0.88,
        1,
        1,
        0.88,
        0.87,
        1,
        1,
        0.87,
        0.88,
        1,
        1,
        0.88,
        0.88,
        1,
        1,
        0.88,
        0.88,
        1,
        1,
        0.88,
        0.87,
        1,
        1,
        0.87,
        0.88,
        1,
        1,
        0.88,
        0.88,
        1,
        1,
        0.88
      ]
    },
    "size_bytes": 48657
  },
  {
    "file": "standup-recap.mp4",
    "kind": "video",
    "mime": "video/mp4",
    "title": "晨会回顾短片",
    "preview": {
      "width": 480,
      "height": 270,
      "duration_ms": 5400
    },
    "size_bytes": 56586
  },
  {
    "file": "weekly-brief.md",
    "kind": "markdown",
    "mime": "text/markdown; charset=utf-8",
    "title": "本周运营简报",
    "preview": {
      "excerpt": "# 本周运营简报 ## 要点 - 三项承诺已有两项拿到完成证据，另一项等待你确认。 - 收件箱里有 **2 封** 需要你亲自回复的邮件。 - 下周一的评审会议已经放进日程。 ## 待你决定 1. 是否把季度复盘推迟到周五。 2. 是否给供应商回函（草稿已备好，未发送）。 > 本简报由 Bot 汇总，任何对外写入都要先经过你批准。"
    },
    "size_bytes": 418
  },
  {
    "file": "research-notes.md",
    "kind": "markdown",
    "mime": "text/markdown; charset=utf-8",
    "title": "资料调研笔记",
    "preview": {
      "excerpt": "# 资料调研笔记 ## 结论 三份来源里两份一致，第三份日期较旧，已标记为待核实。 ## 来源 | 来源 | 日期 | 可信度 | | --- | --- | --- | | 官方文档 | 2026-10 | 高 | | 社区帖子 | 2026-09 | 中 | | 旧博客 | 2025-03 | 低 | ``` 下一步：等子 Agent 回来再合并结论 ```"
    },
    "size_bytes": 328
  },
  {
    "file": "dedupe-notes.ts",
    "kind": "code",
    "mime": "text/plain; charset=utf-8",
    "title": "笔记去重脚本",
    "preview": {
      "excerpt": "// 按标题与正文摘要去重；只读，不写回笔记库 export type Note = { id: string; title: string; body: string }; export function dedupe(notes: Note[]): Note[] { const seen = new Set<string>(); return notes.filter((n) => { const key = n.title.trim().toLowerCase() + '|' + n.body.slice(0, 64); if (seen.has(",
      "language": "typescript",
      "row_count": 12
    },
    "size_bytes": 397
  },
  {
    "file": "expense-summary.csv",
    "kind": "table",
    "mime": "text/csv; charset=utf-8",
    "title": "十月报销汇总",
    "preview": {
      "excerpt": "日期,类别,金额,状态 2026-10-03,交通,86.00,已报销 2026-10-09,餐饮,214.50,已报销 2026-10-15,办公用品,59.90,待审批 2026-10-21,差旅,1280.00,待审批 2026-10-28,交通,42.00,已报销",
      "row_count": 5
    },
    "size_bytes": 207
  },
  {
    "file": "bot-blocky.glb",
    "kind": "model",
    "mime": "model/gltf-binary",
    "title": "方块机器人（可绑到 Bot）",
    "preview": {},
    "size_bytes": 5424
  },
  {
    "file": "prop-plant.glb",
    "kind": "model",
    "mime": "model/gltf-binary",
    "title": "盆栽道具",
    "preview": {},
    "size_bytes": 2676
  }
]
