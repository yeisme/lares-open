# personal-assistant-fleet-surfaces-v1：机群页与 Bots 线程视图

## Why

根 change `lares-fleet-v1`：在 Web 和桌面上提供多机 coding agent 的统一视图与操作，合同 `agent/personal-assistant/docs/fleet/contract.md`。

## What Changes

- `@pa/contracts` 新增 fleet 类型；`bff-client` 新增 `fleet-api`（HTTP + mock）。
- 新场景 `/fleet`「机群」：遥测条、星图、线程列表、机器抽屉、加机器向导、派发对话框、浏览器终端。
- Bots 侧栏新增「线程」分段：Priority 区与按项目分组。

## Non-Goals

不改桌面应用名与数据目录；不做手机端（F5）。
