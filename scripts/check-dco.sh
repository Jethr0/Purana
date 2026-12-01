#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Usage: scripts/check-dco.sh <base> <head>
# Every non-merge commit in base..head needs a Signed-off-by trailer whose email equals the
# author email. Compared literally and case-insensitively (emails such as
# 123+name@users.noreply.github.com contain regex metacharacters).
set -euo pipefail
base=$1
head=$2
fail=0
for sha in $(git rev-list --no-merges "$base..$head"); do
  email=$(git log -1 --format='%ae' "$sha" | tr '[:upper:]' '[:lower:]')
  ok=0
  while IFS= read -r value; do
    value=$(printf '%s' "$value" | tr '[:upper:]' '[:lower:]')
    value=${value%"${value##*[![:space:]]}"} # trim trailing whitespace
    # Quoted, so the email is matched literally (no glob or regex meaning for + . * etc.).
    if [[ "$value" == *"<$email>" ]]; then ok=1; fi
  done < <(git log -1 --format='%(trailers:key=Signed-off-by,valueonly,unfold)' "$sha")
  if [[ $ok -eq 0 ]]; then
    echo "Commit $sha lacks a Signed-off-by line matching author email <$email>"
    fail=1
  fi
done
exit $fail
