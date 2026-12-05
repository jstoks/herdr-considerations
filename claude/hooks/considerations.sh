#!/bin/sh
# UserPromptSubmit: while .claude/considerations/ holds points, add a digest of
# each one's file, status and title to the prompt, so Claude sees what the user
# changed in herdr's considerations panel. No points, no output.
in=$(cat)
root=${CLAUDE_PROJECT_DIR:-}
if [ -z "$root" ] && command -v jq >/dev/null 2>&1; then
  root=$(printf '%s' "$in" | jq -r '.cwd // empty')
fi
dir="${root:-$PWD}/.claude/considerations"
[ -d "$dir" ] || exit 0

lines=$(for f in "$dir"/*.md; do
  [ -f "$f" ] || continue
  awk -v name="${f##*/}" '
    NR == 1 && $0 != "---" { exit }
    NR > 1 && $0 == "---" { exit }
    /^title[ \t]*:/ { sub(/^title[ \t]*:[ \t]*/, ""); title = $0 }
    /^status[ \t]*:/ { sub(/^status[ \t]*:[ \t]*/, ""); sub(/[ \t]*#.*/, ""); status = $0 }
    END { n = name; sub(/[^0-9].*/, "", n); printf "- %s%s [%s] %s\n", (n == "" ? "" : "c" (n + 0) " "), name, (status == "" ? "open" : status), title }
  ' "$f"
done)
[ -n "$lines" ] || exit 0

printf '%s\n%s\n' "Considerations panel (.claude/considerations/; the user may have changed these in the panel). The user names a point by its number, c3 for 03-*.md. A point missing from this list was deleted there and is no longer tracked:" "$lines"
