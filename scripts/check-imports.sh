#!/usr/bin/env bash
status=0
if grep -rnE "from ['\"]\.\.?/|import\(['\"]\.\.?/" src test scripts examples; then
  echo "error: relative import found, use \"@/...\" instead" >&2; status=1
fi
if grep -rnE "from ['\"]@/(store|discord)" src/core; then
  echo "error: src/core must not import @/store or @/discord" >&2; status=1
fi
exit $status
