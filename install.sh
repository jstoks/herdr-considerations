#!/bin/sh
# Installs the considerations panel: copies the herdr mod into the app's mods
# folder, and links the Claude skill and prompt hook into a Claude config
# folder. Safe to run again any time.
#
#   HERDR_APP_HOME     herdr's folder (default ~/.config/herdr-app)
#   CLAUDE_CONFIG_DIR  Claude's folder (default ~/.claude)
#
# The hook still has to be registered as a UserPromptSubmit hook in that
# folder's settings.json; see the README.
set -eu
repo=$(cd "$(dirname "$0")" && pwd -P)
herdr="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
claude="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"

# The mod is copied, not linked: herdr reloads a mod when its files are saved.
# Only changed files are copied, so a no-op install doesn't reload the panel.
# Files herdr writes there itself (gpui-kit.d.ts, jsconfig.json) are left alone.
if [ -d "$herdr" ]; then
  dest="$herdr/mods/considerations"
  mkdir -p "$dest"
  for f in "$repo"/mods/considerations/*; do
    target="$dest/$(basename "$f")"
    cmp -s "$f" "$target" || cp "$f" "$target"
  done
fi

# Links that point into this repo; a real file in the way is reported, not replaced.
link() {
  if [ -e "$2" ] && [ ! -L "$2" ]; then
    echo "considerations: skipping $2, it is not a link" >&2
    return
  fi
  mkdir -p "$(dirname "$2")"
  ln -sfn "$1" "$2"
}
link "$repo/claude/skills/considerations" "$claude/skills/considerations"
link "$repo/claude/hooks/considerations.sh" "$claude/hooks/considerations.sh"
