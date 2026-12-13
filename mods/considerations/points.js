// The point file format, with nothing from herdr or gpui so Node can test it (test/).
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
// today is the date for updated, as YYYY-MM-DD.
export function withStatus(text, status, today) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return `---\nstatus: ${status}\nupdated: ${today}\n---\n\n${text}`;
  let lines = m[1].split(/\r?\n/), hasStatus = false, hasUpdated = false;
  lines = lines.map(line => {
    if (/^status\s*:/.test(line)) { hasStatus = true; return `status: ${status}`; }
    if (/^updated\s*:/.test(line)) { hasUpdated = true; return `updated: ${today}`; }
    return line;
  });
  if (!hasStatus) lines.push(`status: ${status}`);
  if (!hasUpdated) lines.push(`updated: ${today}`);
  return `---\n${lines.join("\n")}\n---` + text.slice(m[0].length);
}
