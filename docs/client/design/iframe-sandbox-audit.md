status: draft
owner: agent/lares
updated: 2026-11-22
openspec: —

# Web 预览 iframe 沙箱审计

| 入口 | 内容来源与证据 | 决定与理由 |
| --- | --- | --- |
| [Fleet 服务预览](../../../apps/web/src/pages/fleet/ServicePreviewPane.tsx#L33) | Hub 签发转发票据，前端优先使用独立预览 Origin，也支持 Hub 的路径代理。两条路径的文档都由用户被转发的服务返回。[票据 URL](../../../server/src/fleet/service.ts#L850) · [上游响应](../../../server/src/fleet/forwards.ts#L296) | 去掉同源。授权访问转发与信任文档是两件事。保留脚本、表单、弹窗和模态框权限。外壳控制路径、刷新和视口大小，子文档无需读取宿主 DOM 或接收注入数据。 |
| [网页快捷展示浮窗](../../../apps/web/src/app-shell/floats/WebFloat.tsx#L17) | 加载用户输入或从最近记录选中的 HTTP(S) 地址，也可能重定向。 | 去掉同源。目标可来自用户或第三方。保留脚本、表单和弹窗权限。浮窗只传入 URL 并观察加载事件。 |

本轮无生产豁免。隔离 Origin、路径代理和网页浮窗均使用各自的预览信任边界。依赖同源存储或同源 API 的任意目标站点可能需要在可信的独立站点打开。浏览器验证覆盖 Fleet 模拟服务渲染和视口切换，以及网页浮窗中脚本执行、不透明 Origin 和表单提交。

## lint 规则

~~~sh
node apps/web/scripts/check-iframe-sandbox.mjs
node apps/web/scripts/check-iframe-sandbox.mjs --self-test
~~~

守卫检查 Web 的 TS／JS、JSX、HTML 和源码中的 HTML 字面量。发现同时声明两个权限时，报告文件和行号并退出 1。无法静态确认的 sandbox 属性值也会报错。

如果审核确认第一方 iframe 必须保留同源，紧邻该 iframe 或在其 JSX sandbox 表达式内添加 `// sandbox-allow-same-origin: <理由>`。HTML 使用包含该注解的独立注释，紧放在 iframe 前。理由写明内容归属、所需的同源操作和单向 postMessage 无法替代的原因。守卫检查理由是否为空，信任判断仍需人工审核。
