#!/usr/bin/env bash
# Install Rukko for the current user (Linux). Remove with: desktop/install.sh --remove
set -euo pipefail
src="$(cd "$(dirname "$0")/.." && pwd)"
data="${XDG_DATA_HOME:-$HOME/.local/share}"
app="$data/rukko"
entry="$data/applications/io.github.rukko.desktop"
icon="$data/icons/hicolor/512x512/apps/io.github.rukko.png"
shortcut="$(xdg-user-dir DESKTOP 2>/dev/null || echo "$HOME/Desktop")/rukko.desktop"

if [[ "${1:-}" == "--remove" ]]; then
  rm -rf "$app"; rm -f "$entry" "$icon" "$shortcut"; echo "Rukko removed. Your data is kept in $data/rukko-data."; exit 0
fi

python3 -c "import gi; gi.require_version('Gtk','4.0'); gi.require_version('WebKit','6.0'); from gi.repository import WebKit" \
  || { echo "Needs python-gobject, gtk4 and webkitgtk-6.0." >&2; exit 1; }

node="$(command -v node)" || { echo "Needs Node.js 24 or newer." >&2; exit 1; }

# Installs under the earlier name (Mohlat): remove the app, keep the data.
old="$data/mohlat"
rm -rf "$old"; rm -f "$data/applications/io.github.mohlat.desktop" "$data/icons/hicolor/512x512/apps/io.github.mohlat.png" "$(dirname "$shortcut")/mohlat.desktop"
if [[ -d "$data/mohlat-data" && ! -e "$data/rukko-data" ]]; then
  mv "$data/mohlat-data" "$data/rukko-data"
  for f in "$data"/rukko-data/mohlat.db*; do [[ -e "$f" ]] && mv "$f" "${f/mohlat.db/rukko.db}"; done
fi

rm -rf "$app"
mkdir -p "$app/src" "$app/icons" "$app/server" "$(dirname "$entry")" "$(dirname "$icon")"
cp "$src"/{package.json,try.html,try.js,guide.html} "$src/desktop/rukko.py" "$app/"
cp "$src"/server/*.{js,css,webmanifest} "$app/server/"
cp "$src/src/engine.js" "$app/src/"
cp "$src"/icons/*.{png,svg} "$app/icons/"
cp "$src/icons/icon-512.png" "$icon"
cat > "$entry" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Rukko
Comment=Pause an auto-debit, keep the mandate
Exec=env RUKKO_NODE="$node" python3 "$app/rukko.py"
Icon=$icon
Terminal=false
Categories=Office;Finance;
StartupWMClass=io.github.rukko
DESKTOP
if [[ -d "$(dirname "$shortcut")" ]]; then install -m 755 "$entry" "$shortcut"; fi
command -v update-desktop-database >/dev/null && update-desktop-database "$data/applications" || true
command -v kbuildsycoca6 >/dev/null && kbuildsycoca6 >/dev/null 2>&1 || true
echo "Rukko installed. Find it in your app menu."
