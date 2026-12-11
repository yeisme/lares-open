#!/usr/bin/env bash
set -euo pipefail
tmux kill-session -t personal-assistant 2>/dev/null || true
