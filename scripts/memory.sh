#!/bin/sh
# Opens Gitmur on a repository and prints its memory and idle CPU, WebKit processes included. Linux only.
# usage: scripts/memory.sh path/to/gitmur /path/to/repo
set -eu
"$1" "$2" >/dev/null 2>&1 &
app=$!
trap 'kill $app' EXIT
sleep 8
pids="$app $(pgrep -P $app | tr '\n' ' ')"
ticks() { for p in $pids; do cut -d' ' -f14,15 "/proc/$p/stat"; done | awk '{ t += $1 + $2 } END { print t }'; }
before=$(ticks)
sleep 10
after=$(ticks)
# PSS splits memory shared between processes, so the sum counts each page once.
for p in $pids; do
  awk -v name="$(cat /proc/$p/comm)" '/^Pss:/ { printf "%-16s %4d MB\n", name, $2 / 1024 }' "/proc/$p/smaps_rollup"
done
cat $(printf '/proc/%s/smaps_rollup ' $pids) | awk '/^Pss:/ { t += $2 } END { printf "%-16s %4d MB\n", "total", t / 1024 }'
echo "idle CPU         $(echo "$after $before $(getconf CLK_TCK)" | awk '{ printf "%.1f", ($1 - $2) / $3 / 10 * 100 }') %"
