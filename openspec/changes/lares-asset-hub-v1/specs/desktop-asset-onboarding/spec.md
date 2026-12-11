## ADDED Requirements

### Requirement: 桌面端首次启动引导 SHALL 提供三分钟创始团队与资产初始化流

在桌面宿主环境（检测到 `globalThis.mygo`）完成服务器模式选择（本地 PGlite 或远端控制面）并登录后，首次运行向导 SHALL 提供可跳过、可从设置重入的三步引导：
1. 模型与运行时探测（自动探测本机 Ollama 与已配置 API Key / BYOA 运行时）；
2. 授权至少一个本机只读工作目录（经 `desktop/localbridge` 返回 opaque token，不暴露宿主绝对路径）；
3. 一键创建 3 人创始团队（Chief of Staff 总管 + 研究/开发助手 + Steward 资产管家）并立即触发首份只读《本机资产与资源健康简报》。

#### Scenario: 锁屏状态下拒绝本机目录授权与扫描
- **WHEN** 桌面宿主处于锁屏状态且引导流程尝试读取本机目录
- **THEN** 宿主 SHALL 以 HTTP 423 语义 fail-closed 拒绝访问，前端 SHALL 显示明确提示而非静默跳过或伪造空简报

#### Scenario: 纯浏览器访问不渲染桌面专属本地桥步骤
- **WHEN** 用户在非桌面宿主浏览器（无 `globalThis.mygo`）访问首次引导
- **THEN** 前端 SHALL 自动隐藏本机 `localbridge` 目录选择步骤，仅展示模型/节点连接与创始团队初始化
