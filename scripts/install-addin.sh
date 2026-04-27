#!/usr/bin/env bash
# macOS sideload for the Cowork Office add-in.
#
# On macOS, Office Desktop reads sideloaded add-in manifests from a
# per-app shared catalog folder under ~/Library/Containers. We download
# the manifest from the running Cowork backend and drop it into the wef/
# folder for both Word and PowerPoint. Restarting the host picks it up.
#
# Usage:
#
#   ./scripts/install-addin.sh                            # default localhost:3001
#   COWORK_SERVER_URL=http://192.168.1.50:3001 ./scripts/install-addin.sh
#   ./scripts/install-addin.sh --uninstall                # remove the manifest
#
# Requirements: Microsoft 365 / Office 2019+ on macOS.

set -euo pipefail

SERVER_URL="${COWORK_SERVER_URL:-http://localhost:3001}"
SERVER_URL="${SERVER_URL%/}"   # strip trailing slash if present
MANIFEST_URL="$SERVER_URL/office-addin/manifest.xml"
ADDIN_FILENAME="cowork.manifest.xml"

WORD_DIR="$HOME/Library/Containers/com.microsoft.Word/Data/Documents/wef"
PPT_DIR="$HOME/Library/Containers/com.microsoft.Powerpoint/Data/Documents/wef"

UNINSTALL=0
for arg in "$@"; do
  case "$arg" in
    --uninstall|-u) UNINSTALL=1 ;;
    -h|--help)
      sed -n '2,18p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown argument: $arg" >&2
      echo "  See $0 --help" >&2
      exit 2
      ;;
  esac
done

if [[ "$UNINSTALL" -eq 1 ]]; then
  removed=0
  for d in "$WORD_DIR" "$PPT_DIR"; do
    if [[ -f "$d/$ADDIN_FILENAME" ]]; then
      rm -f "$d/$ADDIN_FILENAME"
      echo "✓ Removed $d/$ADDIN_FILENAME"
      removed=$((removed + 1))
    fi
  done
  if [[ "$removed" -eq 0 ]]; then
    echo "No Cowork manifest found in either Word or PowerPoint sideload folders."
  fi
  echo
  echo "Restart any open Word/PowerPoint windows to pick up the removal."
  exit 0
fi

echo "Checking $MANIFEST_URL ..."
# -fS = fail on HTTP errors, show errors quietly. --max-time keeps the
# script snappy if the backend is unreachable.
TMP="$(mktemp /tmp/cowork-manifest.XXXXXX.xml)"
trap 'rm -f "$TMP"' EXIT

if ! curl -fSL --max-time 5 -o "$TMP" "$MANIFEST_URL"; then
  cat <<EOF >&2

Could not fetch the manifest from $MANIFEST_URL.

Make sure the Cowork backend is running:
  npm run dev:server
  (or)  npm --prefix server start

If the backend is on a different host/port, pass it explicitly:
  COWORK_SERVER_URL=http://localhost:4002 $0
EOF
  exit 1
fi

if ! grep -q '<OfficeApp' "$TMP"; then
  echo "URL responded but body doesn't look like an Office manifest:" >&2
  head -c 200 "$TMP" >&2
  echo >&2
  exit 1
fi

echo "  manifest looks valid ($(wc -c < "$TMP" | tr -d ' ') bytes)"

# Office's per-app sideload directory may not exist until the first time
# the user opens an add-in dialog. Create it if missing.
mkdir -p "$WORD_DIR" "$PPT_DIR"
cp "$TMP" "$WORD_DIR/$ADDIN_FILENAME"
cp "$TMP" "$PPT_DIR/$ADDIN_FILENAME"

cat <<EOF

Cowork add-in installed for both Word and PowerPoint.
  Word:        $WORD_DIR/$ADDIN_FILENAME
  PowerPoint:  $PPT_DIR/$ADDIN_FILENAME
  Backend:     $SERVER_URL

Next steps:
  1. Quit and reopen Word or PowerPoint (Cmd+Q, then relaunch).
  2. Open any .pptx or .docx file.
  3. On the Home tab, click "Open Cowork".

If the button doesn't show up:
  - Insert → My Add-ins → Developer Add-ins → Cowork
  - Or re-run with --uninstall, then this script again.
EOF
