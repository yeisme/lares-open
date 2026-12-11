# dispatch-triage Specification

## Purpose
Define the behavioral contract and invariants for dispatch triage in Lares, covering 收件箱键盘分拣; 简报与分段筛选.
## Requirements
### Requirement: 收件箱键盘分拣
焦点不在输入框、且没有对话框时，调度台 MUST 支持以下单键：`J` / `K` 在「等你处理」里移动光标，`Enter` 执行当前行的主按钮，`A` 批准，`R` 打开拒绝理由输入，`O` 打开回放或详情。键盘动作 MUST 与对应按钮调用同一个处理函数，锁屏或处理中时 MUST NOT 执行。拒绝 MUST 仍然要求填写理由。

#### Scenario: 批准后光标前进
- **WHEN** 光标停在一条运行审批上，用户按 `A`
- **THEN** 这条审批离开收件箱，光标落到原位置的下一条

#### Scenario: 状态不明不给重试
- **WHEN** 光标停在状态不明的条目上，用户按 `Enter`
- **THEN** 执行的是「对账」，不是重试

### Requirement: 简报与分段筛选
调度台顶部 MUST 用一句话说明最急的事，并用分段控件提供「等你处理 / 运行中 / 可能卡住 / 空闲可派」四个筛选。每个筛选 MUST 显示计数，再点一次 MUST 还原为全部。简报 MUST NOT 把运行结束说成目标完成。

#### Scenario: 没有待处理
- **WHEN** 收件箱为空且有运行在跑
- **THEN** 简报写明没有等你处理的事，以及在跑的数量

