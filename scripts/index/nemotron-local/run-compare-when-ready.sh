#!/bin/bash
cd "$(dirname "$0")"
for i in $(seq 1 240); do
  grep -q 'WEIGHTS-OK' torch-install.log 2>/dev/null && break
  sleep 15
done
python compare.py > compare.log 2>&1
echo "compare exit: $?" >> compare.log
