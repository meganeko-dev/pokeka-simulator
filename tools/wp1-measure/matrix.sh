#!/bin/bash
# WP-1 速度計測の一式（計測専用）。ほかの自己対戦やベンチマークと並行させずに回す。
# 使い方: bash tools/wp1-measure/matrix.sh <出力ディレクトリ>
set -u
O=$1; mkdir -p $O; cd "$(dirname "$0")/../.."
M=tools/wp1-measure/measure.mjs
T="/usr/bin/time -l"
SEED=9000; PAIRS=25
MAIN="basicbox-v3 dragapult-fire-v2"; LIGHT="mega-sharpedo-v1 basicbox-v3"; HEAVY="crustle-v1 basicbox-v3"
log(){ echo "$(date +%H:%M:%S) $*" >> $O/progress.txt; }
uptime > $O/env.txt; sysctl -n machdep.cpu.brand_string hw.ncpu hw.perflevel0.physicalcpu hw.perflevel1.physicalcpu hw.memsize >> $O/env.txt; sw_vers >> $O/env.txt; node -v >> $O/env.txt
# A. 1プロセス、計測の包みなし。3対面×先読みあり/なし×3回
for rep in 1 2 3; do for m in "$MAIN" "$LIGHT" "$HEAVY"; do set -- $m; for la in on off; do
  f=A-$1--$2-$la-r$rep; log $f; uptime > $O/$f.load
  $T node $M --a $1 --b $2 --pairs $PAIRS --seed-start $SEED --lookahead $la --counters off --out $O/$f.json > $O/$f.out 2> $O/$f.time
done; done; done
# B. 並列（主対面、先読みあり/なし、2・4・8プロセス×3回）。各プロセスは同じ25組
for rep in 1 2 3; do for la in on off; do for P in 2 4 8; do
  set -- $MAIN; f=B-p$P-$la-r$rep; log $f; uptime > $O/$f.load
  s=$(date +%s.%N 2>/dev/null || python3 -c 'import time;print(time.time())')
  t0=$(python3 -c 'import time;print(time.time())')
  for k in $(seq 1 $P); do $T node $M --a $1 --b $2 --pairs $PAIRS --seed-start $SEED --lookahead $la --counters off --out $O/$f-w$k.json > $O/$f-w$k.out 2> $O/$f-w$k.time & done; wait
  t1=$(python3 -c 'import time;print(time.time())'); echo "$t0 $t1" > $O/$f.wall
done; done; done
# C. 自己対戦CLI（run.mjs、子スレッド1つ、記録の書き出しあり）。主対面、先読みあり/なし×3回
for rep in 1 2 3; do for la in on off; do
  set -- $MAIN; f=C-$la-r$rep; log $f; uptime > $O/$f.load
  $T node tools/selfplay/run.mjs --a $1 --b $2 --pairs $PAIRS --swap both --seed-start $SEED --seed-end $((SEED+PAIRS-1)) --lookahead-a $la --lookahead-b $la --id $f --out $O/$f --quiet > $O/$f.out 2> $O/$f.time
done; done
# D. 判断の回数（計測の包みあり）。3対面×先読みあり/なし
for m in "$MAIN" "$LIGHT" "$HEAVY"; do set -- $m; for la in on off; do
  f=D-$1--$2-$la; log $f
  node $M --a $1 --b $2 --pairs $PAIRS --seed-start $SEED --lookahead $la --counters on --out $O/$f.json > $O/$f.out 2>&1
done; done
# E. CPUプロファイル（主対面、先読みあり/なし、包みなし）
for la in on off; do set -- $MAIN; f=E-$la; log $f; mkdir -p $O/$f
  node --cpu-prof --cpu-prof-dir=$O/$f --cpu-prof-interval 200 $M --a $1 --b $2 --pairs $PAIRS --seed-start $SEED --lookahead $la --counters off --out $O/$f.json > $O/$f.out 2>&1
done
log ALLDONE
