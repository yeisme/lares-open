# 设计

时序事实、独立质检和值班事件都在控制面。客户端接线标记 `FRONTEND_HANDOFF_PENDING`。

```mermaid
flowchart LR
  Fact[新事实] --> Graph[同主题替代]
  Draft[交付] --> Review[独立质检]
  Wake[外部事件] --> Guard[幂等与自主权守卫]
```
