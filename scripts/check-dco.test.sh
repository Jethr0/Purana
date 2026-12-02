#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Self-check for scripts/check-dco.sh: crafts commits in a throwaway repo and checks the verdicts.
set -euo pipefail
check=$(cd "$(dirname "$0")" && pwd)/check-dco.sh
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
cd "$dir"
git init -q
git -c user.name=Base -c user.email=base@example.com commit -q --allow-empty -m base
base=$(git rev-parse HEAD)

status=0
expect() { # expect <pass|fail> <description> <author email> <message>
  local want=$1 desc=$2 email=$3 msg=$4
  git reset -q --hard "$base"
  git -c user.name='Test Author' -c user.email="$email" commit -q --allow-empty -m "$msg"
  local got=pass
  "$check" "$base" HEAD >/dev/null || got=fail
  if [[ $got == "$want" ]]; then echo "ok   $desc"; else echo "FAIL $desc (wanted $want, got $got)"; status=1; fi
}

noreply='123+name@users.noreply.github.com'
expect pass 'noreply email with +' "$noreply" $'feat: x\n\nSigned-off-by: Test Author <123+name@users.noreply.github.com>'
expect pass 'email case differs' 'Dev@Example.com' $'feat: x\n\nSigned-off-by: Test Author <dev@example.COM>'
expect pass 'trailing whitespace' 'dev@example.com' $'feat: x\n\nSigned-off-by: Test Author <dev@example.com>  '
expect pass 'among other trailers' 'dev@example.com' $'feat: x\n\nSigned-off-by: Test Author <dev@example.com>\nCo-Authored-By: Bot <bot@example.com>'
expect fail 'no sign-off' 'dev@example.com' 'feat: x'
expect fail 'sign-off for another email' 'dev@example.com' $'feat: x\n\nSigned-off-by: Other <other@example.com>'
expect fail '+ is not a quantifier' "$noreply" $'feat: x\n\nSigned-off-by: Test Author <123name@users.noreply.github.com>'
expect fail '. is not a wildcard' 'dev@example.com' $'feat: x\n\nSigned-off-by: Test Author <dev@exampleXcom>'
expect fail 'sign-off only in the body, not a trailer' 'dev@example.com' $'feat: x\n\nSigned-off-by: Test Author <dev@example.com>\n\nmore text after'
exit $status
