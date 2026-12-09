#!/usr/bin/env bash
# Uninstall pi-cd extension

set -euo pipefail

LINK="${HOME}/.pi/agent/extensions/cd.ts"

if [[ -L "${LINK}" ]]; then
  echo "Removing ${LINK}" >&2
  rm "${LINK}"
  echo "✅ Uninstalled. Run /reload in pi to unload." >&2
else
  echo "Not installed (no symlink at ${LINK})" >&2
fi
