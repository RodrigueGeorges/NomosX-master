#!/bin/bash
for i in $(seq 1 200); do
  if [ -f scripts/remeasure-v2-report.json ]; then echo "REPORT-READY after ${i}0min-ish"; exit 0; fi
  alive=$(powershell -Command "(Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { \$_.CommandLine -match 'remeasure' } | Measure-Object).Count" 2>/dev/null | tr -d '\r\n ')
  if [ "$alive" = "0" ]; then echo "PROCESS-GONE no report"; exit 1; fi
  sleep 60
done
echo "TIMEOUT-waiting"
