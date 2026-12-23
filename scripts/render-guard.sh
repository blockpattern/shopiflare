#!/usr/bin/env bash
# Render guard: saves the HTML and headers of every page of an install, so two engine versions (or two themes' shared code) can be compared.
#
#   scripts/render-guard.sh <install dir> <port> <out dir> <seed.sql>
#
# It starts the install's Worker locally on a fresh local D1 (migrations, then the seed file), fetches every page in the sitemap plus the
# error pages, currency overrides and a sort, and stops the Worker. Run it before and after an engine upgrade, then compare:
#
#   diff -r <(strip before) <(strip after)
#
# The only differences you should expect are the `Date` header and values that come from the machine's own `.dev.vars`
# (for example a Stripe publishable key). Strip those first, for example:
#   sed -E '/^Date:/d; s/data-pk="[^"]*"/data-pk="X"/g'
# Needs wrangler (npx) and curl. Nothing is sent to Cloudflare: it runs `--local`. The install's own files are not changed.
set -u
DIR=${1:?install dir}; PORT=${2:?port}; OUT=${3:?out dir}; SEED=${4:?seed.sql}
P="${TMPDIR:-/tmp}/render-guard-$PORT"
pkill -f "port $PORT" 2>/dev/null; sleep 1
rm -rf "$P" "$OUT"; mkdir -p "$OUT"
cd "$DIR" || exit 1
npx wrangler d1 migrations apply DB --local --persist-to "$P" >"$P.migrations.log" 2>&1 || { echo "migrations failed, see $P.migrations.log"; exit 1; }
npx wrangler d1 execute DB --local --persist-to "$P" --file "$SEED" >"$P.seed.log" 2>&1 || { echo "seed failed, see $P.seed.log"; exit 1; }
npx wrangler dev --local --port "$PORT" --persist-to "$P" >"$P.dev.log" 2>&1 &
PID=$!
for _ in $(seq 1 60); do curl -s -o /dev/null "http://localhost:$PORT/api/health" && break; sleep 1; done
curl -s "http://localhost:$PORT/sitemap.xml" -o "$OUT/sitemap.xml"
paths=$(grep -o '<loc>[^<]*</loc>' "$OUT/sitemap.xml" | sed -E 's#<loc>https?://[^/]+##; s#</loc>##')
extra="/ /collections/all /contact /checkout /track /order/nope /missing-page /robots.txt /products/missing /collections/missing /?currency=USD /collections/all?sort=price_asc"
n=0
for p in $paths $extra; do
  f=$(echo "$p" | sed 's#[/?=&]#_#g'); [ -z "$f" ] && f=root
  curl -s -D "$OUT/$f.headers" "http://localhost:$PORT$p" -o "$OUT/$f.html"; n=$((n+1))
done
echo "fetched $n pages into $OUT"
kill $PID 2>/dev/null; pkill -f "port $PORT" 2>/dev/null; sleep 1
grep -c " 500 " "$P.dev.log" | sed 's/^/pages that answered 500: /'
