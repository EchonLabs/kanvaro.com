#!/usr/bin/env bash
# Runs the live tests (test/*.live.test.ts) one file at a time, each with its own log, against a
# local Kanvaro with the 0.7 test data. Before each file it checks that Kanvaro's login works and
# stops if it doesn't (the dev server has lost its database connection: restart it, then rerun
# from the file it stopped at).
#
#   bash tools/run-live.sh                      # every live file; logs in .live-logs/
#   bash tools/run-live.sh test/tools-team.live.test.ts test/tools-roles.live.test.ts
#
# Env: KANVARO_URL (default http://localhost:3000). Credentials come from the git-ignored
# tools/.test-users.json. The tests themselves refuse any database that is not local.
set -u
cd "$(dirname "$0")/.." || exit 2
BASE="${KANVARO_URL:-http://localhost:3000}"
OUT=".live-logs"
mkdir -p "$OUT"
FILES=("$@"); [ ${#FILES[@]} -eq 0 ] && FILES=(test/*.live.test.ts)
failed=0
for f in "${FILES[@]}"; do
  name=$(basename "$f" .live.test.ts)
  code=$(BASE="$BASE" node -e "
const u = JSON.parse(require('fs').readFileSync('tools/.test-users.json', 'utf8')).users.admin
fetch(process.env.BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: u.email, password: u.password }) })
  .then(r => console.log(r.status), () => console.log(0))")
  if [ "$code" != "200" ]; then
    echo "STOPPED before $name: Kanvaro login returned $code. Restart Kanvaro, then rerun from this file."
    exit 3
  fi
  KANVARO_LIVE=1 KANVARO_URL="$BASE" node scripts/vitest.mjs run --silent=false "$f" > "$OUT/$name.log" 2>&1
  status=$?
  [ $status -ne 0 ] && failed=$((failed + 1))
  echo "$name: $([ $status -eq 0 ] && echo pass || echo FAIL) $(grep -E '^ +Tests ' "$OUT/$name.log" | tr -s ' ')"
done
echo "done: ${#FILES[@]} files, $failed failed. Logs (with each tool's role table) in $OUT/"
[ $failed -eq 0 ]
