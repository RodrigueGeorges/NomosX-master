#!/bin/bash
# watcher: appends progress snapshots every 3min
while true; do
  n=$(node -e "try{console.log(JSON.parse(require('fs').readFileSync('scripts/remeasure-v2-details.json','utf8')).length)}catch(e){console.log(0)}" 2>/dev/null)
  alive=$(powershell -Command "if (Get-Process -Id 17424 -ErrorAction SilentlyContinue) {'YES'} else {'NO'}" 2>/dev/null | tr -d '\r')
  echo "$(date +%H:%M:%S) verdicts=$n alive=$alive" >> scripts/remeasure-v2-progress.log
  if [ -f scripts/remeasure-v2-report.json ]; then echo "$(date +%H:%M:%S) REPORT-READY" >> scripts/remeasure-v2-progress.log; break; fi
  if [ "$alive" = "NO" ]; then echo "$(date +%H:%M:%S) PROCESS-DIED" >> scripts/remeasure-v2-progress.log; break; fi
  sleep 180
done
