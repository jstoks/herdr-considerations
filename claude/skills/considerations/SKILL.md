---
name: considerations
description: Pin the last list of points you gave (considerations, open questions, quick wins) to herdr's considerations panel. Not for grilling sessions' question lists.
disable-model-invocation: true
---

The user wants your **most recent list** in the chat (considerations, open questions, quick wins) kept in view. Each point becomes one file in `.claude/considerations/` at the project root, and herdr's considerations panel shows them like todos. The files exist only for the panel; the full explanation stays in the chat.

## Write the points

1. Take the most recent list you gave. If the user passed arguments, they say which list or which points.
2. Read the folder first (`ls .claude/considerations/`). This run **adds** to what's there:
   - A point that already has a file: update that file in place.
   - A new point: a new file, continuing the number prefix after the highest one there.
3. If the folder is new, also write `.claude/considerations/.gitignore` containing `*`.
4. Write one file per point with `Write`, named `NN-short-slug.md` (`01-test-db-timezone.md`):

   ```markdown
   ---
   title: bin/wt-setup sets TimeZone=Etc/UTC on test DBs
   status: open
   updated: 2026-12-05
   ---

   <expanded summary: what it is, why it matters, the options, the recommendation>
   ```

   The title is one plain line, the panel's row. The summary is a few short paragraphs of Markdown, shown when the user expands the row.

Done when every point in the list has exactly one file. Then tell the user, in one line, how many points you added and updated.

## For the rest of the session

The files are **shared state**: the user changes them in the panel too. A prompt hook adds a digest of every point's file, status and title to each message. Trust the digest over your memory of the files.

- **status** is `open`, `done` or `skip`. Change it with a small `Edit` to that one file, and set `updated` to today.
- **done**: the point is settled, either because it was done or because the user chose to drop it for good. When you mark a point done, add a `## Resolution` at the end of the file: what was decided or done, with links (PR, commit). When the user marks one done, write its resolution once you know it.
- **skip** means "not now". A skipped point gets its status and nothing else, so leave it alone: no resolution, no note.
- **Messages from the panel** arrive as ordinary user messages:
  - `Go with your recommendation for c3 (…)`: carry out the summary's recommendation, then mark the point done with its resolution.
  - `Let's discuss c3 (…)`: the panel is too narrow to read a long point, so lay this one out in the chat: what it is, why it matters, each option, and your recommendation. Then wait for the user's call.
  - `[considerations/NN-slug.md] <text>`: the user's message about that point. On a done point, decide whether it reopens the point; set it back to `open` if the point needs more work.
  - `[considerations/new] Let's discuss: <text>`: a new point from the user. Write its file as in "Write the points" (next number, `open`, your expanded summary), then discuss it.
- A point **missing from the digest** was deleted (the panel's "Cancel considerations" clears them all) and is no longer tracked. Leave it out of your work unless the user brings it back.
- Delete the files only when the user says they're done with the list: remove the whole `.claude/considerations/` folder, then carry on with the session.
