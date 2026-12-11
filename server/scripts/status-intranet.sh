#!/usr/bin/env bash
set -euo pipefail
if tmux has-session -t personal-assistant 2>/dev/null; then
  echo 'tmux_session=personal-assistant state=running'
  tmux list-windows -t personal-assistant -F '#{window_index}' | head -1 | while read -r window; do
    tmux capture-pane -pt "personal-assistant:${window}" -S -20
  done
else
  echo 'tmux_session=personal-assistant state=stopped'
  exit 1
fi
