#!/bin/bash
cd "$(dirname "$0")"
for i in $(seq 1 480); do
  [ -f compare-result.json ] && break
  sleep 15
done
python -m pip install --quiet psutil >> torch-install.log 2>&1
python compare2.py > compare2.log 2>&1
echo "compare2 exit: $?" >> compare2.log
