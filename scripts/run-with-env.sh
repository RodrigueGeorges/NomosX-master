#!/bin/bash
set -a
source .env.local 2>/dev/null
set +a
"$@"
