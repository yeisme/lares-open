# page-bar Specification

## Purpose
Define the behavioral contract and invariants for page bar in Lares, covering 页面顶栏; 窄导航.
## Requirements
### Requirement: 页面顶栏
资产库、调度台与审计 MUST 使用同一个钉在页面顶部的顶栏：左侧标题与分区页签，右侧搜索、筛选与主操作，可选第二行放细筛选；容器变窄时右侧整组 MUST 换到下一行，第二行放不下时 MUST 横向滚动而不撑宽页面。

#### Scenario: 资产库控件上提
- **WHEN** 用户打开资产库
- **THEN** 搜索、Bot、更多筛选、排序、视图切换、目录 / 预览开关与上传都在顶栏，与「资产 / 会话档案」页签同一条；类型与日期芯片在顶栏第二行

### Requirement: 窄导航
左侧导航 MUST 为 56px 宽、只显示图标，名称 MUST 出现在提示与可访问名称里；当前页 MUST 用底色与实心图标表示，MUST NOT 画彩色竖条；有待你处理的事时调度台图标 MUST 带提醒点，可访问名称写明件数。

#### Scenario: 有待你处理
- **WHEN** 收件箱里有 3 件事
- **THEN** 调度台图标带提醒点，可访问名称为「调度台（3 件等你处理）」

