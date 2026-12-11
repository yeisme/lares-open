status: draft
owner: lares-web
updated: 2026-11-25
openspec: openspec/changes/lares-agent-team-ux-v1


# 全量 E2E 分诊记录

## 2026-11-26 收口逐条复跑

从 `fa6c489` 归档隔离。修前沿用 `359551d` 的 Web 构建，两提交间只有文档及 live 测试夹具改动。修后使用同一归档加本批改动重建，逐个 spec 从 `apps/web` 跑。

| `359551d` 失败条目 | `fa6c489` 独立修前输出 | 本批修后独立输出 | 判定与处理 |
| --- | --- | --- | --- |
| `bots-v4-contract.spec.ts:112` 外发预检 | `3 passed (19.3s)`。历史全量报 `Error: element(s) not found` | `3 passed (34.1s)` | 单跑未复现挂载失败。用既有 `openLive` 等真实 SSE 连接就绪，保留预检、脱敏、外发阻断和放行断言。历史挂载失败原因未证实。 |
| `cockpit.spec.ts:109` 访客 | `1 failed`、`11 passed (25.2s)`。静音 `Expected: 0`、`Received: 1` | `12 passed (20.8s)` | `agent-cockpit` 规格明示访客隐藏静音。修复后原 Axe 断言进一步发现 `scrollable-region-focusable`，补只读观察者的键盘焦点入口。 |
| `motion.spec.ts:55` 助手球 | `1 failed`、`5 passed (14.8s)`。`Expected: 2`、`Received: 1` | `6 passed (13.9s)` | `bee2f7c` 已明确只有进场走 View Transition。严格断言展开一次，Esc 后球显示且输入条隐藏，减少动效时计数保持一次。 |
| `workbench-shell.spec.ts:168` 深色 | `1 failed`、`5 passed (7.2s)`。`Expected: "rgb(10, 12, 15)"`、`Received: "rgb(20, 21, 23)"` | `6 passed (7.2s)` | `61cd6da` 的统一灰阶 `workbench-surface` 是现行设计。深浅各验精确色值，保留可见文本对比度门槛。 |
| `session-auth-live.spec.ts:55` 设备配对 | `1 passed (7.2s)`。历史全量 `spawn bun ENOENT` | `1 passed (7.3s)` | `fa6c489` 已迁到同仓 live 后端。 |
| `web-push-live.spec.ts:45` 通知 | `1 passed (3.0s)`。历史全量 `spawn bun ENOENT` | `1 passed (2.9s)` | `fa6c489` 已迁到同仓 live 后端。浏览器状态为 `denied`，验证现有明确拒绝状态及公钥路由。 |
| `workbench.spec.ts:135` 同源 BFF | `4 passed (15.4s)`。历史全量 `spawn bun ENOENT` | `4 passed (15.3s)` | `fa6c489` 已迁到同仓 live 后端。 |

`steward.spec.ts:33` 是 `52cafce` 的额外历史项，`359551d` 全量已通过。本批独立修前 `5 passed (16.6s)`，最终构建独立 `5 passed (16.5s)`。模型关闭、保存和生成断言均执行。现有证据支持历史偶发，具体触发条件未复现。

独立复跑命令如下。`spec` 取表中相应文件名，`build` 取归档修前的 `/tmp/lares-full-359551d.CeTt3N/dist` 或修后的 `dist`。观察者键盘入口和 Steward 最终复核使用 `final-dist`。逐份日志和 JSON 均在 `/tmp/lares-e2e-final.2OA9GD/`。

```sh
cd apps/web
PA_E2E_PORT=9986 PA_E2E_OUT_DIR="$build" PA_E2E_ARTIFACTS_DIR="$run/shots" \
  PLAYWRIGHT_JSON_OUTPUT_FILE="$run/$spec.json" \
  bunx playwright test "tests/e2e/$spec.spec.ts" --workers=1 --reporter=line,json --output="$run/$spec"
```

## 2026-11-25 359551d 全量复测

基线提交为 `359551d`。隔离归档副本端口 `9988`，单 worker。Playwright 原始汇总为 `7 failed`、`12 skipped`、`605 passed (24.3m)`，退出码 `1`。失败包含 egress 预检按钮不存在、cockpit 访客静音、View Transition 计数、Workbench 深色旧色值，以及三个旧兄弟仓库 live 启动 `spawn bun ENOENT`。

本批清理了 3 条旧兄弟仓库启动簇。三个 live spec 共用 `apps/web/tests/e2e/live-backend.ts`，从仓库内 `server/src/main.ts` 启动隔离内存后端，使用临时状态目录并在结束时关闭和删除。修后定向命令与结果如下。

```sh
cd apps/web
PA_E2E_PORT=9989 PA_E2E_OUT_DIR=/tmp/lares-full-359551d.CeTt3N/dist PLAYWRIGHT_JSON_OUTPUT_FILE=/tmp/lares-full-359551d.CeTtN/shared-focused2.json bunx playwright test tests/e2e/session-auth-live.spec.ts tests/e2e/web-push-live.spec.ts tests/e2e/workbench.spec.ts --workers=1 --reporter=line,json --output=/tmp/lares-full-359551d.CeTtN/shared-focused2
# 6 passed (22.8s)
```

本批修复后再次全量复测，原样汇总为 `12 skipped`、`612 passed (24.3m)`，退出码 `0`，7 条失败全部清零。此次复测 12 条 skipped 均来自需显式 live 环境的 intranet / social-workos 用例。

## 2026-11-25 7ade3b2 全量复测（实际跑在 52cafce 上）

这一轮**跑的是 `52cafce`，不是 `7ade3b2`**：21:23:21 开跑时 HEAD 还是 `52cafce`；`7ade3b2` 改的三个 spec 在 21:23:44 与 21:26:57 才落盘，Playwright 开跑前已经收完用例，所以构建和 spec 都是 `52cafce` 的。`7ade3b2` 只改 e2e 与本文档，不影响 bundle；它修的 #1、#8 两条，在这组数字里仍算失败。

开跑前 `uptime`：1/5/15 分钟负载 `23.32, 246.77, 577.86`（128 核）。15 分钟值是早些时候的峰值留下的，开跑时 1 分钟负载已回到 23，跑的过程中在 22–35 之间。前一轮在 c8c5caf 上、负载高峰时起跑的全量跑到 509/624 时主动停掉，不计入。

```sh
cd apps/web
bun run build -- --outDir /tmp/e2el3-build --emptyOutDir
PA_E2E_PORT=4673 PA_E2E_OUT_DIR=/tmp/e2el3-build PLAYWRIGHT_JSON_OUTPUT_FILE=/tmp/full-52cafce.json \
  bunx playwright test --workers=1 --reporter=line,json --output=/tmp/e2el3/full/artifacts > /tmp/e2el3/full/full.log 2>&1
```

共 **624 条**，退出码 `1`。Playwright 汇总原文：

```text
  20 failed
  13 skipped
  591 passed (28.4m)
```

JSON `stats`：`expected 591`、`unexpected 20`、`skipped 13`、`flaky 0`。

| # | spec:行 / 用例 | 根因簇 | 错误摘要 |
| ---: | --- | --- | --- |
| 1 | `agents-board.spec.ts:24` A2. 队列接口没开放… | 测试落后于产品（`7ade3b2` 已改 spec） | 本轮是 `page.goto: net::ERR_NETWORK_CHANGED`，没进入断言 |
| 2 | `bots-redesign.spec.ts:27` Agent 调度：并行步进器可调整上限 | 测试落后于产品 · 已修（`7ade3b2`） | 容量读成 `4/4 在跑`，旧断言期望数字（`NaN`） |
| 3 | `cockpit.spec.ts:109` C10. 访客只读… | 功能 · 驾驶舱访客态 | `cockpit-mute` 期望 0 个，实际 1 个 |
| 4 | `motion.spec.ts:55` V1. 助手球 ↔ 输入条 View Transition | 功能 · 动效 | View Transition 次数期望 2，实际 1 |
| 5 | `office-workbench.spec.ts:53` O1. Prompt App Hub… | 对比度 · 选中行徽章 | axe color-contrast：选中行中性 Badge 4.49 |
| 6 | `office-workbench.spec.ts:187` O3. 记忆库… | 对比度 · 选中行徽章 | axe color-contrast：选中行中性 Badge 4.49 |
| 7 | `polish-v12-b.spec.ts:44` B3. axe…：dark 1440 | 对比度 · 选中行徽章 | axe color-contrast：选中裁决行 info Badge「推荐」4.44 |
| 8 | `polish-v12-b.spec.ts:44` B3. axe…：dark 390 | 对比度 · 选中行徽章 | 同 #7 |
| 9 | `steward.spec.ts:33` S2. 设置页：保存地址/模型/密钥… | 功能 · 只在全量里失败 | 「模型关闭 · 不花钱」不可见；单跑 `steward.spec.ts` 为 `5 passed`，疑似前序用例残留状态 |
| 10 | `workbench-shell.spec.ts:168` S6. 深色主题：工坊… | Workbench 退役面 | 背景期望 `rgb(10, 12, 15)` |
| 11–20 | `workbench-telemetry.spec.ts:16/25/39/46/53/65/81/88/98/108` | Workbench 溯源 · 已修（见下文定向复跑） | 7 条 30s 超时，2 条等待谓词 15s 超时，1 条 Tab 焦点不在热区 |

按根因分簇：Workbench 退役面 11 条；对比度（选中行徽章）4 条；测试落后于产品 2 条（`7ade3b2` 已处理）；功能单条 3 条（C10、V1、S2）。**布局类（圆角/间距/重叠/挤压/换行/窄屏坐标）0 条。** 9ebbca7 基线里的跨仓 live 3 条（#22、#30、#47）本轮没有失败。

### 本批已修 · 选中行徽章对比度（#15、#16、#18、#19）

布局类已经清零，本批改清条数最多的样式簇。4 条同一个根因：深色主题的 `--bg-selected` 是系统蓝 16%，选中行上的芯片还要叠一层半透明底（中性 Badge 的 `bg-control` 白 7%，info Badge 的 `bg-info/15`）。叠完后 11px 次要字只有 4.49（`#a6aab4` 在 `#2e4157` 上）和 4.44（`#64b5ff` 在 `#294665` 上），差一点到 4.5。

修样式，不改断言：深色 `--bg-selected` 从 16% 降到 13%（`apps/web/src/styles/tailwind.css`，`packages/tokens/src/colors.ts` 同步镜像，`tests/unit/tokens.test.ts` 守着两边一致）。按 WCAG 公式估算，中性 4.46 → 4.64，info 4.40 → 4.57；选中行与卡片的亮度比由 1.21 变为 1.16，仍分得开。浅色 9% 不动。临时 probe 用 axe 只跑 `color-contrast`：修前三个面 5 个节点，修后 0 个。

```sh
cd apps/web
PA_E2E_PORT=4674 PA_E2E_OUT_DIR=/tmp/e2el3-after bunx playwright test \
  tests/e2e/office-workbench.spec.ts:53 tests/e2e/office-workbench.spec.ts:187 tests/e2e/polish-v12-b.spec.ts:44 --workers=1 --reporter=line
```

- 修前构建（`/tmp/e2el3-build`）同一命令：`4 failed`、`2 passed`（失败为 O1、O3、B3 dark 1440、B3 dark 390）。
- 修后构建（`/tmp/e2el3-after`）：`6 passed (32.0s)`。
- 截图在 `herdr-survey/lares-design/e2e-layout3/`（`before-*` / `after-*`：APPS、MEM、GROUP1440、GROUP390）。

## 2026-11-25 全量 E2E 基线（9ebbca7）

基线锁定 `9ebbca7077b3ebdab71953408f7b9708e358bc5d`，执行主机为 `qianxi-node`。`git pull --ff-only origin develop` 返回 `Already up to date.`。隔离运行前 `uptime` 的 1/5/15 分钟负载为 `34.96, 32.78, 38.40`。`ss -ltnp 'sport = :9975'` 仅返回表头，启动预览后 HTTP 200。

基线副本来自 `git archive 9ebbca7`，沿用本机已安装的依赖，构建和截图均留在 `/tmp`。9971、9972 的初次全量在 Playwright webServer 启动阶段超时。9974 运行期间，共享 dist 文件被重建并一度返回 404，该次运行主动中止。以下数据来自独立目录和端口 9975 的完整单 worker 运行。

```sh
export PATH="$HOME/.bun/bin:/usr/local/go/bin:$PATH"
run=/tmp/lares-e2e-9ebbca7.j2xvl5
cd "$run/repo/apps/web"
bun run build -- --outDir "$run/web-dist"
# 在另一终端的同一 apps/web 目录启动预览并等待 HTTP 200
bunx vite preview --host 127.0.0.1 --port 9975 --strictPort --outDir "$run/web-dist"
# 在测试终端执行
PA_E2E_PORT=9975 PA_E2E_OUT_DIR="$run/web-dist" PA_E2E_ARTIFACTS_DIR="$run/screenshots" \
  PLAYWRIGHT_JSON_OUTPUT_FILE="$run/report.json" \
  bunx playwright test --workers=1 --reporter=line,json --output="$run/artifacts" > "$run/full.log" 2>&1
```

共 **624 条**，退出码 `1`。Playwright 汇总原文如下。

```text
  47 failed
  13 skipped
  564 passed (31.2m)
```

证据位于同一目录的 `full.log`、`report.json` 和 `artifacts/`。表内行号指向 `full.log`。失败数包含三条依赖旧兄弟仓库的启动失败，具体见 #22、#30、#47。运行中负载曾超过 40，超时条目保留观察结果，根因仍需独立排查。

### 47 条失败

| # | spec / 用例 | 分组 | 首个错误或表现 | 日志行 |
| ---: | --- | --- | --- | ---: |
| 1 | `agents-board.spec.ts:24` A2. 队列接口没开放：推导泳道可看，调并发/暂停/排序禁用且写明原因，不请求 /v1/queue/lanes | Agent 泳道 · 已修 | 只读推导视图找不到 agents-role-collapsed-unassigned，尚未确认 fixture 与折叠条件。 | 31 |
| 2 | `agents-board.spec.ts:118` D4. axe light @1440：Run 详情抽屉三个页签 | 对比度 · Agent · 已修 | 1440 浅色 steps 页的 slot-action-run_q_3 触发 axe color-contrast。 | 70 |
| 3 | `agents-board.spec.ts:118` D4. axe light @390：Run 详情抽屉三个页签 | 布局 · Run 抽屉 · 已修 | 390 浅色 Run 抽屉右缘为 420px，超过 390px。 | 101 |
| 4 | `agents-board.spec.ts:118` D4. axe dark @1440：Run 详情抽屉三个页签 | 对比度 · Agent · 已修 | 1440 深色 steps 页的 slot-action-run_q_3 触发 axe color-contrast。 | 125 |
| 5 | `agents-board.spec.ts:118` D4. axe dark @390：Run 详情抽屉三个页签 | 布局 · Run 抽屉 · 已修 | 390 深色 Run 抽屉右缘为 420px，超过 390px。 | 156 |
| 6 | `audit-usage.spec.ts:75` U5. 路由：启用开关写审计、编辑保存、排序 | 旧 Hermes 路由测试 · 已清 | 已渲染备用运行时下拉框，selectOption('hermes') 找不到选项，30 秒超时。 | 209 |
| 7 | `audit-usage.spec.ts:115` U7. 试算：命中第一条启用规则；没有命中时走 Bot 自己的运行时 | 旧 Hermes 路由测试 · 已清 | 全量首次失败是 route-probe-select 等待超时。独立改前复跑进入断言，收到「默认走原生内核」，用例仍期待 Hermes。 | 251 |
| 8 | `bots-redesign.spec.ts:27` Agent 调度：并行步进器可调整上限 | Agent 泳道 · 已修 | 把「4/4 在跑」整体转成 Number，得到 NaN，步进器合同还需用稳定读数验证。 | 311 |
| 9 | `cockpit.spec.ts:109` C10. 访客只读：隐藏推杆、静音、审批、接管与回滚；无严重可访问性问题 | 驾驶舱访客态 | cockpit-mute 在访客视图仍有 1 个，预期 0。 | 393 |
| 10 | `conversation-control.spec.ts:92` C6. 群聊编排、提问、目标都摊开时，对话区仍留得出空间 | 布局 · 会话 · 已修 | 会话 transcript 高 187.84375px，要求大于 200px。 | 478 |
| 11 | `fleet.spec.ts:89` F5. 终端：显示一帧，能输入并收到回显，按键按钮可用 | 终端 · 已修 | terminal-screen 已显示且连接已建立，旧 terminal-input 等待到超时。 | 532 |
| 12 | `lares-chat-redesign.spec.ts:93` R4. axe light @1440：Agent 页 + 对话页 | 对比度 · Agent · 已修 | 1440 浅色 Agent 页的 slot-action-run_q_3 触发 axe color-contrast。 | 580 |
| 13 | `lares-chat-redesign.spec.ts:93` R4. axe dark @1440：Agent 页 + 对话页 | 对比度 · Agent · 已修 | 1440 深色 Agent 页的 slot-action-run_q_3 触发 axe color-contrast。 | 612 |
| 14 | `motion.spec.ts:55` V1. 助手球 ↔ 输入条走 View Transition 形变；减少动效时直接切换 | 助手球动效 | Esc 收起后 View Transition 累计为 1，旧用例期望 2。历史记录指向进场动效合同调整。 | 690 |
| 15 | `office-workbench.spec.ts:53` O1. Prompt App Hub：四视口布局、表单自动生成、运行进历史、导入校验 | 对比度 · Office · 已修 | Prompt App 选中行两个中性 Badge 触发 axe color-contrast。 | 719 |
| 16 | `office-workbench.spec.ts:187` O3. 记忆库：列表、搜索、遗忘；锁屏下正文遮蔽 | 对比度 · Office · 已修 | 记忆库已挂载，选中行两个中性 Badge 触发 axe color-contrast。 | 751 |
| 17 | `polish-v10.spec.ts:135` V7. 390 宽：第一条会话在 300px 内，筛选一行不换行，底部导航有当前标识，搜索下拉才出现 | 布局 · 会话 · 已修 | 390 宽下第一条会话 y=307px，要求小于 300px。 | 803 |
| 18 | `polish-v12-b.spec.ts:44` B3. axe 严重/致命为零且无横向溢出：dark 1440 | 对比度 · 群聊 · 已修 | 深色 1440 辩论断路器出现后，.border-info/25 元素触发 axe color-contrast。 | 869 |
| 19 | `polish-v12-b.spec.ts:44` B3. axe 严重/致命为零且无横向溢出：dark 390 | 对比度 · 群聊 · 已修 | 深色 390 辩论断路器出现后，.border-info/25 元素触发 axe color-contrast。 | 900 |
| 20 | `redesign-shots.spec.ts:51` 截图 dark 1440 | 对比度 · Agent · 已修 | 深色 1440 截图巡检在 /agents 的 slot-action-run_q_3 报 color-contrast。 | 954 |
| 21 | `redesign-shots.spec.ts:51` 截图 light 1440 | 对比度 · Agent · 已修 | 浅色 1440 截图巡检在 /agents 的 slot-action-run_q_3 报 color-contrast。 | 984 |
| 22 | `session-auth-live.spec.ts:55` bootstrap, pair a phone, realtime stage refresh, revoke | 跨仓 live 启动 | spawn bun ENOENT。用例启动 cwd 指向隔离目录外不存在的 /tmp/agent/personal-assistant。 | 1036 |
| 23 | `shell-hud.spec.ts:179` S13. 1440 / 1100 / 1024：顶栏一行不溢出；窄于 1280 快捷栏收成按钮，Alt+数字照常 | 布局 · 顶栏 · 已修 | 1440px 顶栏子节点 scrollWidth 大于 clientWidth + 1，报 clipped pill at 1440。 | 1074 |
| 24 | `stats-speed.spec.ts:61` S2. 速度分解：维度切换写进地址、排序未知垫底、健康形状、右键菜单、点行去用量 | 统计展示合同 · 已修 | 排序按钮父元素已是「排序方式」控件组，旧位置没有 aria-sort，期望 descending。 | 1147 |
| 25 | `stats-speed.spec.ts:100` S4. 功能统计：工具调用 / 等你批准 KPI、最常用工具、Skills 与 MCP 小表 | 统计展示合同 · 已修 | Gitea/list_issues 的未知读数显示「未上报」，旧断言期待「—」。 | 1181 |
| 26 | `stats-tools.spec.ts:20` V1. 统计概览：现在 + 历史 KPI、日柱、热力、分解；周期与维度写进地址；行右键菜单 | 统计展示合同 · 已修 | 排序按钮父元素已是「排序字段」控件组，旧位置没有 aria-sort，期望 descending。 | 1218 |
| 27 | `teams-composer.spec.ts:8` 1440：输入区只有麦克风紧挨发送，没有整行语音条与仪式 chip | 布局 · 会话 · 已修 | 1440 宽下麦克风和发送按钮计算圆角不同，分别为 3.35544e+07px、6px。 | 1301 |
| 28 | `teams-composer.spec.ts:8` 390：输入区只有麦克风紧挨发送，没有整行语音条与仪式 chip | 布局 · 会话 · 已修 | 390 宽下麦克风和发送按钮计算圆角不同，分别为 3.35544e+07px、6px。 | 1325 |
| 29 | `terminal-perf.spec.ts:8` 10k-line terminal at 30 FPS keeps long tasks and input echo within budget | 终端 · 已修 | terminal-screen 的直接 div 仅 1 个，旧压测期待 10000 行 DOM，尚未测到帧率或输入预算。 | 1350 |
| 30 | `web-push-live.spec.ts:45` enable notifications shows a clear push status and the public key route works | 跨仓 live 启动 | spawn bun ENOENT，和 session-auth-live 共用旧兄弟仓库的 cwd 依赖。 | 1406 |
| 31 | `workbench-fold.spec.ts:25` 空闲 >3 路时舞台与左栏队列都折成「N 路空闲」一行 | Workbench 旧泳道 · 已修 | 找不到舞台的 idle-fold，未进入左队列断言。 | 1420 |
| 32 | `workbench-fold.spec.ts:34` 工作中、受阻、近 5 分钟有活动、当前选中的不折 | Workbench 旧泳道 · 已修 | stage-lane 为 0，旧用例期待 3 条。 | 1451 |
| 33 | `workbench-fold.spec.ts:50` 点开恢复全部，且同一会话再进保持上次选择 | Workbench 旧泳道 · 已修 | 点击舞台 idle-fold 超时，未进入展开和持久化断言。 | 1484 |
| 34 | `workbench-fold.spec.ts:66` 折叠行键盘可达：Tab 聚焦，Enter 开合 | Workbench 旧泳道 · 已修 | 左队列已通过 Enter 展开检查，后续聚焦旧舞台 idle-fold 超时。 | 1510 |
| 35 | `workbench-perf.spec.ts:14` 8 路 × 2000 事件下舞台 p95 帧时 < 20ms（≥50fps） | Workbench 旧泳道 · 已修 | stage-lane 为 0，旧压测期待 8 条，帧时尚未采样。 | 1541 |
| 36 | `workbench-shell.spec.ts:168` S6. 深色主题：工坊是 v4 蓝图暗底，文字照样可读 | Workbench 深色 | 背景为 rgb(20, 21, 23)，预期 rgb(10, 12, 15)，后续对比度断言未执行。 | 1579 |
| 37 | `workbench-telemetry.spec.ts:16` hover 零件 120ms 后出来源卡，写「共 N 条事件构成此值」 | Workbench 溯源 · 已修 | 悬停后来源卡用例 30 秒超时，日志未给出精确失败步骤。 | 1603 |
| 38 | `workbench-telemetry.spec.ts:25` 事件流里有同版本事件时 event_id 可见且可复制 | Workbench 溯源 · 已修 | 等待卡片出现 evt_mock_tick_ 前缀事件 ID 的轮询在 15 秒超时。 | 1615 |
| 39 | `workbench-telemetry.spec.ts:39` 空集写「尚无事件」，不写 0 条 | Workbench 溯源 · 已修 | 空事件卡用例 30 秒超时，日志未给出精确失败步骤。 | 1636 |
| 40 | `workbench-telemetry.spec.ts:46` 拿不到事件 id / 类型时写「未知」 | Workbench 溯源 · 已修 | 未知事件字段用例 30 秒超时，日志未给出精确失败步骤。 | 1648 |
| 41 | `workbench-telemetry.spec.ts:53` hover 纸带事件反向高亮受影响的零件 | Workbench 溯源 · 已修 | 纸带反向高亮用例 30 秒超时，日志未给出精确失败步骤。 | 1660 |
| 42 | `workbench-telemetry.spec.ts:65` 键盘：Tab 聚焦零件，Enter 开卡，Esc 关卡回到零件 | Workbench 溯源 · 已修 | trace-hotspot-calls-per-minute 已匹配，调用 focus 后仍未聚焦，开关卡流程未验到。 | 1672 |
| 43 | `workbench-telemetry.spec.ts:81` 事件已不在缓冲也没有 Run 时，详情写「该事件已不存在 · 无法溯源」 | Workbench 溯源 · 已修 | 无缓冲且无 Run 的详情用例 30 秒超时，日志未给出精确失败步骤。 | 1705 |
| 44 | `workbench-telemetry.spec.ts:88` 有 Run 的事件打开详情进既有 Run 回放页 | Workbench 溯源 · 已修 | 有 Run 的回放跳转用例 30 秒超时，日志未给出精确失败步骤。 | 1717 |
| 45 | `workbench-telemetry.spec.ts:98` 事件卡六字段：拿不到写「未知」不写 0 | Workbench 溯源 · 已修 | 六字段未知值用例 30 秒超时，日志未给出精确失败步骤。 | 1729 |
| 46 | `workbench-telemetry.spec.ts:108` 事件卡六字段：有同版本事件时 kind / t / agent_ref 来自真实事件与投影 | Workbench 溯源 · 已修 | 15 秒内未观察到 herdr.state_changed 的溯源记录，事件时间与 agent_ref 断言未执行。 | 1741 |
| 47 | `workbench.spec.ts:135` 4. Live same-origin BFF integration against agent/personal-assistant server | 跨仓 live 启动 | spawn bun ENOENT，启动 cwd 指向隔离目录外不存在的旧兄弟仓库。 | 1770 |

### 13 条跳过

| spec / 用例 | Playwright 跳过原因 |
| --- | --- |
| `live-intranet-smoke.spec.ts:91` auth claim, tasks v2, stats/routes, tooling persistence, fleet, restart survival & axe | real intranet backend required (PA_LIVE_INTRANET=1) |
| `polish-v12-a.spec.ts:108` 键盘分配菜单用统一下拉框，Esc 关闭并回到按钮 | mock 没有可分配事项 |
| `social-workos-live.spec.ts:41` first run, org pack, standup, 4-turn cap ruling, canvas, malicious import | live control plane required (PA_LIVE=1) |
| `social-workos-live.spec.ts:70` group /standup, 4-turn cap ruling card, canvas A/X | live control plane required (PA_LIVE=1) |
| `social-workos-live.spec.ts:96` canvas propose then accept (A) and reject (X) hunks over the real transport | live control plane required (PA_LIVE=1) |
| `social-workos-live.spec.ts:113` axe + no horizontal overflow @1440 light | live control plane required (PA_LIVE=1) |
| `social-workos-live.spec.ts:113` axe + no horizontal overflow @1440 dark | live control plane required (PA_LIVE=1) |
| `social-workos-live.spec.ts:113` axe + no horizontal overflow @1280 light | live control plane required (PA_LIVE=1) |
| `social-workos-live.spec.ts:113` axe + no horizontal overflow @1280 dark | live control plane required (PA_LIVE=1) |
| `social-workos-live.spec.ts:113` axe + no horizontal overflow @1024 light | live control plane required (PA_LIVE=1) |
| `social-workos-live.spec.ts:113` axe + no horizontal overflow @1024 dark | live control plane required (PA_LIVE=1) |
| `social-workos-live.spec.ts:113` axe + no horizontal overflow @390 light | live control plane required (PA_LIVE=1) |
| `social-workos-live.spec.ts:113` axe + no horizontal overflow @390 dark | live control plane required (PA_LIVE=1) |

### 本批已清 · 统计路由仍使用退役 Hermes（#6、#7）

`6961503`、`1aca968` 退役 Hermes 集成和客户端选择。`packages/contracts/src/runtime-todo.ts` 的 `RUNTIME_KINDS` 已无 Hermes，`packages/api-mocks/src/usage-mock.ts` 中研究规则原备用运行时为 Codex，默认规则为 `route_default → pa_native`。`ddd3d39` 将 U5 改为把备用运行时从 Codex 改为原生 Pi，继续检查保存、排序与审计。U7 同时校验默认规则 ID、实际运行时与模型，暂停规则后继续校验无命中回退。

使用同一个 9975 预览和同一份构建，分别从原始副本和修复工作区的 `apps/web` 执行。改前 U5 选项不存在，U7 在定向复跑时到达旧的 Hermes 文案断言。

```sh
PA_E2E_PORT=9975 bunx playwright test tests/e2e/audit-usage.spec.ts --grep 'U[57]\.' --workers=1 --reporter=line --output=/tmp/lares-e2e-9ebbca7.j2xvl5/route-after
```

- 改前日志 `route-before.log` 的汇总为 `2 failed`。改前命令的输出目录为 `route-before`。
- 改后日志 `route-after.log` 的汇总为 `2 passed (3.1s)`。
- 同端口移去 `--grep` 复跑整份 spec，`route-spec-after.log` 的汇总为 `10 passed (18.9s)`。

### 本批已修 · Agent 缺失数据文案对比度（#2、#4、#12、#13、#20、#21）

在 `0ab6f19` 基线上独立复现。Agent 泳道「当前动作未知」和 Team 看板的依赖、交接说明共用 `text-muted-foreground/75`。Axe 实测 11px 文案的浅色对比度为 3.57:1，深色为 4.38:1，均低于 4.5:1。`LaneCard.tsx` 和 `TeamBoard.tsx` 恢复使用现有的 `text-muted-foreground`，保留缺失状态文案及原有断言。

从隔离副本的 `apps/web` 运行以下命令。修前使用端口 9976、`before-dist` 和 `before.json`。修后使用端口 9977、`verified-dist` 和 `verified.json`。

```sh
run=/tmp/lares-e2e-fix.jHZDsP
PA_E2E_PORT=9977 PA_E2E_OUT_DIR="$run/verified-dist" \
  PLAYWRIGHT_JSON_OUTPUT_FILE="$run/verified.json" \
  bunx playwright test tests/e2e/agents-board.spec.ts tests/e2e/lares-chat-redesign.spec.ts tests/e2e/redesign-shots.spec.ts \
  --workers=1 --reporter=line,json --output="$run/verified"
```

- 修前 27 条，汇总为 `9 failed`、`18 passed (2.0m)`。
- 修后 27 条，汇总为 `3 failed`、`24 passed (2.0m)`。六条对比度用例均通过。Agent A2 的只读泳道折叠入口和 Run 抽屉 390px 深浅两条仍失败，对应 #1、#3、#5。
- 逐条状态见 `before.json` 和 `verified.json`。对比度实测见 `contrast.log` 与 `all-contrast.log`。
- 用同样的三份 spec 加 `--grep '(D4|R4)\. axe (dark|light) @1440|截图 (dark|light) 1440'` 复跑六条，`targeted.log` 的汇总为 `6 passed (1.1m)`。

### 本批已修 · Workbench 旧泳道用例（#31–#35）

在 `1b365fb` 上复现。`b85ecb0` 退役 `distill` 泳道后，五条用例仍在找旧舞台的 `idle-fold`、`stage-lane` 或 `stage-lane-body`。

- `workbench-fold.spec.ts` 将阈值、活跃项保留、刷新记忆和 Tab / Enter 开合迁到现行 Bot 队列，另验证队列折叠时园区站点总数不变。泳道钉住交互随镜头退役，选中项保留的模型规则仍由 `workbench-fold-tree.test.ts` 覆盖。
- `workbench-perf.spec.ts` 在现行「节拍」上逐路扫鼠标。保留 8 路 × 2,000 条历史记录、4ms 推送间隔、240 帧和 `p95 < 20ms`，并确认页面实际消费推送，第一路从工作中变为受阻。

```sh
cd apps/web
run=/tmp/lares-e2e-fix2.1GoEpz
PA_E2E_PORT=9982 PA_E2E_OUT_DIR="$run/dist" PLAYWRIGHT_JSON_OUTPUT_FILE="$run/final.json" \
  bunx playwright test tests/e2e/workbench-fold.spec.ts tests/e2e/workbench-perf.spec.ts \
  --workers=1 --reporter=line,json --output="$run/final"
```

两轮共用同一份生产构建。修前日志 `before.log` 为 `5 failed`、`1 passed (1.4m)`，退出码 1。修后日志 `final.log` 为 `6 passed (15.8s)`，退出码 0，采样时收到 502 条推送，p95 为 16.8ms。

迁移时也试跑了园区 WebGL 路径，`village.log` 的 p95 为 33.4ms，超过 20ms。#35 的已修证据覆盖现行逐路舞台「节拍」，园区 WebGL 性能仍待单独排查。

### 本批已修 · 纯布局 7 条（#3、#5、#10、#17、#23、#27、#28）

在 `1b365fb` 上复现。7 条全部是样式修复，没有改任何 E2E 断言：每条断言描述的都是现行设计仍要守的约束，失败来自后来的改动把布局挤坏了。

- **#3、#5 Run 抽屉 390 溢出**：修样式。`RunDrawer.tsx` 窄屏类写的是 `max-sm:inset-x-2 max-sm:right-auto max-sm:w-auto`，`right-auto` 在层叠里排在 `inset-x` 之后，把右边距冲掉，抽屉退回按内容撑宽（成果卡片带把它撑到 420–706px）。去掉 `max-sm:right-auto`，左右各贴 8px；抽屉再加 `overflow-x-hidden`，横向宽内容只在成果卡片带自己的行里滚。`tests/unit/mobile-390-audit.test.tsx` 补断言：不得再出现 `max-sm:right-auto`，必须有 `overflow-x-hidden`。
- **#10 C6 会话区高度**：修样式。群聊编排、提问、目标都摊开时，`chat-composer-stack` 封顶 `min(20vh,180px)` 被提问列表撑满，transcript 只剩 188px。编排卡里「悄悄话栏」独占一行带分隔线（37px），还被封顶裁掉。改 `group/GroupChatExtras.tsx`：今日额度与悄悄话栏并成一行，编排卡 171 → 130px；`BotChat.tsx` 封顶降到 `min(18vh,160px)`（叠层本来就自己滚动，编排卡在 160px 内完整可见）。1440 下 transcript 为 208px。
- **#17 V7 390 首条会话**：修样式。390 下外壳 `main` 已留 8px 边，`BotsPage.tsx` 的 `bots-page` 再包一圈 `p-3`，列表缩进两层，第一条会话落在 y=307。窄于 `sm` 去掉这层内边距（`p-0 sm:p-3`），第一条会话回到首屏 300px 内，列表也宽出 24px。
- **#23 S13 顶栏裁切**：修样式。1440 起快捷栏整排展开、1280 起「待你处理」出字，加上状态灯的「运行时」「连接器」两段字，中段胶囊在 1440 需 475px、只有 439px，1280 需 353px、只有 279px。改 `app-shell/TopBarExtras.tsx`：状态灯文字到 1536 才出，窄于它只留图标与计数（文字仍作读屏文本，可访问名不变）。1024–1920 七档宽度中段均无裁切。
- **#27、#28 麦克风圆角**：修样式。`T-lares-ui-unify-a` 把输入区控件（发送、中断、工具按钮）统一为 `rounded-md`，`office/RealtimeVoiceBar.tsx` 的麦克风漏改，仍是 `rounded-full`（计算值 3.35544e+07px）。麦克风改为 `rounded-md`，与发送键同形。

```sh
cd apps/web
bun run build -- --outDir /tmp/e2el-dist --emptyOutDir
PA_E2E_PORT=4661 PA_E2E_OUT_DIR=/tmp/e2el-dist bunx playwright test \
  tests/e2e/polish-v10.spec.ts:135 tests/e2e/teams-composer.spec.ts:8 tests/e2e/agents-board.spec.ts:118 \
  tests/e2e/conversation-control.spec.ts:92 tests/e2e/shell-hud.spec.ts:179 --workers=1 --reporter=line
```

- 修前 9 条（D4 四档、C6、V7、S13、输入区两档），`7 failed`、`2 passed`。
- 修后同 9 条 `9 passed`。
- 另跑碰到这些组件的 15 个 spec 文件（`agents-board`、`composer`、`composer-changes`、`conversation-control`、`lares-daily-v4`、`lares-ia`、`office-workbench`、`polish-v10`、`replay`、`session-keyboard-p2`、`shell-hud`、`social-workos-chat-canvas-quests`、`social-workos-live`、`team-pane`、`teams-composer`）：同一命令分别指向改前、改后构建，改前 `10 failed`、`11 skipped`、`99 passed (5.2m)`，改后 `3 failed`、`11 skipped`、`106 passed (5.1m)`。剩下 3 条是基线已知的 #1、#15、#16，没有新增失败。
- 改前改后截图在 `herdr-survey/lares-design/e2e-layout/`（`before-*` / `after-*`：bots-390、run-drawer-390、team-chat-1440、team-composer-390/1440、topbar-dispatch-1440）。

### 本批已修 · 统计展示合同（#24–#26）

在 `a2bd23d` 独立复现。`6b1c188` 将排序移到表上方的「排序方式」「排序字段」控件组，合并了原来分开的指标列，并让扩展工具缺失的失败次数明确显示「未上报」。旧用例仍在控件父节点读取表头的 `aria-sort`，并匹配旧占位符、旧列名。

- S2 用三条账本记录覆盖首字 800ms、250ms 和未测速，点击「首字 p50」验证实际降序、升序及两次未知垫底。仍检查维度写入 URL、健康标记形状、右键菜单和点行去指定 Bot 的用量。
- V1 点击「失败」，逐行核对失败数 `2, 2, 1, 1, 0, 0` 和反向 `0, 0, 1, 1, 2, 2`。
- S4 校验具体工具行的 `71/未上报` 与 `12/0`，并在「待办与工具」列验证真实工具调用数。

```sh
cd apps/web
run=/tmp/lares-e2e-fix3.pQVV7G
PA_E2E_PORT=9983 PA_E2E_OUT_DIR="$run/dist" PLAYWRIGHT_JSON_OUTPUT_FILE="$run/after.json" \
  bunx playwright test tests/e2e/stats-speed.spec.ts tests/e2e/stats-tools.spec.ts \
  --workers=1 --reporter=line,json --output="$run/after"
```

两轮从隔离副本使用同一份 `a2bd23d` 构建。修前 `before.log` 为 `3 failed`、`16 passed (1.2m)`，退出码 1。修后 `after.log` 为 `19 passed (57.7s)`，退出码 0。

### 本批已修 · 终端渲染器切换后的旧测试入口（#11、#29）

`6b29282` 将 Fleet 默认终端切到 xterm，保留栅格视图作为逃生口。`c8c5caf` 上原样复跑时，F5 在 xterm 已连接后等待栅格输入框，10k 行压测把 xterm 外层容器当成整帧栅格的逐行 DOM。

- `fleet.spec.ts` 的 F5 检查默认 xterm 已接入 raw 模式和初始 PTY 输出，用键盘键入 `echo hello` 再按 Enter，核对回显，然后打开快捷键条点击 Ctrl-C 并核对中断回显。
- `terminal-perf.spec.ts` 经界面切到栅格视图，继续用原整帧协议模拟 10,000 行、30 FPS，保留 120 帧、长任务占比 ≤ 5%、输入回显 p95 ≤ 100ms 的断言。性能数据来自栅格模拟负载，F5 的 raw 路径使用 mock transport。

```sh
cd apps/web
run=/tmp/lares-e2e-fix4.KFxWT1
PA_E2E_PORT=9984 PA_E2E_OUT_DIR="$run/dist" PLAYWRIGHT_JSON_OUTPUT_FILE="$run/after.json" \
  bunx playwright test tests/e2e/fleet.spec.ts tests/e2e/terminal-perf.spec.ts \
  --workers=1 --reporter=line,json --output="$run/after"
```

两轮使用 `c8c5caf` 的同一份构建。`before.log` 为 `2 failed`、`14 passed (1.3m)`，退出码 1。`after.log` 为 `16 passed (54.5s)`，退出码 0。压测发送 126 帧，长任务占比约 0.69%，回显 p95 约 75.6ms。

### 13 条 skipped 逐项归因

逐条比对全量基线 JSON 与 `c8c5caf` 的跳过条件。关闭两个 live 开关复跑同样 13 条，`skipped-retry.log` 输出 `13 skipped`，退出码 0。本次归因识别 12 条环境门禁、1 条测试就绪竞态。就绪竞态已由后续定向复跑核销。真实后端分支本批未启用。

```sh
cd apps/web
run=/tmp/lares-e2e-fix4.KFxWT1
PA_LIVE=0 PA_LIVE_INTRANET=0 PA_E2E_PORT=9984 PA_E2E_OUT_DIR="$run/dist" \
  PLAYWRIGHT_JSON_OUTPUT_FILE="$run/skipped.json" \
  bunx playwright test tests/e2e/live-intranet-smoke.spec.ts tests/e2e/polish-v12-a.spec.ts:108 \
  tests/e2e/social-workos-live.spec.ts --workers=1 --reporter=line,json --output="$run/skipped"
```

| spec:行号 | 用例 | 实际 skip 原因 | 建议 |
| --- | --- | --- | --- |
| `live-intranet-smoke.spec.ts:91` | auth claim, tasks v2, stats/routes, tooling persistence, fleet, restart survival & axe | 环境门禁。第 9 行要求 `PA_LIVE_INTRANET=1`。用例自行启动本地真实 Bun 控制面，使用临时 PGlite、session 和 Web 构建。 | 保留。独立运行真实后端与重启持久化验收。 |
| `polish-v12-a.spec.ts:108` | 键盘分配菜单用统一下拉框，Esc 关闭并回到按钮 | 就绪竞态。第 111 行在 `goto` 后立即数按钮，0 就以「mock 没有可分配事项」跳过。同场景探针实测 `immediate button count 0`、`ready button count 1`。 | 已修。使用现有可分配待办，等待舞台与按钮就绪并验证 Esc 关闭和焦点返回。复跑为 `1 passed (2.0s)`。 |
| `social-workos-live.spec.ts:41` | first run, org pack, standup, 4-turn cap ruling, canvas, malicious import | 环境门禁。第 9 行要求 `PA_LIVE=1`，需能引导空间、试用人才、发放 Offer 和验证导入拒绝的真实控制面。 | 保留。用隔离的可写测试后端复跑。 |
| `social-workos-live.spec.ts:70` | group /standup, 4-turn cap ruling card, canvas A/X | 环境门禁。`PA_LIVE=1`，需可创建空间、支持 `ping_pong` 测试 responder 和裁决 API 的真实控制面。 | 保留。用隔离的可写测试后端复跑。 |
| `social-workos-live.spec.ts:96` | canvas propose then accept (A) and reject (X) hunks over the real transport | 环境门禁。`PA_LIVE=1`，需支持真实 Canvas proposal、ETag 与 decision 写入的控制面。 | 保留。用隔离的可写测试后端复跑。 |
| `social-workos-live.spec.ts:113` | axe + no horizontal overflow @1440 light | 环境门禁。`PA_LIVE=1`，需真实控制面支撑五处页面挂载。 | 保留。复跑 1440 light 的 Axe 与溢出检查。 |
| `social-workos-live.spec.ts:113` | axe + no horizontal overflow @1440 dark | 环境门禁。`PA_LIVE=1`，需真实控制面支撑五处页面挂载。 | 保留。复跑 1440 dark 的 Axe 与溢出检查。 |
| `social-workos-live.spec.ts:113` | axe + no horizontal overflow @1280 light | 环境门禁。`PA_LIVE=1`，需真实控制面支撑五处页面挂载。 | 保留。复跑 1280 light 的 Axe 与溢出检查。 |
| `social-workos-live.spec.ts:113` | axe + no horizontal overflow @1280 dark | 环境门禁。`PA_LIVE=1`，需真实控制面支撑五处页面挂载。 | 保留。复跑 1280 dark 的 Axe 与溢出检查。 |
| `social-workos-live.spec.ts:113` | axe + no horizontal overflow @1024 light | 环境门禁。`PA_LIVE=1`，需真实控制面支撑五处页面挂载。 | 保留。复跑 1024 light 的 Axe 与溢出检查。 |
| `social-workos-live.spec.ts:113` | axe + no horizontal overflow @1024 dark | 环境门禁。`PA_LIVE=1`，需真实控制面支撑五处页面挂载。 | 保留。复跑 1024 dark 的 Axe 与溢出检查。 |
| `social-workos-live.spec.ts:113` | axe + no horizontal overflow @390 light | 环境门禁。`PA_LIVE=1`，需真实控制面支撑五处页面挂载。 | 保留。复跑 390 light 的 Axe 与溢出检查。 |
| `social-workos-live.spec.ts:113` | axe + no horizontal overflow @390 dark | 环境门禁。`PA_LIVE=1`，需真实控制面支撑五处页面挂载。 | 保留。复跑 390 dark 的 Axe 与溢出检查。 |

Social WorkOS 用例通过 `X-User-Ref: dev_owner` 访问测试控制面。跑 live 时需让测试端口代理到允许该测试身份的隔离控制面。

### 本批已修 · 舞台分配菜单就绪竞态与 Agent 泳道（#1、#8）

在 `52cafce` 的隔离副本复现并复跑，测试前后使用同一份构建。

- `polish-v12-a.spec.ts:108` 等待舞台和启用的分配按钮，再用 Enter 打开菜单。共享 mock 已有可分配待办「核对架构评审纪要的来源」，测试直接核对该选项、下拉框初始焦点、Esc 后关闭和按钮焦点返回。修前 `1 skipped`，修后 `1 passed (2.0s)`，两轮退出码均为 0。
- #1 原用例仍查找按角色折叠的旧入口。`394304b` 合并空泳道后，测试从 `agents-empty-lanes` 展开，继续验证只读提示、禁用原因、全局及逐路并行控件、暂停按钮和无 `/v1/queue/lanes` 请求。
- #8 原用例把容量整串交给 `Number`，收到 `4/4 在跑` 时期待值已成 `NaN`。现直接核对剧本助手的容量从 `3/3 在跑` 变为 `4/4 在跑`，并核对队首 `run_q_4` 从排队移到运行位。

```sh
cd apps/web
run=/tmp/lares-e2e-fix5.9FYJXi
PA_E2E_PORT=9985 PA_E2E_OUT_DIR="$run/dist" PLAYWRIGHT_JSON_OUTPUT_FILE="$run/readiness-after.json" \
  bunx playwright test tests/e2e/polish-v12-a.spec.ts:108 --workers=1 --reporter=line,json --output="$run/readiness-after"
PA_E2E_PORT=9985 PA_E2E_OUT_DIR="$run/dist" PLAYWRIGHT_JSON_OUTPUT_FILE="$run/agents-after.json" \
  bunx playwright test tests/e2e/agents-board.spec.ts tests/e2e/bots-redesign.spec.ts \
  --workers=1 --reporter=line,json --output="$run/agents-after"
```

Agent 两份 spec 修前的 `agents-before.log` 为 `2 failed`、`17 passed (39.8s)`，退出码 1。修后 `agents-after.log` 为 `19 passed (28.9s)`，退出码 0。就绪用例日志为 `readiness-before.log` 和 `readiness-after.log`。

### 本批已修 · Workbench 遥测溯源（#37–#46）

在 `86764f8` 独立复现。`b85ecb0` 退役泳道后，`Stage.tsx` 把 `TraceLayer` 留在默认园区的隐藏 SVG 里，节拍分支没有挂载溯源界面。旧用例进默认园区，能找到隐藏节点，却无法悬停或聚焦。仅切到 `lens=rhythm` 仍是 `10 failed`，因为 DOM 里没有 `trace-layer`。

在节拍中恢复可见的遥测入口和最近来源记录，沿用 `traceQuantities` 的同版本匹配、来源卡和详情解析。用原生按钮承接悬停、Tab、Enter 和触屏点击，保留 120ms 悬停延迟、事件反向高亮和 Esc 焦点返回。旧装置的专属读数留在原投影模型，页面呈现现行遥测读数。10 条用例改从节拍进入，保留字段、空集、未知值、过期记录和回放断言，并实际点击复制和回读剪贴板。

```sh
cd apps/web
run=/tmp/lares-e2e-telemetry
PA_E2E_PORT=9986 PA_E2E_OUT_DIR="$run/verified-dist" \
  PLAYWRIGHT_JSON_OUTPUT_FILE="$run/final-telemetry.json" \
  bunx playwright test tests/e2e/workbench-telemetry.spec.ts --workers=1 --reporter=line,json --output="$run/final-telemetry"
```

- 修前原 spec 和 `86764f8` 构建的 `before.log` 为 `10 failed`，Playwright 退出码 1。修后 `final-telemetry.log` 为 `10 passed (15.4s)`，退出码 0。
- 同端口、同修后构建单跑 `tests/e2e/workbench-perf.spec.ts`，得 `1 passed (7.8s)`。240 帧中收到 506 条推送，p95 为 16.7ms。
- 390×844 Chromium 触屏探针经「节拍」标签开卡，卡片位于视口内，关闭后焦点返回按钮。原始输出在 `mobile.log`。

### 未清簇

- Workbench 1 条。深色表面 #36。
- 功能与测试契约 2 条。驾驶舱访客态 1 条、助手球动效 1 条。
- 跨仓 live 启动 3 条。三个用例仍用旧的 `agent/personal-assistant` 工作目录。隔离运行缺少这个依赖，三条未进入业务断言。

基线 47 条失败中，统计路由 2 条、Agent 对比度 6 条、Workbench 旧泳道 5 条、纯布局 7 条、统计展示 3 条、终端入口 2 条、Agent 泳道 2 条、选中行徽章对比度 4 条、Workbench 溯源 10 条已有修复后复跑证据。原始失败表剩余 6 条，其中跨仓启动 3 条在 52cafce 全量复测中通过。全量真实数字见文首「7ade3b2 全量复测（实际跑在 52cafce 上）」。本批没有重跑全量。

52cafce 全量复测的 20 条失败中，本批核销溯源 10 条。其余 10 条中，Agent 泳道 2 条和选中行徽章 4 条已有其他批次的定向复跑证据。仍需调查驾驶舱访客权限、助手球收起动效、Workbench 深色表面和仅在全量失败的 Steward 各 1 条。下一批优先独立复现驾驶舱 `cockpit.spec.ts:109` 的访客静音按钮，核对真实只读权限。

## 历史记录

全量命令：`cd apps/web && export PATH="$HOME/.bun/bin:$PATH" && bunx playwright test --reporter=line`。本次运行启动 552 个用例，在 436/552 处被运行器终止并记录 12 个失败。另将同一批次的历史失败候选补入分诊，避免遗漏长期未纳入 verify 的用例。日志记录到 `/tmp/lares-full-e2e.log`。以下条目保留原始失败用例、分诊结论和可直接复跑的命令。

| 用例 | 结论 | 原因与阻塞项 | 复跑命令 |
| --- | --- | --- | --- |
| `audit-usage.spec.ts:U5 路由：启用开关写审计、编辑保存、排序` | 环境依赖 | mock 路由表的 `route-form-fb-rt` 未在 30 秒内完成渲染，属于测试启动/页面加载超时，未改断言。 | `cd apps/web && bunx playwright test tests/e2e/audit-usage.spec.ts:75 --reporter=line` |
| `audit-usage.spec.ts:U7 试算` | 测试过期 | mock 数据已将默认规则从 Hermes 改为 Lares 原生内核，源码 `packages/api-mocks/src/usage-mock.ts` 的 route_default 明确为 `pa_native`。测试仍断言旧文案，需按产品新规则更新。 | `cd apps/web && bunx playwright test tests/e2e/audit-usage.spec.ts:115 --reporter=line` |
| `bots-routing.spec.ts:B1 点调度台审批的标题落到所属会话` | 测试过期 | 编队子运行现在提供“看回放”入口，完整回放页再进入会话。测试仍要求旧的“去会话”标题。 | `cd apps/web && bunx playwright test tests/e2e/bots-routing.spec.ts:20 --reporter=line` |
| `cockpit.spec.ts:C12 控制面不可达 fail-closed` | 环境依赖 | 无 mock 的 cockpit 路由由当前 shell 的统一阻断页承载，独立 `region[aria-label=控制面未连接]` 已不存在。需产品确认新的阻断承载后再改断言。 | `cd apps/web && bunx playwright test tests/e2e/cockpit.spec.ts:128 --reporter=line` |
| `composer-commands.spec.ts:A11y @390 light` | 环境依赖 | 390px 冷启动时 composer 尚未挂载，测试在 `toBeEnabled` 前超时，其他视口同组通过。 | `cd apps/web && bunx playwright test tests/e2e/composer-commands.spec.ts:142 --reporter=line` |
| `conversation-control.spec.ts:C6 群聊编排后对话区留空间` | 真回归 · 已修 `40baa58` | 原因：0963e49 起 Herdr 原生会话在窄列（右栏展开，会话列仅 554px）叠在对话上方多占 41px，编排/提问/语音叠层仍封顶 240px，transcript 只剩 163px。改 `apps/web/src/pages/bots/BotChat.tsx`：`chat-composer-stack` 封顶从 `min(26vh,240px)` 降到 `min(20vh,180px)`（叠层本来就自己滚动，内容不丢），transcript 回到 >200px。 | `cd apps/web && bunx playwright test tests/e2e/conversation-control.spec.ts:92 --reporter=line` |
| `dispatch.spec.ts:D10 键盘分拣` | 真回归 · 已修 `58d3efb` | 原因：7b6215e 把分拣键位收进 `useTriageList` 后，J/K 只移动焦点不更新页面光标；A/R/O 去子元素找 `[data-triage-approve]`，而按钮只带 `data-triage-action`；审阅/去决定/对账/确认完成按钮没有 `data-triage-action`，Enter 落空。改 `apps/web/src/pages/dispatch/DispatchPage.tsx`（传 `onMove` 把光标落到行的 `data-triage-key`）、`apps/web/src/pages/dispatch/InboxRow.tsx`（行加 `data-triage-key`，四个按钮补 `data-triage-action`）、`apps/web/src/lib/use-triage-list.ts`（A/R/O 读行上声明的动作名再找按钮）。 | `cd apps/web && bunx playwright test tests/e2e/dispatch.spec.ts:128 --reporter=line` |
| `dispatch.spec.ts:D7 模拟 events_lost 恢复横幅` | 真回归 · 已修 `1839c40` | 原因：events_lost 会先设恢复横幅，随后的自动整体重同步走 `applyCapabilitiesAndSnapshot`，它把 `recoveryBanner` 置空，横幅在同一拍被清掉。改 `apps/web/src/context/WorkbenchContext.tsx`：新增 `applyRecoveredSnapshot`，恢复触发的自动重同步（实时 SSE 与模拟事件两条路径）保留横幅并改成「已自动整体重拉快照」，用户点「重同步」走普通快照后横幅消失；改 `apps/web/src/app-shell/AppShell.tsx`：「收起」按 `occurredAt` 记，只收起这一次恢复。单测 `apps/web/tests/unit/recovery-banner.test.ts`。 | `cd apps/web && bunx playwright test tests/e2e/dispatch.spec.ts:149 --reporter=line` |
| `dock-drag.spec.ts:D8 恢复提示是一条细条` | 真回归 · 已修 `1839c40` | 与 D7 同一根因、同一改动（`WorkbenchContext.tsx` 保留恢复横幅、`AppShell.tsx` 按次收起）。 | `cd apps/web && bunx playwright test tests/e2e/dock-drag.spec.ts:177 --reporter=line` |
| `lares-ia.spec.ts:I5 dark 390` | 环境依赖 | 390px 深色循环导航时统计页在冷启动窗口内未挂载，其他视口/主题通过，需增加启动就绪信号或稳定性修复。 | `cd apps/web && bunx playwright test tests/e2e/lares-ia.spec.ts:82 --reporter=line` |
| `polish-v10.spec.ts:V2 管理类页面标题对齐` | 真回归 · 已修 `40baa58` | 原因：dee4433 把调度台/统计/系统的页头合同（`*-bar` / `*-bar-head` / `*-bar-title`）从列表栏页头挪到中栏 PageBar；中栏标题的 x 随列表宽度变（调度台列表 460px、其余 248px），调度台中栏还会折行，于是 `{756,76,71}` 与任务板 `{316,82,44}` 对不齐。页名（`nav.*`）本来就在列表栏页头、各页同一位置。改 `apps/web/src/pages/dispatch/DispatchPage.tsx`、`apps/web/src/pages/audit/AuditPage.tsx`、`apps/web/src/pages/system/SystemPage.tsx`：页头合同回到列表栏页头（与任务板一致），中栏 PageBar 用默认 testId。 | `cd apps/web && bunx playwright test tests/e2e/polish-v10.spec.ts:49 --reporter=line` |
| `shell-hud.spec.ts:S13 顶栏不溢出` | 真回归 · 已修 `40baa58` | 原因：24c258f 给顶栏中段加了分组胶囊（底色 + 内边距），1366 时快捷栏仍按 ≥1360 整排展开，中段内容 379px 塞进 355px；1280/1100 收成按钮后也各超 28/44px。改 `apps/web/src/app-shell/Hotbar.tsx`：快捷栏整排展开断点 1360 → 1440，收起按钮只留图标（`aria-label`/`title` 仍是「快捷栏」），待办计数的「今日」窄于 1280 转读屏文本；`apps/web/src/app-shell/HudStatusBar.tsx` 注释同步断点。1024–1920 各宽度中段均无裁切。 | `cd apps/web && bunx playwright test tests/e2e/shell-hud.spec.ts:179 --reporter=line` |
| `tasks-agent.spec.ts:A1 reload 后保留 Hermes 页签` | 测试过期 | Agent Team 工作区已改为按 role 分组，旧 Hermes 页签不再是稳定入口，需要按当前 team/role 路由重写测试。 | `cd apps/web && bunx playwright test tests/e2e/tasks-agent.spec.ts --reporter=line` |
| `workbench.spec.ts:1 live entry fail-closed` | 测试过期 | Workbench 已由统一 shell 阻断页承载，旧的 `control-plane-unavailable` 元素不再存在，不能用旧 test id 断言。 | `cd apps/web && bunx playwright test tests/e2e/workbench.spec.ts:25 --reporter=line` |
| `workbench.spec.ts:3 simulated events_lost recovery banner` | 真回归 · 已修 `1839c40` | 与 D7 同一根因、同一改动（`WorkbenchContext.tsx`、`AppShell.tsx`）。原复跑命令写的是 `:98`，那一行不是用例起始行、过滤不到用例，已改成用例起始行 `:77`。 | `cd apps/web && bunx playwright test tests/e2e/workbench.spec.ts:77 --reporter=line` |
| `agents-board.spec.ts:D4 axe light @1440` | 真回归 · 复跑已通过（未改代码） | 本轮修复前基线复跑即 4 个组合全部通过（axe 无 `color-contrast`），修复后再复跑仍通过；没有改令牌、颜色或 axe 阈值。若再出现，按 Waiting Approval 徽章的令牌组合排查。 | `cd apps/web && bunx playwright test tests/e2e/agents-board.spec.ts:118 --reporter=line` |

本轮不把“改断言使其变绿”视为修复。真回归项均改实现修复（未改任何断言或 axe 阈值），保留在表中并标注修复提交；测试过期 / 环境依赖项本轮未动。

## 2026-11-20 修复后全量复跑

命令同上（`PA_E2E_PORT=4661`），在 `40baa58` 之上跑完全部用例：**550 passed、7 failed、13 skipped**（33.6 分钟）。上表 8 条真回归全部通过；剩余 7 条失败中 U5、U7、B1 已在上表（环境依赖 / 测试过期，本轮未动），另 4 条为本轮新出现在全量里的条目，仅分诊、未改：

| 用例 | 结论 | 原因与阻塞项 | 复跑命令 |
| --- | --- | --- | --- |
| `fleet.spec.ts:F10 快满的配额进「需要你」` | 环境依赖 | 全量负载下失败，单独复跑通过。 | `cd apps/web && bunx playwright test tests/e2e/fleet.spec.ts:202 --reporter=line` |
| `polish-v12-b.spec.ts:B3 axe light 1440` | 环境依赖 | 全量负载下失败，单独复跑 4 个组合全部通过。 | `cd apps/web && bunx playwright test tests/e2e/polish-v12-b.spec.ts:46 --reporter=line` |
| `motion.spec.ts:V1 助手球 ↔ 输入条 View Transition` | 测试过期 | 断言收起时也走 View Transition（`vt` 1→2）；助手球改版（bee2f7c）明确要求「只有进场动效、收起不走 view transition」，并由 `agent-bubble-drag.spec.ts` 覆盖。需按新规则改这条断言，本轮不动。 | `cd apps/web && bunx playwright test tests/e2e/motion.spec.ts:55 --reporter=line` |
| `session-keyboard-p2.spec.ts:J/K switches sessions` | 测试过期（待确认） | 稳定失败：mock 里第一个 Bot 下挂着子 Agent 行（`session-agent:run_sub_research_05`，同样带 `data-triage-row`），J 落到这一行而不是第二个 Bot 行；Enter 聚焦输入框本身正常。J/K 逻辑本轮未改。需确认子 Agent 行是否应参与 J/K 后再改测试或实现。 | `cd apps/web && bunx playwright test tests/e2e/session-keyboard-p2.spec.ts:6 --reporter=line` |

## 2026-11-23 A3 分诊：s101 `/tmp/full-e2e.log`

本节只依据 s101 的 `/tmp/full-e2e.log`。日志最终汇总为 **616 条、571 pass、32 fail、13 skip**（日志第 1446–1447 行）。本轮没有运行单条复现命令，因此下表没有“已复现”项；“仅全量出现”表示该失败只在这次全量日志中出现，“未判因”表示日志首个错误不足以区分产品回归、测试过期或全量资源争用。单独跑通不能反证全量污染，也不能证明全量失败是稳定缺陷。

### 32 条失败逐条记录

| # | spec / 用例 | 日志证据 | 首因分诊 | 状态 | 独立验收命令 |
|---:|---|---|---|---|---|
| 1 | `agents-board.spec.ts:118` D4 axe dark @390：Run 详情抽屉三个页签 | `/tmp/full-e2e.log:39-61`：`run-drawer` 5s 内不可见 | 运行页未挂载或深链数据未就绪，axe 未执行 | 仅全量出现·未判因 | `cd apps/web && bunx playwright test tests/e2e/agents-board.spec.ts:118 --reporter=line` |
| 2 | `audit-usage.spec.ts:75` U5 路由：启用开关写审计、编辑保存、排序 | `/tmp/full-e2e.log:95-102`：30s test timeout，无更早断言错误 | 路由表表单/写入流程超时，缺少网络或页面快照证据 | 仅全量出现·未判因 | `cd apps/web && bunx playwright test tests/e2e/audit-usage.spec.ts:75 --reporter=line` |
| 3 | `audit-usage.spec.ts:115` U7 试算 | `/tmp/full-e2e.log:104-128`：期望“默认走 Hermes”，实际“默认走原生内核” | 测试期望仍是旧运行时文案，当前 mock 已返回 `pa_native` | 仅全量出现·首因明确，未单跑复核 | `cd apps/web && bunx playwright test tests/e2e/audit-usage.spec.ts:115 --reporter=line` |
| 4 | `bots-persona-market.spec.ts:154` A11y @1024 dark | `/tmp/full-e2e.log:162-188`：`market-talents` 不可见 | 人才页签内容未挂载或切页签未完成 | 仅全量出现·未判因 | `cd apps/web && bunx playwright test tests/e2e/bots-persona-market.spec.ts:154 --reporter=line` |
| 5 | `bots-persona-market.spec.ts:154` A11y @390 light | `/tmp/full-e2e.log:189-214`：axe 报 `document-title`、`html-has-lang` | 页面基础文档语义缺失，需确认是否为测试 server HTML 或应用壳回归 | 仅全量出现·首因明确，未单跑复核 | `cd apps/web && bunx playwright test tests/e2e/bots-persona-market.spec.ts:154 --reporter=line` |
| 6 | `bots-persona-market.spec.ts:154` A11y @390 dark | `/tmp/full-e2e.log:215-240`：同上，`document-title`、`html-has-lang` | 与 #5 同一 axe 首因，尚未证明跨主题稳定 | 仅全量出现·首因明确，未单跑复核 | `cd apps/web && bunx playwright test tests/e2e/bots-persona-market.spec.ts:154 --reporter=line` |
| 7 | `bots-redesign.spec.ts:10` 任务页拖 Bot 提示只出现一次 | `/tmp/full-e2e.log:241-267`：`tasks-tag-filter` 不可见 | 任务页未在 5s 内挂载，后续提示断言未执行 | 仅全量出现·未判因 · 已清（见下方复核） | `cd apps/web && bunx playwright test tests/e2e/bots-redesign.spec.ts:10 --reporter=line` |
| 8 | `bots-redesign.spec.ts:16` 标签预设 chip | `/tmp/full-e2e.log:268-294`：`tasks-tag-filter` 不可见 | 与 #7 相同的任务页就绪问题 | 仅全量出现·未判因 · 已清（见下方复核） | `cd apps/web && bunx playwright test tests/e2e/bots-redesign.spec.ts:16 --reporter=line` |
| 9 | `bots-redesign.spec.ts:27` Agent 调度并行步进器 | `/tmp/full-e2e.log:295-321`：`agents-lanes` 不可见 | Agent 调度页未挂载或 mock 数据未到达 | 仅全量出现·未判因 · 已清（见下方复核） | `cd apps/web && bunx playwright test tests/e2e/bots-redesign.spec.ts:27 --reporter=line` |
| 10 | `bots-redesign.spec.ts:38` Team 标题与团队管理抽屉 | `/tmp/full-e2e.log:322-348`：`hud-shell` 不可见 | shell 未完成启动，不能判断 Team 抽屉产品逻辑 | 仅全量出现·未判因 · 已清（见下方复核） | `cd apps/web && bunx playwright test tests/e2e/bots-redesign.spec.ts:38 --reporter=line` |
| 11 | `bots-redesign.spec.ts:45` 收件箱未读与运行结果筛选 | `/tmp/full-e2e.log:349-375`：`inbox-list` 不可见 | 收件箱页面未挂载，不能归因筛选逻辑 | 仅全量出现·未判因 · 已清（见下方复核） | `cd apps/web && bunx playwright test tests/e2e/bots-redesign.spec.ts:45 --reporter=line` |
| 12 | `bots-routing.spec.ts:20` B1 调度台审批落所属会话 | `/tmp/full-e2e.log:376-402`：审批行的 `inbox-open` 不存在，旧断言期望 `title=去会话` | 路由入口/审批行未就绪，且日志没有证明是旧标题变更还是行缺失 | 仅全量出现·未判因 · 已修（0ae727b） | `cd apps/web && bunx playwright test tests/e2e/bots-routing.spec.ts:20 --reporter=line` |
| 13 | `bots-routing.spec.ts:42` B2 旧 `?c=bot:x` 地址迁移 | `/tmp/full-e2e.log:403-429`：URL 仍为 `#/bots?c=bot:bot_research_lead&pane=info` | 兼容路由没有完成 canonical 重写，或页面初始化中断 | 仅全量出现·首因明确，未单跑复核 · 已修（0ae727b） | `cd apps/web && bunx playwright test tests/e2e/bots-routing.spec.ts:42 --reporter=line` |
| 14 | `bots-routing.spec.ts:51` B3 pane 切换与后退 | `/tmp/full-e2e.log:430-459`：`bots-tabs` 不可见 | Bot 会话页未挂载，无法判断 pane 历史逻辑 | 仅全量出现·未判因 · 已修（0ae727b） | `cd apps/web && bunx playwright test tests/e2e/bots-routing.spec.ts:51 --reporter=line` |
| 15 | `bots-routing.spec.ts:61` B4 复制会话链接 | `/tmp/full-e2e.log:460-481`：点击 `thread-more` 30s 超时 | 会话工具菜单未挂载，剪贴板断言未执行 | 仅全量出现·未判因 · 已修（0ae727b） | `cd apps/web && bunx playwright test tests/e2e/bots-routing.spec.ts:61 --reporter=line` |
| 16 | `bots-routing.spec.ts:74` B5 回放页返回 | `/tmp/full-e2e.log:482-508`：`run-replay-page` 不可见 | 回放深链未挂载，不能判断返回策略 | 仅全量出现·未判因 · 已修（0ae727b） | `cd apps/web && bunx playwright test tests/e2e/bots-routing.spec.ts:74 --reporter=line` |
| 17 | `bots-routing.spec.ts:93` B6 axe light | `/tmp/full-e2e.log:509-535`：`bots-tab-action` 不存在 | 会话 action pane 未挂载，axe 没有运行在目标页面 | 仅全量出现·未判因 · 已修（0ae727b） | `cd apps/web && bunx playwright test tests/e2e/bots-routing.spec.ts:93 --reporter=line` |
| 18 | `bots-routing.spec.ts:93` B6 axe dark | `/tmp/full-e2e.log:536-562`：`bots-tab-action` 不存在 | 与 #17 相同，不能从日志推断 dark 专属问题 | 仅全量出现·未判因 · 已修（0ae727b） | `cd apps/web && bunx playwright test tests/e2e/bots-routing.spec.ts:93 --reporter=line` |
| 19 | `bots-v4-contract.spec.ts:67` media job SSE refresh | `/tmp/full-e2e.log:563-584`：等待 `/v1/ui/events` 30s 超时 | live SSE 没有建立，不能判断媒体 job 局部刷新实现 | 仅全量出现·未判因 | `cd apps/web && bunx playwright test tests/e2e/bots-v4-contract.spec.ts:67 --reporter=line` |
| 20 | `bots-v4-contract.spec.ts:83` pane SSE refresh / sandbox | `/tmp/full-e2e.log:585-606`：等待 `/v1/ui/events` 30s 超时 | 与 #19 相同，live 连接未建立 | 仅全量出现·未判因 | `cd apps/web && bunx playwright test tests/e2e/bots-v4-contract.spec.ts:83 --reporter=line` |
| 21 | `motion.spec.ts:55` V1 助手球与输入条 View Transition | `/tmp/full-e2e.log:795-821`：期望 `vt=2`，实际 `vt=1` | 当前产品行为可能只保留进场 transition，日志不能单独证明断言过期或实现回归 | 仅全量出现·首因明确，未单跑复核 | `cd apps/web && bunx playwright test tests/e2e/motion.spec.ts:55 --reporter=line` |
| 22 | `office-workbench.spec.ts:187` O3 记忆库锁屏 axe | `/tmp/full-e2e.log:822-857`：`color-contrast`，`button[aria-current="true"]` 内 `.bg-info/15.text-info.border-info/25` | 锁屏记忆页语义色对比度不足 | 仅全量出现·首因明确，未单跑复核 | `cd apps/web && bunx playwright test tests/e2e/office-workbench.spec.ts:187 --reporter=line` |
| 23 | `page-plugin-management.spec.ts:55` 卸载成功后 DELETE 且行消失 | `/tmp/full-e2e.log:858-879`：点击 `page-plugin-uninstall-lares-example-apparatus-lab-lab` 30s 超时 | 卸载确认按钮未出现，无法证明 DELETE 是否发出或列表投影是否更新 | 仅全量出现·未判因 | `cd apps/web && bunx playwright test tests/e2e/page-plugin-management.spec.ts:55 --reporter=line` |
| 24 | `page-plugin-management.spec.ts:79` 卸载失败保留行并显示错误 | `/tmp/full-e2e.log:880-953`：同一卸载按钮 30s 超时 | 与 #23 相同的确认层/按钮未就绪，不能归因后端失败分支 | 仅全量出现·未判因 | `cd apps/web && bunx playwright test tests/e2e/page-plugin-management.spec.ts:79 --reporter=line` |
| 25 | `polish-v12-b.spec.ts:44` B3 axe dark 1440 | `/tmp/full-e2e.log:954-980`：`color-contrast: .border-info/25` | 群聊编排卡片 info 边框令牌对比度不足 | 仅全量出现·首因明确，未单跑复核 | `cd apps/web && bunx playwright test tests/e2e/polish-v12-b.spec.ts:44 --reporter=line` |
| 26 | `polish-v12-b.spec.ts:44` B3 axe dark 390 | `/tmp/full-e2e.log:981-1068`：同为 `color-contrast: .border-info/25` | 与 #25 同一令牌问题，但尚未证明响应式布局下同样稳定 | 仅全量出现·首因明确，未单跑复核 | `cd apps/web && bunx playwright test tests/e2e/polish-v12-b.spec.ts:44 --reporter=line` |
| 27 | `sessions.spec.ts:221` S6 dark 主题 axe | `/tmp/full-e2e.log:1069-1233`：`color-contrast`，`dark thread` | 深色会话线程页存在对比度不足，具体节点未在摘要中展开 | 仅全量出现·首因明确，未单跑复核 | `cd apps/web && bunx playwright test tests/e2e/sessions.spec.ts:221 --reporter=line` |
| 28 | `todos.spec.ts:39` 批量开工逐项报告 | `/tmp/full-e2e.log:1234-1260`：`tasks-page` 不可见 | 任务页未挂载，不能判断批量开工结果逻辑 | 仅全量出现·未判因 · 已清（见下方复核） | `cd apps/web && bunx playwright test tests/e2e/todos.spec.ts:39 --reporter=line` |
| 29 | `todos.spec.ts:51` 筛选与看板视图 | `/tmp/full-e2e.log:1261-1287`：`tasks-page` 不可见 | 与 #28 相同的页面就绪问题 | 仅全量出现·未判因 · 已清（见下方复核） | `cd apps/web && bunx playwright test tests/e2e/todos.spec.ts:51 --reporter=line` |
| 30 | `todos.spec.ts:64` 待办分组与折叠 | `/tmp/full-e2e.log:1288-1314`：`tasks-page` 不可见 | 与 #28 相同，分组逻辑没有执行证据 | 仅全量出现·未判因 · 已清（见下方复核） | `cd apps/web && bunx playwright test tests/e2e/todos.spec.ts:64 --reporter=line` |
| 31 | `todos.spec.ts:79` 快速添加解析 | `/tmp/full-e2e.log:1315-1341`：`tasks-page` 不可见 | 与 #28 相同，快速添加表单没有执行证据 | 仅全量出现·未判因 · 已清（见下方复核） | `cd apps/web && bunx playwright test tests/e2e/todos.spec.ts:79 --reporter=line` |
| 32 | `todos.spec.ts:96` 标签 URL 与改名同步 | `/tmp/full-e2e.log:1342-1412`：`tasks-page` 不可见 | 与 #28 相同，标签路由和改名逻辑没有执行证据 | 仅全量出现·未判因 · 已清（见下方复核） | `cd apps/web && bunx playwright test tests/e2e/todos.spec.ts:96 --reporter=line` |

**2026-11-25 复核 · bots-routing #12–#18 已修。** 7 条已由 `0ae727b fix(T-lares-fix-bots-routing-resume): route team approvals and clear axe contrast`（2026-11-23 18:22，晚于本次分诊）修复。根因：团队审批没有路由到所属会话（`lib/bots-route.ts`、`dispatch/InboxRow.tsx`），会话侧栏有 axe 对比度问题（`SessionSidebar.tsx`）；B1 断言随入口改为现行标题（`bots-routing.spec.ts` 改了 1 行）。B2–B6 在本次全量里只是没挂载，属于同一轮失败的连带，后来没有再复现。9ebbca7 基线（47 条）和 52cafce 全量（20 条）都不含 bots-routing；52cafce 全量里 7 条全部 `expected`。2026-11-25 在 86764f8 构建上单跑：

```sh
cd apps/web
bun run build -- --outDir /tmp/e2ebr-build --emptyOutDir
PA_E2E_PORT=4675 PA_E2E_OUT_DIR=/tmp/e2ebr-build bunx playwright test tests/e2e/bots-routing.spec.ts --workers=1 --reporter=line
```

结果 `7 passed (18.7s)`。本批没有改代码和测试。

**2026-11-25 复核 · bots-redesign #7–#11 已清。** 这个 spec 只有 5 条用例（`:10`、`:16`、`:27`、`:38`、`:45`）。11-23 分诊里的 5 条都是「页面没挂载」（`tasks-tag-filter`、`agents-lanes`、`hud-shell`、`inbox-list` 不可见），属于那次全量启动不稳的连带失败，没有对比度或布局问题。9ebbca7 基线和 52cafce 全量里只剩 `:27` 一条。它的根因是测试过时：断言把容量整串「4/4 在跑」交给 `Number`，期望值成了 `NaN`。`7ade3b2`（T-lares-e2e-fix5）已经改为核对容量从 `3/3 在跑` 变成 `4/4 在跑`，并核对队首从排队移到运行位。本批没有改代码和测试。

```sh
cd apps/web
bun run build -- --outDir /tmp/e2ebd-build --emptyOutDir
# 修前：把 52cafce 版 spec 临时拷成 zz-before-bots-redesign.spec.ts 跑同一构建（跑完删掉）
PA_E2E_PORT=4676 PA_E2E_OUT_DIR=/tmp/e2ebd-build bunx playwright test tests/e2e/bots-redesign.spec.ts --workers=1 --reporter=line
PA_E2E_PORT=4676 PA_E2E_OUT_DIR=/tmp/e2ebd-build bunx playwright test tests/e2e/bots-redesign.spec.ts --repeat-each=3 --workers=1 --reporter=line
```

- 修前（52cafce 版 spec）：`1 failed`、`4 passed (11.7s)`，失败为 `:27`，`Expected: "NaN"`、`Received: "4/4 在跑"`。
- 修后（c8e6ceb 版 spec）：`5 passed (5.7s)`；重复 3 次为 `15 passed (14.7s)`。

**2026-11-25 复核 · todos #28–#32 已清。** `todos.spec.ts` 自 11-17 基线后没有改过，任务页这几轮也没有动到它测的部分。11-23 分诊里的 5 条错误相同，都是 `tasks-page` 不可见：页面根本没挂载，断言一条也没执行到。这是那次全量启动不稳的连带失败，不是功能、选择器或布局回归。9ebbca7 基线和 52cafce 全量都不含 todos，52cafce 全量里 9 条全部 `expected`。本批没有改代码和测试。在 359551d 构建上单跑（当时 1 分钟负载约 58–60）：

```sh
cd apps/web
bun run build -- --outDir /tmp/e2etd-build --emptyOutDir
PA_E2E_PORT=4677 PA_E2E_OUT_DIR=/tmp/e2etd-build bunx playwright test tests/e2e/todos.spec.ts --workers=1 --reporter=line
PA_E2E_PORT=4677 PA_E2E_OUT_DIR=/tmp/e2etd-build bunx playwright test tests/e2e/todos.spec.ts --repeat-each=3 --workers=1 --reporter=line
```

单跑 `9 passed (15.2s)`；重复 3 次 `27 passed (42.1s)`。

### 13 个 skip

日志只给出最终计数 `/tmp/full-e2e.log:1446` 的 `13 skipped`，没有输出每个 skip 的 spec、用例标题、`test.skip` 条件或环境原因。因而本轮对 13 个 skip **不做归因**，标记为“未判因”；不能把它们推定为浏览器能力、环境缺失或产品不支持。下一次全量应保留 Playwright 的 skipped 用例明细，至少记录 spec、标题和 skip reason。

### 三个优先修复簇

1. **插件卸载确认层与真实 DELETE 链路（#23–#24）**。两个卸载用例都在同一个 `page-plugin-uninstall-lares-example-apparatus-lab-lab` 按钮上超时，先确认管理页是否渲染二次确认按钮，再确认成功路径确实发 DELETE 并移除行，失败路径保留行并展示活动运行原因。独立验收：`cd apps/web && bunx playwright test tests/e2e/page-plugin-management.spec.ts:55 tests/e2e/page-plugin-management.spec.ts:79 --reporter=line`。
2. **Bots 路由与 live SSE 入口（#12–#20）**。B1–B6 同时出现入口元素缺失、旧地址未 canonicalize、回放页未挂载，bots-v4 两条还共同卡在 `/v1/ui/events`。先用 B2 验证 `?c=bot:x` 重写，再用 B1/B3/B4/B5 验证路由、pane、剪贴板和回放，最后单跑 bots-v4 验证 live SSE。独立验收：`cd apps/web && bunx playwright test tests/e2e/bots-routing.spec.ts tests/e2e/bots-v4-contract.spec.ts --reporter=line`。
3. **全量下页面就绪与可访问性令牌分簇（#1、#4–#11、#21–#22、#25–#32）**。先把 `run-drawer`、`market-talents`、`tasks-page`、`agents-lanes`、`hud-shell`、`inbox-list` 等页面不可见失败与 axe 对比度失败分开验，避免把资源争用误修成业务变更。独立验收：`cd apps/web && bunx playwright test tests/e2e/agents-board.spec.ts:118 tests/e2e/bots-persona-market.spec.ts:154 tests/e2e/bots-redesign.spec.ts tests/e2e/motion.spec.ts:55 tests/e2e/office-workbench.spec.ts:187 tests/e2e/polish-v12-b.spec.ts:44 tests/e2e/sessions.spec.ts:221 tests/e2e/todos.spec.ts --reporter=line`。

### 证据边界

- 本节的唯一输入是 s101 `/tmp/full-e2e.log`，日志时间和运行环境没有随仓库提交，复核者需保留原文件或重新生成同等日志。
- 本轮没有运行构建、测试、Playwright 或 verify，故没有新增“已复现”证据。
- 32 条失败中，只有日志直接给出期望/实际值或 axe 规则的条目被标为“首因明确”；页面元素缺失、超时和 SSE 等条目仍保留为“未判因”。
