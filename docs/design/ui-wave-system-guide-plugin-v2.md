status: draft
owner: agent/lares
updated: 2026-11-24
openspec: —
# UI Wave E · System / Guide / Plugin

## 用户路径

Guide 首屏给出第一次进入工作台后的三步操作。用户先处理今天页的审批或对账，再到 System 的页面插件区安装并启用页面插件，最后从工作组侧栏进入页面。指南说明安装中、停用、锁屏和清单不可用时要读外层状态。

System 页面插件面板合并服务端插件清单与 page-slot 清单。槽位存在但清单缺失时保留真实页面标题和插件引用，显示“安装并启用”入口。安装调用 installPlugin，成功后带返回 revision 调用 pluginAction enable。任一步失败都保留页面行并展示原因，不伪造成功。卸载继续使用二次确认和失败保留行。

Plugin 页面宿主区分四种可见状态。加载中使用 Skeleton，已停用显示 attention 状态和启用指引，锁屏保留锁屏文案，缺失或清单降级使用 ErrorState 和返回入口。沙箱仍保持 sandbox="allow-scripts"，数据只按权限注入。

## 证据

- bun run test:unit -- tests/unit/page-plugin-management.test.tsx → 5 passed。
- fresh dist focused E2E 运行 guide.spec.ts、page-plugin-management.spec.ts、page-plugin-sandbox.spec.ts → 11 passed。
- node apps/web/scripts/check-ui-selectors.mjs → UI style & token gate passed。

截图保存在 ~/herdr-survey/lares-design/ui-wave-system-guide-plugin-v2/，覆盖 Guide 浅色 1440、Guide 深色 390、System 插件安装、System 空态/失败、Plugin 沙箱成功和缺失错误。

ui-research-v2/recommendation.md 在当前仓库中不存在，本轮未伪造该来源。
