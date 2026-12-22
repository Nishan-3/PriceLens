#!/usr/bin/env bash
# Run only against a new private Unix socket. No retailer or master connection.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../backend"
work=$(mktemp -d /tmp/lens-demo.XXXXXXXX)
export PGHOST="$work" PGPORT=55492
unset PGDATABASE PGUSER PGSERVICE PGOPTIONS PGHOSTADDR DATABASE_URL
initdb -D "$work/cluster" -A trust --no-locale -E UTF8 --no-sync > "$work/init.log"
pg_ctl -D "$work/cluster" -o "-k $work -p $PGPORT -c listen_addresses='' -c shared_buffers=24MB" -l "$work/server.log" -w start >/dev/null
trap 'pg_ctl -D "$work/cluster" -m fast -w stop >/dev/null' EXIT
createdb fixture
createdb beta_test
export BETA_TEST_SOURCE_URL="postgresql://localhost:$PGPORT/fixture?host=$work"
export BETA_TEST_TARGET_URL="postgresql://localhost:$PGPORT/beta_test?host=$work"
echo "PriceLens  /  PostgreSQL worker rehearsal  /  synthetic data"
npm run test:beta > "$work/result.log" 2>&1
grep '^PASS ' "$work/result.log"
