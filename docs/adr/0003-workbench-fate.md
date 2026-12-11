status: frozen
owner: agent/lares
updated: 2026-11-19
openspec: openspec/changes/lares-agent-team-ux-v1

# ADR 0003：Workbench 转正范围

## 决策

Workbench 转为正式产品表面，范围仅限 /workbench。转正包含三栏合屏、L1–L3 映射、三镜头、事件到物理量的遥测展示和 hover 溯源契约。既有 SCENES 目录与场景注册不在本次范围内，不改名、不迁移、不删除。

## 考虑过的方案

- **D3-A：仅 /workbench 转正。** 采用。它给出稳定入口和明确交付边界，同时保留现有场景的独立演进空间。
- **把全部 SCENES 一并转正：** 拒绝。会把尚未完成的场景合同与 workbench 稳定面绑定，扩大回归面并掩盖未接入数据。
- **继续把 Workbench 作为实验入口：** 拒绝。实验状态无法提供稳定 IA、遥测和溯源契约，消费者会继续依赖临时字段。
- **将 /workbench 重定向到某个 SCENE：** 拒绝。重定向会丢失三栏的合屏语义，也会使入口归属随场景实现变化。

## 影响

实现、验收和发布只对 /workbench 计算转正完成度。SCENES 的后续调整必须另立变更，并在独立规格中声明兼容关系。
