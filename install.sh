#!/usr/bin/env bash
# Install pi-cd extension by symlinking into ~/.pi/agent/extensions/

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EXT_DIR="${HOME}/.pi/agent/extensions"
SRC="${SCRIPT_DIR}/src/index.ts"
LINK="${EXT_DIR}/cd.ts"

if [[ ! -d "${EXT_DIR}" ]]; then
  echo "Creating ${EXT_DIR}" >&2
  mkdir -p "${EXT_DIR}"
fi

if [[ -L "${LINK}" ]]; then
  echo "Removing existing symlink: ${LINK}" >&2
  rm "${LINK}"
fi

echo "Symlinking ${SRC} -> ${LINK}" >&2
ln -s "${SRC}" "${LINK}"

if [[ -L "${LINK}" && "$(readlink "${LINK}")" == "${SRC}" ]]; then
  echo "✅ Installed. Run /reload in pi to load cd." >&2
else
  echo "❌ Install failed. Check permissions." >&2
  exit 1
fi
