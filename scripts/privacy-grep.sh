#!/usr/bin/env bash
# Privacy grep over fixtures/ (plan Phase 0). Exit 1 on any hit.
# Emails, Thai mobile numbers, your own names, and ids in URLs (privacy-ids.ts). Optional argument: another folder.set -uo pipefail
cd "$(dirname "$0")/.."
DIR=${1:-fixtures}
# Your own names: one pattern per line in .privacy-terms (not committed), or PRIVACY_TERMS.
TERMS=$(cat .privacy-terms 2>/dev/null | grep -v '^$' | paste -sd'|' -)
[ -n "${PRIVACY_TERMS:-}" ] && TERMS="${TERMS:+$TERMS|}$PRIVACY_TERMS"
TERMS=${TERMS:-REPLACE_WITH_YOUR_NAMES}
HITS=$(grep -rIniE "$TERMS" "$DIR"; grep -rIoE '[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}' "$DIR" | grep -viE '@(2x|3x)|\.(png|jpe?g|webp|gif|svg)|REDACTED|@shopee\.com' ; grep -rIoE '(^|[^0-9/])0[689][0-9]-?[0-9]{3}-?[0-9]{4}([^0-9]|$)' "$DIR")
IDS=$(npx tsx scripts/privacy-ids.ts "$DIR" 2>&1) || HITS="${HITS:+$HITS
}${IDS:-privacy-ids.ts failed}"
if [ -n "$HITS" ]; then echo "$HITS" | head -40; echo "PRIVACY: hits found"; exit 1; fi
echo "PRIVACY: clean"
