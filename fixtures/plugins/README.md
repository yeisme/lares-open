# 页面插件 fixtures

将示例 `page.html` 完整文本放入 manifest 的 `content` 字段，调用既有 `POST /v1/plugins` 安装接口。

```bash
curl -X POST http://127.0.0.1:28878/v1/plugins -H 'content-type: application/json' -H 'X-User-Ref: yeisme' -H 'Idempotency-Key: install-lares-example-apparatus-lab' --data @fixtures/plugins/lares-example-apparatus-lab/manifest.json
```

启用后宿主通过 `postMessage({ channel: 'lares:data-feed', payload })` 单向注入投影数据。
