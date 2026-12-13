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

// What the panel shows for a location before any read: no items, folder absent.
export function emptyState(folder = null, on = null) {
  return { folder, on, items: [], absent: true, error: null };
}

// An error's message without the "Error: " that String() puts in front.
export function errorText(e) {
  return String(e).replace(/^Error:\s*/, "");
}

// The folder source: decides when the panel reads a point folder and which read's result
// it shows. Herdr's functions come in as options:
//   exec          herdr's exec
//   watchFolder   herdr's watchFolder; without it the poll alone keeps the panel current
//   every(ms, fn) a repeating timer returning { cancel() }, as cx.timer.every
//   visible()     false while the window is hidden: only show() and refresh() read then
//   onChange()    called after `state` changes, to redraw. show() calls it too, so it must
//                 only wake something that redraws later (the view can't redraw inside render)
//   pollMs        the poll interval
//   readTimeout   ms before exec abandons a read (it rejects); the panel keeps its points,
//                 shows "Read timed out" and the next poll reads again. If exec never
//                 settles, the poll abandons the read once readTimeout has surely passed;
//                 beside an abandoned exec still running, only one more read starts
// The view calls show(location) whenever it looks at the focused folder, refresh() after
// writing, and renders `state`: { folder, on, items, absent, error }, as emptyState makes.
export function folderSource({ exec, watchFolder, every, visible = () => true, onChange = () => {}, pollMs = 2000, readTimeout = 5000 }) {
  const state = emptyState();
  let stopped = false;
  // A visit is one stay on a location: show() with a new location starts the next one, and
  // reads and watches belonging to an older visit change nothing.
  //   key          the location, to tell a new one from the same one shown again
  //   dir, on      the point folder and its machine
  //   reads        reads started or abandoned; only the newest read's result counts
  //   execs        reads whose exec hasn't settled, abandoned ones included
  //   loading      a read is in flight (not abandoned)
  //   ticks        poll ticks since that read started
  //   again        read once more when it ends
  //   watch        the pending watch, if any
  //   unwatchable  a watch started after a read found the folder was rejected: don't try again
  let shown = null; // the visit now shown

  // At most one read runs per visit; asking during it reads once more after it.
  // A failed read keeps the items and sets error; the next good read clears it.
  // An abandoned exec may never settle (a hung machine): beside one still running, only one
  // more read starts, so they can't pile up; the panel keeps saying "Read timed out".
  function read(visit) {
    if (!visit.dir) return;
    if (visit.loading) { visit.again = true; return; }
    if (visit.execs >= 2) return;
    visit.loading = true;
    visit.ticks = 0;
    visit.execs++;
    const n = ++visit.reads;
    const newest = () => shown === visit && n === visit.reads;
    exec("sh", ["-c", READ, "considerations", visit.dir], { on: visit.on, timeout: readTimeout }).then(r => {
      if (!newest()) return;
      if (r.code === 3) { state.absent = true; state.items = []; state.error = null; }
      else if (r.code !== 0) state.error = r.stderr.trim() || `exit ${r.code}`;
      else {
        state.items = decode(r.stdout); state.absent = false; state.error = null;
        // Herdr: "reload when starting a watch". A change before the watch started would
        // otherwise wait for the poll.
        if (watch(visit, true)) visit.again = true;
      }
    }, e => {
      // Herdr doesn't document its timeout message (it contains "timed out after").
      const why = errorText(e);
      if (newest()) state.error = /timed out/i.test(why) ? "Read timed out" : why;
    }).finally(() => {
      visit.execs--;
      if (n !== visit.reads) return; // abandoned: a newer read may be running
      visit.loading = false;
      if (shown !== visit) return;
      onChange();
      const again = visit.again;
      visit.again = false;
      if (again && visible()) read(visit); // while hidden, the poll catches up
    });
  }

  // Start one watch on a local folder; true if it started. `found`: a read has just found
  // the folder, which reads once more after this (see read).
  // When the watch settles, with paths or with [] (Herdr reclaimed it), watch again and then
  // read once, so a write during that read isn't missed. If a read is running, one more
  // follows it instead, and that running read starts the next watch when it finds the
  // folder (one watch per read, however often a watch settles). While the window is hidden a settle
  // doesn't watch or read; the poll catches up.
  // A watch that a found folder rejects (or throws on) isn't tried again for this location;
  // the poll carries on. One started on a settle may be rejected only because the folder
  // was deleted, so the next read that finds the folder tries again.
  // Each watch holds one of the 64 watch slots Herdr shares among mods until it settles.
  function watch(visit, found) {
    if (!watchFolder || visit.on || visit.watch || visit.unwatchable) return false;
    let w;
    try { w = visit.watch = watchFolder(visit.dir); }
    catch { if (found) visit.unwatchable = true; return false; }
    // We cancel only when leaving the folder (show, stop), so a settle while the folder is
    // still shown is Herdr's: a change, or a reclaim.
    w.then(() => {
      if (shown !== visit) return;
      visit.watch = null;
      if (!visible()) return;
      if (!visit.loading) watch(visit, false);
      read(visit);
    }, () => {
      if (shown === visit) { visit.watch = null; if (found) visit.unwatchable = true; }
    });
    return true;
  }

  function show({ folder, on = null, space = null } = {}) {
    if (stopped) return;
    const key = JSON.stringify({ folder, on, space });
    if (shown?.key === key) return;
    shown?.watch?.cancel();
    shown = { key, dir: pointDir(folder), on, reads: 0, execs: 0, loading: false, ticks: 0, again: false, watch: null, unwatchable: false };
    Object.assign(state, emptyState(folder, on));
    onChange();
    read(shown);
  }

  function refresh() {
    if (shown && !stopped) read(shown);
  }

  // Give up on a read whose exec hasn't settled (Herdr may not honour its timeout, say on
  // another machine): bumping the count drops its result whenever it comes.
  function abandon(visit) {
    visit.reads++;
    visit.loading = false;
    visit.again = false;
    state.error = "Read timed out";
    onChange();
  }

  // A read is abandoned on the first tick sure to come more than readTimeout after it
  // started: the k-th tick after the start comes at least (k - 1) * pollMs after it.
  const abandonAfter = Math.ceil(readTimeout / pollMs) + 1;

  // The poll reads whether or not anything else does, so nothing can leave the panel stale.
  // A read still running at its second tick started before the previous one and may predate
  // a change, so the tick asks for one more after it. One running at its first tick isn't
  // chased: the next tick reads, or asks. Either way a read starts within one interval plus
  // one read's time of a change, and a read slower than the interval isn't followed by
  // another every tick.
  // Ticks count towards abandoning a read even while the window is hidden.
  const poll = every(pollMs, () => {
    if (!shown) return;
    if (shown.loading && ++shown.ticks >= abandonAfter) abandon(shown);
    if (visible() && !(shown.loading && shown.ticks < 2)) read(shown);
  });

  function stop() {
    stopped = true;
    shown?.watch?.cancel();
    shown = null;
    poll.cancel();
  }

  return { state, show, refresh, stop };
}
