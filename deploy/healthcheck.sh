#!/usr/bin/env bash
set -euo pipefail

BASE="${LAVA_BASE_URL:-https://lava.example.ru}"
curl --fail --silent --show-error --max-time 10 "$BASE/api/health" | grep -q '"ok":true'
curl --fail --silent --show-error --max-time 10 "$BASE/api/products/video-player" >/dev/null
echo "Lava payments healthcheck ok: $BASE"
