status: frozen
owner: agent/lares
updated: 2026-12-08
openspec: openspec/changes/lares-web-vnext-beeswarm-v1

# Lares CI/CD、交叉编译与发布运维手册

本手册记录 CI、Nightly 与 Release 的执行范围、交叉编译矩阵、部署和回滚流程。

---

## 1. CI / Nightly / Release 架构与 Job 矩阵

### 1.1 流水线拓扑

```mermaid
flowchart LR
    PR["Push / Pull Request"] --> Fast["ci.yml: fast\n(typecheck / lint / docs / version / notices / web build)"]
    Fast --> TestJS["ci.yml: test-js\n(server + client 单测)"]
    Fast --> TestGo["ci.yml: test-go\n(ubuntu + macos Go vet/test)"]
    Fast --> Cross["ci.yml: cross-build\n(5 平台 node/desktop + Docker buildx)"]
    Fast --> E2ESmoke["ci.yml: e2e-smoke\n(9 条核心 Playwright 用例)"]

    Cron["Cron 0 3 * * * / 手动触发"] --> NightlyPG["nightly.yml: test-postgres\n(postgres:17 服务端全量测试)"]
    Cron --> NightlyE2E["nightly.yml: e2e\n(Playwright 全量规格)"]
    Cron --> Doctor["nightly.yml: worktree-doctor\n(--strict)"]

    Tag["Tag v* / workflow_dispatch"] --> Verify["release.yml: verify\n(全量门禁 + JS/Go 测试)"]
    Verify --> BuildRel["release.yml: build-release\n(Web + 5 平台 Node/Desktop + SHA256 + Homebrew + Attestation)"]
    Verify --> DockerRel["release.yml: docker-release\n(linux/amd64,arm64 推送 GHCR + SBOM)"]
    BuildRel --> Tap["release.yml: homebrew-tap\n(可选推送 Formula/lares.rb)"]
```

### 1.2 Job 矩阵

| Workflow | Job | 触发条件 | Runner / Matrix | 超时 | 核心执行内容与产物 |
| --- | --- | --- | --- | --- | --- |
| `.github/workflows/ci.yml` | `fast` | `push`, `pull_request` | `ubuntu-latest` | 10m | `bun install --frozen-lockfile`、`typecheck`、`lint`、`check-docs.mjs`、`sync-version.mjs --check`、`third-party-notices.mjs --check`、`sh -n install.sh packaging/install-node.sh`、`ruby -c packaging/homebrew/lares.rb`、`build:web`、`check-bundle-budget.mjs`，上传 `web-dist`（保留 1 天） |
| `.github/workflows/ci.yml` | `test-js` | `needs: fast` | `ubuntu-latest` | 20m | `bun run test:server` 与 `bun run test:client`（含 Web/Mobile/dsh-plugin 单测） |
| `.github/workflows/ci.yml` | `test-go` | `needs: fast` | `[ubuntu-latest, macos-latest]` | 15m | `node desktop/build.mjs --prepare`，对 `node/` 与 `desktop/` 执行 `CGO_ENABLED=0 go vet ./... && CGO_ENABLED=0 go test -count=1 ./...` |
| `.github/workflows/ci.yml` | `cross-build` | `needs: fast` | `ubuntu-latest` | 20m | 下载 `web-dist`，执行 `bun run build:node`、5 目标 `desktop/build.mjs --target="$t" --bundle` 与 `docker/build-push-action@v6`（`push: false` + GHA 缓存验证） |
| `.github/workflows/ci.yml` | `e2e-smoke` | `needs: fast` | `ubuntu-latest` | 30m | 下载 `web-dist`，编译宿主机 `lares-node-linux-amd64`，运行 9 个核心 Playwright E2E 规格；失败时上传 `playwright-smoke-artifacts` |
| `.github/workflows/nightly.yml` | `test-postgres` | `0 3 * * *` / `workflow_dispatch` | `ubuntu-latest` + `postgres:17` | 25m | 注入 `PA_TEST_DATABASE_URL`，运行含 Postgres 专属用例的 `bun run test:server` |
| `.github/workflows/nightly.yml` | `e2e` | `0 3 * * *` / `workflow_dispatch` | `ubuntu-latest` | 50m | 构建 Web 与 `lares-node`，运行 Playwright 全量 E2E 套件，失败时上传产物 |
| `.github/workflows/nightly.yml` | `worktree-doctor` | `0 3 * * *` / `workflow_dispatch` | `ubuntu-latest` | 5m | 执行 `bash scripts/worktree-doctor.sh --strict` 检查仓库卫生 |
| `.github/workflows/release.yml` | `verify` | `push.tags: ['v*']` / `workflow_dispatch` | `ubuntu-latest` | 25m | 全量 `typecheck`、`lint`、`check-docs.mjs`、`third-party-notices.mjs --check`、`test:server`、`test:client`、`test:go` |
| `.github/workflows/release.yml` | `build-release` | `needs: verify` | `ubuntu-latest` | 35m | 构建并打包 `lares-web-<tag>.tar.gz`、5 平台 `lares-node`、5 平台 `lares-desktop`、`SHA256SUMS.txt`、渲染校验 `lares.rb`，执行 `actions/attest-build-provenance@v2` 并发布 GitHub Release |
| `.github/workflows/release.yml` | `docker-release` | `needs: verify`（tag 或指定 version） | `ubuntu-latest` | 30m | QEMU + Buildx 构建 `linux/amd64,linux/arm64` 多架构镜像并推送 `ghcr.io/<owner>/lares`（附 SBOM 与 Provenance） |
| `.github/workflows/release.yml` | `homebrew-tap` | `needs: build-release`（tag 触发） | `ubuntu-latest` | 10m | 下载 `lares.rb` 产物；仅当非 prerelease 且配置了 `HOMEBREW_TAP_TOKEN` 时更新 `${GITHUB_REPOSITORY_OWNER}/homebrew-tap` |
| `.github/dependabot.yml` | `dependabot` | 每周 (`weekly`) | GitHub Dependabot | — | 监控 `github-actions` (`/`)、`gomod` (`/node`、`/desktop`)、`docker` (`/`)、`npm` (`/`) |

> **核心安全与质量约束**：全仓（CI、Nightly、Release、`Taskfile.yml` 与本地脚本）**严禁运行 `go test -race`** 或任何等价 race 检测；所有长输出日志在 CI 中均通过 `node scripts/redact-output.mjs` 脱敏后再打印。

---

### 1.3 Web vNext 的 19-spec E2E/Axe 矩阵

仓根 `bun run verify` 在 `e2e-axe-matrix` 步骤显式选择 **19 个规格文件**。PR 流水线的 `e2e-smoke` 选择 9 个，Nightly 运行全套。验收时应查看对应 run 的 `temp/integration-test-runs/<run-id>/summary.json` 和浏览器产物。[验证清单](../../scripts/run-verification.mjs) · [CI 工作流](../../.github/workflows/ci.yml)

| 验证文件 | 回归条件 |
| --- | --- |
| [preview-origin-isolation.spec.ts](../../apps/web/tests/e2e/preview-origin-isolation.spec.ts) | Fleet 预览的 Origin 为 null，沙箱阻止读取 Hub Cookie、存储和父文档；同时覆盖插件与资产预览。 |
| [bot-deck-stress.spec.ts](../../apps/web/tests/e2e/bot-deck-stress.spec.ts) | `base_stress_30` 在 1440、768、390px 宽度呈现至少 30 个 Bot 卡片，零 canvas、无横向溢出。 |
| [contrast-axe.spec.ts](../../apps/web/tests/e2e/contrast-axe.spec.ts) | 显式 mock 下检查能力台、Bot 详情、团队、收件箱、Agents、连接器、资产、统计、Fleet、系统插件 10 条路由 × 浅色/深色。Axe 仅运行 `color-contrast`，排除 canvas 和终端屏幕。 |

其余 16 个规格覆盖导航、日常决策、连接器、Steward、生态作业、Bot 合同与模板、主动治理、接管与 Diff、插件卸载、视口、四态及减少动效。`bun run lint` 包含 UI 债棘轮，可单独运行 `bun run --cwd apps/web check:ui-debt` 定位超标项。构建体积和 UI 债阈值见[部署与性能基线](../DEPLOY_AND_PERF.md)。

## 2. 5 平台交叉编译矩阵 (`CGO_ENABLED=0`)

所有 Go 二进制（`lares-node` 与 `lares-desktop`）均强制使用 `CGO_ENABLED=0` 与 `-trimpath` 静态编译，不依赖宿主 CGO 工具链：

| 组件 | 目标平台 (`GOOS/GOARCH`) | 构建入口 | 发布归档格式 | 版本注入与关键说明 |
| --- | --- | --- | --- | --- |
| `lares-node` | `linux/amd64`、`linux/arm64`、`darwin/arm64`、`darwin/amd64` | `node/build.sh` 或 `release.yml` | `lares-node-<os>-<arch>.tar.gz` | `-ldflags "-s -w -X main.version=<ver>"`，包内可执行文件名为 `lares-node-<os>-<arch>` |
| `lares-node` | `windows/amd64` | `node/build.sh` 或 `release.yml` | `lares-node-windows-amd64.zip` | 包内可执行文件为 `lares-node-windows-amd64.exe`；`selfUpdate` 在 Windows 上若无 symlink 权限会回退为原子复制/重命名 `current.exe` |
| `lares-desktop` | `darwin/arm64`、`darwin/amd64` | `node desktop/build.mjs --target=<os>/<arch> --version=<ver> --bundle` | `lares-desktop-<os>-<arch>.tar.gz` | 输出 `Lares.app/Contents/MacOS/lares-desktop` 与 `Info.plist`（Bundle ID `com.yeisme.personal-assistant`） |
| `lares-desktop` | `linux/amd64`、`linux/arm64` | `node desktop/build.mjs --target=<os>/<arch> --version=<ver> --bundle` | `lares-desktop-<os>-<arch>.tar.gz` | 输出 `lares-desktop` 与 `lares.desktop` 桌面入口文件 |
| `lares-desktop` | `windows/amd64` | `node desktop/build.mjs --target=windows/amd64 --version=<ver> --bundle` | `lares-desktop-windows-amd64.zip` | 输出 `lares-desktop.exe`；编译参数注入 `-X main.appVersion=<ver>` |
| `lares-web` | 平台无关静态资源 | `bun run build:web` | `lares-web-<tag>.tar.gz` | 打包 `apps/web/dist/`，供服务端 `WEB_DIST_DIR` 或自定义反向代理使用 |

本地验证 5 平台桌面打包命令（不污染仓库工作区，验证后可清理 `desktop/dist`）：

```bash
bun run build:web
for t in darwin/arm64 darwin/amd64 linux/amd64 linux/arm64 windows/amd64; do
  node desktop/build.mjs --target="$t" --version=0.1.0 --bundle
done
```

---

## 3. Desktop <-> Server 环境变量与进程兼容契约

MyGo 桌面宿主（`desktop/daemon.go`）与 Bun 控制面服务（`server/src/main.ts`）之间采用双变量兼容与回环隔离契约：

1. **监听地址与端口优先级**：
   - `server/src/main.ts` 按 `PORT ?? PA_PORT ?? 28878` 解析监听端口，按 `HOST ?? PA_BIND ?? '0.0.0.0'` 解析绑定地址。
   - `desktop/daemon.go` 在 `Daemon.Start` 中分配空闲回环端口后，**同时**注入 `PORT`、`PA_PORT`、`HOST=127.0.0.1`、`PA_BIND=127.0.0.1`、`PA_PERSISTENCE=pglite`、`PA_DATA_DIR=<dataDir>`，确保与服务端和容器标准 `PORT`/`HOST` 约定完全一致。
2. **守护进程可执行文件解析顺序**（`resolveDaemonCommand`）：
   1. 显式传入的 `commandAndArgs` 覆盖参数；
   2. 环境变量 `PA_DAEMON_BIN`；
   3. 与当前桌面可执行文件同目录下的 `lares-server` 或 `pa-agent`（Windows 自动追加 `.exe`）；
   4. 系统 `PATH` 中的 `lares-server` 或 `pa-agent`；
   5. 兜底回退 `"pa-agent"`。
3. **跨平台进程优雅退出**：
   - Unix（`desktop/process_unix.go`，`//go:build !windows`）：优先发送 `syscall.SIGTERM`，超时再 `Kill()`。
   - Windows（`desktop/process_windows.go`，`//go:build windows`）：先尝试 `os.Interrupt`，随后执行 `p.Kill()`，避免在 Windows 交叉编译时引用 `syscall.SIGTERM`。
4. **生产安全闸门**：
   - 当 `NODE_ENV=production` 时，`server/src/main.ts` 禁止 `PA_PERSISTENCE=memory`，且强制 `PA_AUTH_MODE` 为 `session` 或 `proxy`（拒绝免密 `dev_owner`）。

---

## 4. 容器化与 systemd 部署

### 4.1 Postgres 模式 vs PGlite 模式

| 维度 | 完整 Postgres 模式 (`docker-compose.yml`) | 轻量单容器 PGlite 模式 (`compose.pglite.yml`) |
| --- | --- | --- |
| 服务拓扑 | `db` (`postgres:17`) + `app`（`oven/bun:1.4.2` 运行时） | 仅 `app` 单容器（默认拉取 `${LARES_IMAGE:-ghcr.io/yeisme/lares:latest}`，支持本地 `build` 回退） |
| 持久化后端 | `PA_PERSISTENCE=postgres` + `DATABASE_URL` | `PA_PERSISTENCE=pglite` + `PA_DATA_DIR=/data/state` |
| 持久化卷 | `pa-db` (`/var/lib/postgresql/data`)、`pa-blobs` (`/data/blobs`)、`pa-state` (`/data/state`) | `pa-state` (`/data/state`)、`pa-blobs` (`/data/blobs`) |
| 适用场景 | 多设备高并发生产部署、独立数据库备份与长期审计 | 个人工作站、边缘主机、快速体验或单机 NAS 部署 |
| 启动命令 | `./install.sh --mode=postgres` 或 `task compose:up` | `./install.sh --mode=pglite` 或 `task compose:pglite` |

### 4.2 多容器引擎兼容 (`docker` / `nerdctl` / `podman`)

`install.sh` 与 `Taskfile.yml` 均按 `docker compose` -> `nerdctl compose` -> `podman compose` 顺序自动探测运行时：

- 首次运行会自动从 `.env.example` 生成 `.env`（`umask 077`），随机生成一次性认领码 `PA_SETUP_CODE` 与数据库密码 `POSTGRES_PASSWORD`；重复执行不会覆盖已有 `.env`。
- 镜像构建（`Dockerfile`）基于 `golang:1.27-bookworm` 编译静态 `lares-node` 到 `/usr/local/bin/lares-node` 与 `/app/node-dist`；若在构建时传入 `--build-arg BUILD_FLEET_DIST=1`，会把 5 平台 `lares-node` 分发包一并打入 `/app/node-dist`。
- 可选运行开关在 `.env.example` 中提供：`LARES_STEWARD_ENABLED`、`LARES_FLEET_ENABLED`、`LARES_TELEGRAM_POLLING`（Compose 默认 `true`）及预览隔离域名 `LARES_PREVIEW_DOMAIN`。
- 更多生产环境变量、设备开通与数据库维护细节见 [Docker Compose 部署 Runbook](../deploy/RUNBOOK.md) 与 [生产鉴权开通](../deploy/AUTH.md)。

### 4.3 Linux 裸机 `systemd` 部署

仓库提供加固版 unit 模板 [packaging/systemd/lares.service](../../packaging/systemd/lares.service)：

- 以专用低权限账号 `User=lares` / `Group=lares` 运行，工作目录 `/opt/lares/server`，启动命令 `/usr/local/bin/bun run src/main.ts`。
- 环境变量通过 `EnvironmentFile=/etc/lares/env`（建议权限 `0600`）注入，确保不在 unit 文件中明文写入密钥或 `PA_SETUP_CODE`。
- 启用系统加固指令：`NoNewPrivileges=true`、`PrivateTmp=true`、`ProtectSystem=strict`、`ProtectHome=true`、`ProtectKernelTunables=true`、`ProtectKernelModules=true`、`ProtectControlGroups=true`、`RestrictSUIDSGID=true`、`LockPersonality=true`，并仅对 `ReadWritePaths=/var/lib/lares` 开放写入。

部署示例：

```bash
sudo useradd --system --home /opt/lares --shell /usr/sbin/nologin lares || true
sudo mkdir -p /etc/lares /var/lib/lares/state /var/lib/lares/blobs
sudo chown -R lares:lares /var/lib/lares
sudo cp packaging/systemd/lares.service /etc/systemd/system/lares.service
sudo systemctl daemon-reload
sudo systemctl enable --now lares
sudo journalctl -u lares -f
```

---

## 5. Homebrew 与一键节点安装 (`lares-node`)

### 5.1 Homebrew Formula 与渲染校验

- 仓库模板位于 [packaging/homebrew/lares.rb](../../packaging/homebrew/lares.rb)（MIT 许可，覆盖 `on_macos` / `on_linux` 的 `on_arm` / `on_intel` 四个 tar.gz 目标）。
- 发版流水线（及本地预演）使用 [scripts/render-homebrew.mjs](../../scripts/render-homebrew.mjs) 从 `SHA256SUMS.txt` 渲染无占位符的正式 Formula：
  - 严格要求 `lares-node-darwin-arm64.tar.gz`、`lares-node-darwin-amd64.tar.gz`、`lares-node-linux-arm64.tar.gz`、`lares-node-linux-amd64.tar.gz` 四个文件均存在合法 64 位十六进制 SHA-256，任一缺失或格式错误即 **fail-closed 非零退出**。
  - 本地自检：`node scripts/render-homebrew.mjs --self-test` 与 `ruby -c packaging/homebrew/lares.rb`。

### 5.2 一键安装脚本（Strict SHA-256 Fail-Closed）

- **macOS / Linux（POSIX `sh`）**：[packaging/install-node.sh](../../packaging/install-node.sh)
  - 自动识别 `uname -s`（`darwin`/`linux`）与 `uname -m`（`arm64`/`amd64`）。
  - 支持 `--version` / `LARES_VERSION`（默认查询 GitHub `releases/latest` 重定向或 API）、`--install-dir` / `LARES_INSTALL_DIR`（默认 `$HOME/.local/bin`）、`--repo` / `LARES_REPO`（默认 `yeisme/lares`）。
  - 下载归档与 `SHA256SUMS.txt` 到 `mktemp -d` 临时目录（`trap` 自动清理），在解压前调用 `sha256sum` 或 `shasum -a 256` 严格比对哈希，校验失败立即非零退出。
  - 原子移动安装至 `${LARES_INSTALL_DIR:-$HOME/.local/bin}/lares-node` 并执行 `lares-node version` 验证。
- **Windows（PowerShell）**：[packaging/install-node.ps1](../../packaging/install-node.ps1)
  - 下载 `lares-node-windows-amd64.zip` 与 `SHA256SUMS.txt`，先用 `Get-FileHash -Algorithm SHA256` 严格校验再 `Expand-Archive`。
  - 安装 `lares-node.exe` 到 `$env:LOCALAPPDATA\Lares\bin`，若不在 `PATH` 中则打印用户环境变量设置提示，并执行 `lares-node.exe version`。

---

## 6. 版本单一真源 (`scripts/sync-version.mjs`)

[scripts/sync-version.mjs](../../scripts/sync-version.mjs) 以根目录 `package.json` 的 `version` 字段作为唯一版本真源，统一追踪以下 8 个文件：

1. `package.json`
2. `server/package.json`
3. `desktop/mygo.config.ts`
4. `desktop/main.go`（`var appVersion`）
5. `node/Makefile`（`VERSION ?=`）
6. `node/build.sh`（`VERSION="${VERSION:-...}"`）
7. `node/cmd/lares-node/main.go`（`var version`）
8. `packaging/homebrew/lares.rb`（`version`）

常用命令：

```bash
# 校验全仓版本号一致性（CI fast 层与 task version:check 自动调用）
node scripts/sync-version.mjs --check

# 发版前统一更新版本号（支持 prerelease，例如 0.2.0-rc.1）
node scripts/sync-version.mjs --set 0.2.0
```

---

## 7. Secrets 与权限边界

| Secret / 凭证 | 作用域与用途 | 最低权限与安全规则 |
| --- | --- | --- |
| `GITHUB_TOKEN` | GitHub Actions 内置令牌：检出代码、`build-release` 上传 Release 与 Attestation、`docker-release` 推送镜像到 `ghcr.io` | 顶层 workflow 默认 `permissions: contents: read`；仅 `build-release` 申请 `contents: write` + `id-token: write` + `attestations: write`，仅 `docker-release` 申请 `packages: write` + `id-token: write` + `attestations: write` |
| `HOMEBREW_TAP_TOKEN` | **可选** PAT / Fine-grained Token：向 `${GITHUB_REPOSITORY_OWNER}/homebrew-tap` 提交 `Formula/lares.rb` | 仅需 `homebrew-tap` 仓库 `contents: write`。**严禁**在 job 级 `if:` 中直接引用 `secrets.*`，必须通过 step `env:` 传入 bash；未配置或为 prerelease 时安全打印提示并跳过（退出码 0） |

---

## 8. 发布与回滚 SOP

### 8.1 正式发布 SOP

1. **版本同步与本地门禁**：
   - 在已合入 `develop`/`main` 的干净工作树中执行 `node scripts/sync-version.mjs --set <X.Y.Z>`（若为预发布可使用 `<X.Y.Z-rc.1>`）。
   - 若运行时依赖有变更，运行 `node scripts/third-party-notices.mjs server/package.json apps/web/package.json apps/mobile/package.json` 更新 `THIRD_PARTY_NOTICES.md`。
   - 执行 `task ci:local`（或等价 `bun run typecheck && bun run lint && bun run test && bun run build`）及 `bun run verify` 留存证据。
2. **推送 Tag 触发发布**：
   ```bash
   git tag -a "vX.Y.Z" -m "Release vX.Y.Z"
   git push origin "vX.Y.Z"
   ```
   也可在 GitHub Actions 页面手动触发 `Lares Release`（`workflow_dispatch`）并传入 `version` 参数先验证构建产物。
3. **发布后核验**：
   - 检查 GitHub Release 页面包含：Web bundle、5 平台 `lares-node`、5 平台 `lares-desktop`、`SHA256SUMS.txt`、`lares.rb`（`grep -c REPLACE_WITH lares.rb` 必须为 0）及 Build Provenance Attestation。
   - 检查 `ghcr.io/<owner>/lares:<X.Y.Z>` 多架构镜像 manifest（`linux/amd64` + `linux/arm64`）与 `latest` 标签（prerelease 不覆盖 `latest` 也不推送 Homebrew Tap）。
   - 在目标主机验证 `sh packaging/install-node.sh --version vX.Y.Z` 或 `brew upgrade lares`。

### 8.2 回滚 SOP

1. **容器服务回滚**：
   - 保留 `pa-db`、`pa-state`、`pa-blobs` 持久化卷（**切勿执行 `docker compose down -v`**）。
   - 将 `.env` 中的 `LARES_IMAGE` 固定为上一已知可用版本标签（例如 `ghcr.io/yeisme/lares:<prev-version>`），执行：
     ```bash
     docker compose -f compose.pglite.yml pull && docker compose -f compose.pglite.yml up -d
     # 或 Postgres 模式：
     docker compose --env-file .env.prod up -d --no-build --wait
     ```
   - 复核 `/healthz` 与 `/readyz` 返回正常。
2. **GitHub Release / Homebrew 回滚**：
   - 若新版本存在阻断性回归，先在 GitHub Releases 将对应 Release 标记为 pre-release 或删除问题 Release，并切勿删除历史版本镜像标签。
   - 在 `homebrew-tap` 仓库对 `Formula/lares.rb` 执行 `git revert <bad-commit>` 并推送，或使用上一版本的 `SHA256SUMS.txt` 重新运行 `node scripts/render-homebrew.mjs --version <prev> --checksums <prev-SHA256SUMS.txt> --out Formula/lares.rb`。
3. **节点与桌面客户端回滚**：
   - 节点端通过指定历史版本覆盖安装即可回退：
     ```bash
     sh packaging/install-node.sh --version v<prev-version>
     ```
   - Windows 节点通过 `.\install-node.ps1 -Version v<prev-version>` 覆盖安装。
