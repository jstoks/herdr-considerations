// The point file format and the folder source, with nothing from herdr or gpui so Node can
// test them (test/).
// A point is one Markdown file: frontmatter with title, status (open | done | skip) and
// updated, then a summary and an optional "## Resolution" section.

function unquote(v) {
  v = v.trim();
  if (v.length >= 2 && ((v[0] === '"' && v.endsWith('"')) || (v[0] === "'" && v.endsWith("'")))) return v.slice(1, -1);
  return v;
}

export function parse(name, text) {
  const item = { name, text, title: name.replace(/\.md$/, ""), status: "open", updated: null, summary: text.trim(), resolution: null };
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (m) {
    for (const line of m[1].split(/\r?\n/)) {
      const i = line.indexOf(":");
      if (i < 0) continue;
      const key = line.slice(0, i).trim(), value = line.slice(i + 1);
      if (key === "title") item.title = unquote(value);
      else if (key === "status") item.status = unquote(value.replace(/\s#.*$/, "")).toLowerCase();
      else if (key === "updated") item.updated = unquote(value.replace(/\s#.*$/, ""));
    }
    item.summary = text.slice(m[0].length).trim();
  }
  if (!["open", "done", "skip"].includes(item.status)) item.status = "open";
  const r = item.summary.match(/^##\s+Resolution\s*$/m);
  if (r) {
    item.resolution = item.summary.slice(r.index + r[0].length).trim() || null;
    item.summary = item.summary.slice(0, r.index).trim();
  }
  return item;
}

// Change status (and updated) in the frontmatter, adding either line if missing.
// today is the date for updated, as YYYY-MM-DD. Lines it writes end as the file's first line does.
export function withStatus(text, status, today) {
  const eol = text.match(/\r?\n/)?.[0] ?? "\n";
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return ["---", `status: ${status}`, `updated: ${today}`, "---", "", text].join(eol);
  let lines = m[1].split(/\r?\n/), hasStatus = false, hasUpdated = false;
  lines = lines.map(line => {
    if (/^status\s*:/.test(line)) { hasStatus = true; return `status: ${status}`; }
    if (/^updated\s*:/.test(line)) { hasUpdated = true; return `updated: ${today}`; }
    return line;
  });
  if (!hasStatus) lines.push(`status: ${status}`);
  if (!hasUpdated) lines.push(`updated: ${today}`);
  return ["---", ...lines, "---"].join(eol) + text.slice(m[0].length);
}

// The folder that holds a folder's points.
const DIR = ".claude/considerations";
export function pointDir(folder) {
  return folder ? `${folder.replace(/\/$/, "")}/${DIR}` : null;
}

// One exec reads every point: name NUL text NUL ... Exit 3 means the folder is absent.
const READ = 'd="$1"; [ -d "$d" ] || exit 3; for f in "$d"/*.md; do [ -f "$f" ] || continue; printf "%s\\0" "${f##*/}"; cat "$f"; printf "\\0"; done';

// The read's stdout as points, ordered by file number (2 before 10).
function decode(stdout) {
  const fields = stdout.split("\0"), items = [];
  for (let i = 0; i + 1 < fields.length; i += 2) items.push(parse(fields[i], fields[i + 1]));
  return items.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

// The folder source: decides when the panel reads a point folder and which read's result
// it shows. Herdr's functions come in as options:
//   exec          herdr's exec
//   watchFolder   herdr's watchFolder; without it the poll alone keeps the panel current
//   every(ms, fn) a repeating timer returning { cancel() }, as cx.timer.every
//   visible()     false while the window is hidden: the poll doesn't read then
//   onChange()    called after `state` changes, to redraw. show() calls it too, so it must
//                 only wake something that redraws later (the view can't redraw inside render)
//   pollMs        the poll interval
//   readTimeout   ms before exec abandons a read (it rejects); the panel keeps its points,
//                 shows "Read timed out" and the next poll reads again
// The view calls show(location) whenever it looks at the focused folder, refresh() after
// writing, and renders `state`: { folder, on, items, absent, error }.
export function folderSource({ exec, watchFolder, every, visible = () => true, onChange = () => {}, pollMs = 2000, readTimeout = 5000 }) {
  const state = { folder: null, on: null, items: [], absent: true, error: null };
  let stopped = false;
  let shown = null; // { key, dir, on, reads, loading, again, watch, unwatchable }: a new one drops older reads

  // At most one read runs per shown folder; asking during it reads once more after it.
  // A failed read keeps the items and sets error; the next good read clears it.
  function read(context) {
    if (!context.dir) return;
    if (context.loading) { context.again = true; return; }
    context.loading = true;
    const n = ++context.reads;
    const current = () => shown === context && n === context.reads;
    exec("sh", ["-c", READ, "considerations", context.dir], { on: context.on, timeout: readTimeout }).then(r => {
      if (!current()) return;
      if (r.code === 3) { state.absent = true; state.items = []; state.error = null; }
      else if (r.code !== 0) state.error = r.stderr.trim() || `exit ${r.code}`;
      else { state.items = decode(r.stdout); state.absent = false; state.error = null; watch(context); }
    }, e => {
      // Herdr doesn't document its timeout message (it contains "timed out after").
      const why = String(e).replace(/^Error:\s*/, "");
      if (current()) state.error = /timed out/i.test(why) ? "Read timed out" : why;
    }).finally(() => {
      context.loading = false;
      if (shown !== context) return;
      onChange();
      if (context.again) { context.again = false; read(context); }
    });
  }

  // A read that finds a local folder starts one watch on it. When the watch settles, with
  // paths or with [] (Herdr reclaimed it), read at once: that read starts the next watch.
  // A rejected watch isn't tried again for this location; the poll carries on.
  function watch(context) {
    if (!watchFolder || context.on || context.watch || context.unwatchable) return;
    const w = context.watch = watchFolder(context.dir);
    // We cancel only when leaving the folder (show, stop), so a settle while the folder is
    // still shown is Herdr's: a change, or a reclaim.
    w.then(() => {
      if (shown !== context) return;
      context.watch = null;
      read(context);
    }, () => {
      if (shown === context) { context.watch = null; context.unwatchable = true; }
    });
  }

  function show({ folder, on = null, space = null } = {}) {
    if (stopped) return;
    const key = JSON.stringify({ folder, on, space });
    if (shown?.key === key) return;
    shown?.watch?.cancel();
    shown = { key, dir: pointDir(folder), on, reads: 0, loading: false, again: false, watch: null, unwatchable: false };
    Object.assign(state, { folder, on, items: [], absent: true, error: null });
    onChange();
    read(shown);
  }

  function refresh() {
    if (shown && !stopped) read(shown);
  }

  // The poll reads whether or not anything else does, so nothing can leave the panel stale.
  // A read already running for the shown folder stands in for the tick's read.
  const poll = every(pollMs, () => { if (visible() && shown && !shown.loading) read(shown); });

  function stop() {
    stopped = true;
    shown?.watch?.cancel();
    shown = null;
    poll.cancel();
  }

  return { state, show, refresh, stop };
}
