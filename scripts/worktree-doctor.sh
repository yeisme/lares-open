#!/usr/bin/env bash
set -euo pipefail

prune=0
strict=0
for arg in "$@"; do
  case "$arg" in
    --prune) prune=1 ;;
    --strict) strict=1 ;;
    *) echo 'Usage: worktree-doctor.sh [--prune] [--strict]' >&2; exit 2 ;;
  esac
done
cd "$(git rev-parse --show-toplevel)"

if (( prune )); then
  git worktree prune --expire now
fi

scan() {
  local entry path='' branch='' detached=0 dead=0 worktrees=0 warnings=0 integration='' candidate
  local -a checked_out=()
  for candidate in refs/remotes/origin/develop refs/heads/develop refs/remotes/origin/HEAD refs/heads/main; do
    if git rev-parse --verify --quiet "$candidate^{commit}" >/dev/null; then
      integration=$candidate
      break
    fi
  done
  while IFS= read -r -d '' entry; do
    case "$entry" in
      'worktree '*) path=${entry#worktree }; (( worktrees += 1 )); branch=''; detached=0; dead=0 ;;
      'branch '*) branch=${entry#branch refs/heads/}; checked_out+=("$branch") ;;
      detached) detached=1 ;;
      'prunable'|'prunable '*) dead=1 ;;
      '')
        if [[ -n "$path" ]]; then
          if (( dead )) || [[ ! -d "$path" ]]; then
            printf 'dead worktree: %s\n' "$path"; (( warnings += 1 ))
          elif (( detached )) && [[ -n "$(git -C "$path" status --porcelain)" ]]; then
            printf 'detached-dirty worktree: %s\n' "$path"; (( warnings += 1 ))
          fi
          if (( worktrees > 1 )); then
            printf 'extra worktree: %s (%s)\n' "$path" "${branch:-detached}"; (( warnings += 1 ))
          fi
        fi
        ;;
    esac
  done < <(git worktree list --porcelain -z)

  if [[ -n "$integration" ]]; then
    local checked
    while IFS= read -r branch; do
      case "$branch" in develop|main|master) continue ;; esac
      if git merge-base --is-ancestor "refs/heads/$branch" "$integration"; then
        checked=0
        for candidate in "${checked_out[@]}"; do
          if [[ "$branch" == "$candidate" ]]; then checked=1; break; fi
        done
        if (( prune && ! checked )); then
          if git branch -d -- "$branch"; then continue; fi
        fi
        printf 'merged branch: %s (into %s)\n' "$branch" "$integration"
      else
        printf 'unmerged branch: %s (against %s)\n' "$branch" "$integration"
      fi
      (( warnings += 1 ))
    done < <(git for-each-ref --format='%(refname:short)' refs/heads)
  else
    echo 'branch status unavailable: no integration ref (develop, origin/HEAD or main)'
    (( warnings += 1 ))
  fi

  printf 'worktree doctor: %s worktree(s), %s warning(s)\n' "$worktrees" "$warnings"
  if (( strict && warnings )); then return 1; fi
}

scan
