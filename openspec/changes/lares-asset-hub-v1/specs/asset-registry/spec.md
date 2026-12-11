## ADDED Requirements

### Requirement: 资产总账 SHALL 统一纳管五大资产域并保持只读采集与跨 owner 隔离

系统 MUST 在 `AssetRegistry` 中以统一 `AssetRecord` 投影纳管 `file_workspace`、`artifact_knowledge`、`compute_node`、`model_quota` 与 `subscription_custom` 五类资产，并通过 `GET /v1/assets/summary` 与 `GET /v1/assets/records` 提供分页与筛选。所有内置 `AssetCollector` MUST 仅以只读方式采集数据，且所有读写路由 MUST 强制 `owner_ref` 隔离。

#### Scenario: 跨 owner 查询资产记录被隔离
- **WHEN** owner B 请求 owner A 的资产记录、订阅条目或巡检简报
- **THEN** 系统 SHALL 返回空列表或 404，SHALL NOT 泄露 owner A 的任何资产元数据

#### Scenario: 幂等增量同步不产生重复资产
- **WHEN** 同一采集器对相同 `(owner_ref, domain, external_key)` 连续同步两次
- **THEN** 系统 SHALL 更新原记录的 `observed_at` 与 `health_state`，SHALL NOT 插入重复行

### Requirement: 敏感路径与凭据资产 SHALL 在节点与本地桥边界硬阻断

工作区与文件采集器 MUST 复用 `lares-node` 与 `desktop/localbridge` 的敏感路径阻断列表（默认阻断 `.ssh/`、`.env*`、`*.pem`、`*.key`、系统钥匙串与凭据目录），SHALL NOT 将敏感文件内容、原始路径或明文密钥写入 `assistant_asset_records` 或投影响应。

#### Scenario: 扫描目录包含 .env 与私钥文件
- **WHEN** 已授权工作区目录内存在 `.env.local` 或 `id_rsa.key`
- **THEN** 采集器 SHALL 跳过该条目并递增 `redacted_skipped_count`，SHALL NOT 索引其内容或文件名凭据片段

### Requirement: 自定义订阅与到期账本 SHALL 支持手工录入与离线导入

系统 MUST 提供 `/v1/assets/subscriptions` 用于维护独立开发者的域名、服务器、SaaS、AI 订阅与 API Key 到期日期、周期费用与提醒提前天数（默认 7 天），所有金额与周期字段 MUST 经 Zod 校验且不支持静默忽略非法货币或负值。

#### Scenario: 录入非法费用或过去到期日校验
- **WHEN** 用户提交负数费用或非法 ISO 日期的订阅条目
- **THEN** 系统 SHALL 返回 400 并指明校验失败字段，SHALL NOT 写入数据库
