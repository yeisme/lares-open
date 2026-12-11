#!/usr/bin/env bash
set -euo pipefail

if [[ ${YEISME_GIT_HOOKS:-1} == 0 ]]; then
  echo 'Git hooks installation skipped (YEISME_GIT_HOOKS=0).'
  exit 0
fi

cd "$(git rev-parse --show-toplevel)"
chmod +x .githooks/*
git config --local core.hooksPath .githooks
echo 'Git hooks installed at .githooks.'
