status: frozen
owner: agent/lares
updated: 2026-11-25
openspec: —

# 真实 Herdr PTY 透传验证

## 环境

- Herdr：`herdr 0.9.5`，private protocol `22`。
- socket：`~/.config/herdr/herdr.sock`。
- lares-node：`0.2.0`，`executor: hybrid`，doctor 报告 Herdr 可用。
- 新建并独占验证的 Herdr workspace：`w1D`。
- 新建 pane：`w1D:p1`，terminal：`term_66112a703709712c`，cwd：`/tmp/lares-herdr-e2e.fNy9R4`。
- 验证结束已关闭 workspace，临时目录已删除。

## 真实命令与输出

```text
$ herdr --version
herdr 0.9.5

$ herdr status server
status: running
version: 0.9.5
endpoint_compatible: yes
private_protocol: 22
private_protocol_compatible: yes
socket: ~/.config/herdr/herdr.sock

$ node/dist/lares-node-linux-amd64 doctor
{..."node_version":"0.2.0","executor":"hybrid","herdr":{"available":true,"version":"0.9.5","protocol":22,"socket":"~/.config/herdr/herdr.sock"}...}

$ terminal.attach(mode=raw, cols=80, rows=24)
{"mode":"raster","resize_supported":false,"stream_id":"st1","history":"...shell snapshot..."}

$ terminal.input_raw(data_b64=base64("printf HERDR_RAW_E2E\n"))
{"result":{}}

$ agents.read(source=recent, format=ansi)
...printf HERDR_RAW_E2E...
HERDR_RAW_E2E...

$ terminal.resize(cols=100, rows=30)
{"error":{"code":"unsupported","message":"herdr pane.resize does not accept cols/rows"}}
```

同一次真实 node stdio 连接还收到 `terminal.frame` 事件。`terminal.input_raw` 在 Herdr pane 上被正确降级为 `pane.send_text`，因此可见文本输入成功。

## 三类结论

1. **真实能力支持**：Herdr 0.9.5 protocol 22 支持 pane 快照读取、文本输入、按键输入和事件/快照变化。lares-node 可以通过真实 socket 观测到 pane，并能将 raw 输入内容以文本形式送达。
2. **需要改 Herdr 协议或换执行器**：Herdr executor 不提供 `executor.RawStreamer` 所需的原始 PTY 字节订阅或原始 stdin 写入，也不接受 `cols/rows` 的 `pane.resize`。因此无法在 Herdr pane 上证明真 raw 字节透传或真实 SIGWINCH。要支持这两项，需要 Herdr 暴露 PTY byte stream、raw input 和尺寸 RPC，或把该线程改由 lares-node Native PTY executor 承载。
3. **当前架构支持**：`Hybrid`/node server 正确识别 Herdr 的 `CodeUnsupported`。`terminal.attach(mode=raw)` 回落为 `mode: raster` 与 `resize_supported:false`，`terminal.input_raw` 回落为文本输入，前端保留栅格逃生口。当前架构没有假装 Herdr raw 能力。

## Hub 观察

本机已有 Hub `28878` 与 `28890`，只读 `GET /v1/fleet` 均显示本机 `mach_local` 已连接、`executor: hybrid`、Herdr `0.9.5`。没有启动或停止现有 Hub，也没有向现有数据创建真实模型线程。直接 node→Herdr socket 的证据覆盖了同一 executor 链路的 raw/resize 能力边界。

## 未验证与风险

- 未对外部真实 Herdr agent CLI 做 raw PTY 验证，因为 Herdr executor 在 pane 层已明确不支持 raw streamer，继续启动模型 agent 不能改变该协议结论。
- Hub 现有端口的 owner/线程数据属于其他运行中的工作区，本轮未修改。
