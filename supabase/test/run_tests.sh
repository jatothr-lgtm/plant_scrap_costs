#!/usr/bin/env bash
# Build a scratch database, apply every migration in order, run the rule tests.
# Exits non-zero if a single assertion fails.
#
#   bash supabase/test/run_tests.sh                 # uses $PGHOST/$PGPORT/$PGUSER
#   DB=scrap_check bash supabase/test/run_tests.sh
set -euo pipefail

cd "$(dirname "$0")/../.."
DB="${DB:-scrap_test}"

echo "building $DB ..."
dropdb --if-exists "$DB"
createdb "$DB"

# auth.* and storage.* are managed by Supabase in the real project; the shim
# stands them up locally so the migrations can be validated without a cloud
# project. It is never applied to a deployed database.
psql -q -d "$DB" -v ON_ERROR_STOP=1 -f supabase/test/00_shim.sql >/dev/null

for f in supabase/migrations/*.sql; do
  printf '  %s\n' "$(basename "$f")"
  # A migration that fails must fail the run (grep alone would hide it).
  if ! out=$(psql -q -d "$DB" -v ON_ERROR_STOP=1 -f "$f" 2>&1); then
    printf '%s\n' "$out"
    echo "migration failed: $f" >&2
    exit 1
  fi
  printf '%s\n' "$out" | grep -Ev 'NOTICE:  extension|NOTICE:  policy|^$' || true
done

psql -q -d "$DB" -v ON_ERROR_STOP=1 -P pager=off -f supabase/test/01_rules_test.sql
