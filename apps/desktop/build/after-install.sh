#!/bin/sh
set -eu

desktop_file="/usr/share/applications/devops-agent.desktop"

if [ -f "$desktop_file" ]; then
  sed -i 's|^Exec=.*|Exec=env -u ELECTRON_RUN_AS_NODE "/opt/DevOps Agent/devops-agent" %U|' "$desktop_file" || true
fi

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database /usr/share/applications >/dev/null 2>&1 || true
fi
