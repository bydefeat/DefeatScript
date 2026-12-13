#!/usr/bin/env bash
status=0
if grep -rnE "from ['\"]\.\.?/|import\(['\"]\.\.?/" src test scripts examples; then
  echo "error: relative import found, use \"@/...\" instead" >&2; status=1
fi
if grep -rnE "from ['\"]@/(store|discord)" src/core; then
  echo "error: src/core must not import @/store or @/discord" >&2; status=1
fi
for dir in src/discord/modules/*/; do
  name=$(basename "$dir")
  if grep -rnE "from ['\"]@/discord/modules/" "$dir" | grep -v "@/discord/modules/$name[/\"]"; then
    echo "error: src/discord/modules/$name imports another module, move shared code to src/discord/shared" >&2; status=1
  fi
done
exit $status
