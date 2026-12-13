# herdr-considerations

A side panel for the [Herdr](https://herdr.app) app that keeps the points from a Claude Code session (considerations, open questions, quick wins) in view like todos, so they don't scroll away in a long chat.

![The panel](preview.png)

## How it works

- `/considerations` in Claude takes the last list Claude gave and writes one file per point to `.claude/considerations/` in the project. Running it again adds to the list.
- The panel shows the points for the focused pane's folder and follows file changes as they happen.
- An open point shows its number. In the chat, `c3` names point 3.
- Click the number to mark a point done. Expand a point for its summary, a message box, Skip, Discuss (Claude lays the point out in the chat), and Confirm (Claude goes with its recommendation). Messages reach Claude through `hc send`.
- The box at the bottom starts a new point: "Let's discuss…".
- "Cancel considerations" in the ⋯ menu deletes every point and the folder.
- A `UserPromptSubmit` hook adds a digest of each point's number, status and title to every prompt, so Claude sees what changed in the panel.

The files are temporary state for the panel and are git-ignored (`.claude/considerations/.gitignore`).

### A point's file

```markdown
---
title: bin/wt-setup sets TimeZone=Etc/UTC on test DBs
status: open        # open | done | skip
updated: 2026-12-05
---

<expanded summary: what it is, why it matters, the options, the recommendation>

## Resolution

<only once done: what was decided or done, with links>
```

## Layout

```
mods/considerations/                 the herdr mod (main.js, points.js, mod.json)
claude/skills/considerations/        the user-only /considerations skill
claude/hooks/considerations.sh       the UserPromptSubmit digest hook
install.sh                           installs all three
test/                                Node tests for points.js (not installed)
package.json                         makes Node load the mod's .js files as ES modules
```

## Install

```sh
./install.sh
```

This copies the mod into `~/.config/herdr-app/mods/considerations/` and links the skill and hook into `~/.claude`. Then:

1. Register the hook in `~/.claude/settings.json`:

   ```json
   "hooks": {
     "UserPromptSubmit": [
       { "hooks": [{ "type": "command", "command": "~/.claude/hooks/considerations.sh", "timeout": 5 }] }
     ]
   }
   ```

2. Add the panel to a personal layout (clone a shipped one first), for example as a column after the main tab block:

   ```json
   { "id": "considerations", "type": "block", "content": { "mod": "considerations" }, "size": { "px": 400 }, "min": 240, "max": 640 }
   ```

Check it with `herdr-app check ~/.config/herdr-app/mods/considerations`.

## Tests

```sh
node --test test/
```

No dependencies to install. The tests cover `points.js`, the part of the mod that imports nothing from Herdr.

## Limits

- Status changes only work in spaces on this computer (`writeTextFile` has no `on`).
