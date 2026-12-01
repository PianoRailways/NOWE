#!/bin/sh
# Ende-zu-Ende-Test mit synthetischem Netz und Mock-API. Aufruf: sh tests/run.sh
set -e
cd "$(dirname "$0")/.."
FX=/tmp/sammler_fx
rm -rf $FX; php tests/make_fixture.php $FX >/dev/null
export SAMMLER_DB=$FX/test.sqlite SAMMLER_API_URL=http://127.0.0.1:8099/ojp20 SAMMLER_FORMATION_URL=http://127.0.0.1:8099/formation
MOCK_DIR=$FX php -S 127.0.0.1:8099 tests/mock_ojp.php >$FX/mock.log 2>&1 &
MOCK=$!
trap 'kill $MOCK 2>/dev/null' EXIT
sleep 1
php gtfs_import.php --region=$FX/region.json $FX/fp2026.zip $FX/fp2027.zip >/dev/null
php plan_jobs.php --date=2026-12-15 --force
php plan_jobs.php --date=2026-12-15 --formation
php worker.php
php successors.php --date=2026-12-15 --list
php miku_todo.php --date=2026-12-15 --out=$FX/miku.csv
