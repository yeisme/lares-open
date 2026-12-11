## 1. 实现
- [x] 1.1 `TaskQuickInput`（`@` `#` `!` 候选）与 `serializeQuickAdd` 回填；新建表单、快捷栏对话框改用它
- [x] 1.2 任务编辑器：双击 / `E` / `Enter` / `@` `#` `!` 打开；保存不派发
- [x] 1.3 白板 v2：自适应卡高、悬停动作与「⋯」菜单、泳道容器、右侧 Bot 栏
- [x] 1.4 反向派发：Bot 拖到任务卡，亮起 / 标红并说明原因，复用派发确认
- [x] 1.5 键位：`N` / `⌘N`、`/`、任务与会话键位组、Esc 逐层关闭
- [x] 1.6 自适应：NavLayout / SectionNav 容器查询、看板横向吸附、筛选条换行、资产列表列按容器显隐
- [x] 1.7 会话路由 `#/bots/<kind>/<ref>`、旧 `?c=` 替换、复制链接、待处理页签
- [x] 1.8 需要你的入口落到会话（编队子运行落到编队会话）；回放页返回优先退回

## 2. 验证
- [x] 2.1 e2e：whiteboard-v2、bots-routing、responsive，以及 todos / todo-kanban / whiteboard / dispatch / sessions / shell-hud / assets 回归
- [x] 2.2 单测：quick-add 往返、白板测高布局、会话路由
- [x] 2.3 typecheck、lint、全量 verify
- [x] 2.4 28878 用新 dist 重启并只读检查
