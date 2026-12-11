#!/usr/bin/env bash
# agent 提 PR 的统一入口：校验分支与工作树 -> fast 门禁 -> push -> gh pr create -> 打 label
set -euo pipefail

usage() {
  cat <<'U'
用法: scripts/agent-pr.sh --task T-lares-xxx --base develop --title "标题" --body-file /tmp/pr.md

  --task       任务标识，格式 T-<名称>，例如 T-lares-agent-pr
  --base       目标分支，默认 develop（可选 develop / main）
  --title      PR 标题（必填）
  --body-file  PR 正文文件（必填，须存在且非空）
U
}

die() { echo "错误：$*" >&2; exit 1; }

task=""; base="develop"; title=""; body_file=""
while [ $# -gt 0 ]; do
  case "$1" in
    --task)      [ $# -ge 2 ] || die "--task 缺少参数值"; task="$2"; shift 2 ;;
    --base)      [ $# -ge 2 ] || die "--base 缺少参数值"; base="$2"; shift 2 ;;
    --title)     [ $# -ge 2 ] || die "--title 缺少参数值"; title="$2"; shift 2 ;;
    --body-file) [ $# -ge 2 ] || die "--body-file 缺少参数值"; body_file="$2"; shift 2 ;;
    -h|--help)   usage; exit 0 ;;
    *)           usage >&2; die "未知参数：$1" ;;
  esac
done

[ -n "$task" ] || { usage >&2; die "缺少 --task"; }
[ -n "$title" ] || { usage >&2; die "缺少 --title"; }
[ -n "$body_file" ] || { usage >&2; die "缺少 --body-file"; }
[[ "$task" =~ ^T-[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || die "--task 格式不对：'$task'，应形如 T-lares-xxx"
case "$base" in develop|main) ;; *) die "--base 只允许 develop 或 main，收到 '$base'" ;; esac
[ -f "$body_file" ] || die "--body-file 不存在：$body_file"
[ -s "$body_file" ] || die "--body-file 是空文件：$body_file"

command -v git >/dev/null || die "找不到 git"
command -v gh >/dev/null || die "找不到 gh（GitHub CLI），请先安装并 gh auth login"

root="$(git rev-parse --show-toplevel 2>/dev/null)" || die "当前目录不在 git 仓库内"
cd "$root"

branch="$(git branch --show-current)"
[ -n "$branch" ] || die "当前是 detached HEAD，请先切到一个分支"
case "$branch" in
  develop|main) die "当前在受保护分支 '$branch'，不能直接提 PR。请先切分支：git switch -c feature/<topic>（或 fix/<topic>、docs/<topic>）" ;;
esac

[ -z "$(git status --porcelain)" ] || die "工作树有未提交改动，请先 commit（只 add 自己的路径）：
$(git status --short)"

echo "==> fast 门禁：typecheck"
bun run typecheck || die "typecheck 失败，已停止，未 push"
echo "==> fast 门禁：lint"
bun run lint || die "lint 失败，已停止，未 push"
echo "==> fast 门禁：docs"
node scripts/check-docs.mjs || die "文档索引检查失败，已停止，未 push"

echo "==> push $branch"
git push -u origin HEAD || die "git push 失败"

echo "==> 创建 PR（$branch -> $base）"
pr_url="$(gh pr create --base "$base" --head "$branch" --title "$title" --body-file "$body_file")" || die "gh pr create 失败（分支已 push，可手动创建）"

label=""
case "$branch" in
  feature/*) label="feat" ;;
  fix/*)     label="fix" ;;
  docs/*)    label="docs" ;;
esac
if [ -n "$label" ]; then
  gh pr edit "$pr_url" --add-label "$label" || echo "警告：label '$label' 添加失败（仓库里可能没有这个 label），PR 已创建" >&2
fi

echo "任务：$task"
echo "$pr_url"
