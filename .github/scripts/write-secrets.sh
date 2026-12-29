#!/usr/bin/env bash
# Writes the Worker's secrets, from GitHub Actions secrets, to the JSON file
# named in $1 for `cf deploy` and `cf previews deploy`. Every declared secret is
# written, empty when unset, because Previews don't inherit production secrets.
set -euo pipefail
out="$1"
if [ -z "${BETTER_AUTH_SECRET:-}" ]; then
  echo "::error title=Missing secret::Add BETTER_AUTH_SECRET in the repo's Settings > Secrets and variables > Actions. Any long random string works."
  exit 1
fi
jq -n \
  --arg a "$BETTER_AUTH_SECRET" \
  --arg b "${GOOGLE_CLIENT_ID:-}" \
  --arg c "${GOOGLE_CLIENT_SECRET:-}" \
  --arg d "${OCR_API_KEY:-}" \
  '{BETTER_AUTH_SECRET: $a, GOOGLE_CLIENT_ID: $b, GOOGLE_CLIENT_SECRET: $c, OCR_API_KEY: $d}' > "$out"
chmod 600 "$out"
