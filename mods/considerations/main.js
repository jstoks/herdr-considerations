// Considerations: the points in <focused pane folder>/.claude/considerations/*.md, kept in view like todos.
// One file per point; frontmatter holds title, status (open | done | skip) and updated.
// The panel only changes `status` (and `updated`) or deletes files. Claude writes everything else.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, TextView, InputState, Input } from "gpui-base";
import { spaces, panes, agents, focused, exec, run, writeTextFile, watchFolder, theme, window, checking, props, openOverlay, closeOverlay, nextCommand } from "herdr";

const DIR = ".claude/considerations";
const POLL_MS = 2000;
const MENU_W = 210;

function location() {
  // The focused pane's folder, as the Files panel does: a space's folder is only where new
  // terminals start, and often isn't the worktree its agent works in.
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const folder = pane?.cwd || f?.cwd || space?.folder || null;
  return { folder, on: space?.machine ?? null, space: space?.id ?? null };
}

// The agent to message: the focused pane's, else the one agent in this space working in the
// folder the panel shows, else the space's only agent.
function agentFor(folder) {
  const f = focused();
  if (f?.agent) return f.agent;
  const here = agents().filter(a => a.space === f?.space);
  const cwd = new Map(panes().map(p => [p.pane, p.cwd]));
  const inFolder = here.filter(a => cwd.get(a.pane) === folder);
  return (inFolder.length === 1 ? inFolder[0] : here.length === 1 ? here[0] : null)?.address ?? null;
}

// One exec reads every point: name NUL text NUL ... Exit 3 means the folder is absent.
const READ = 'd="$1"; [ -d "$d" ] || exit 3; for f in "$d"/*.md; do [ -f "$f" ] || continue; printf "%s\\0" "${f##*/}"; cat "$f"; printf "\\0"; done';

// On Linux, watchFolder skips git-ignored folders: the watch never fires, so the panel
// would stop at its first read. .claude/ is often ignored (a .gitignore or
// .git/info/exclude), and those folders are polled instead. Exit 0 means ignored;
// 1 (not ignored) and 128 (not a repo) can be watched.
async function gitIgnored(folder) {
  const r = await exec("git", ["-C", folder, "check-ignore", "-q", `${DIR}/`]);
  return r.code === 0;
}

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

function today() {
  const d = new Date(), p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// Change status (and updated) in the frontmatter, adding either line if missing.
export function withStatus(text, status) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return `---\nstatus: ${status}\nupdated: ${today()}\n---\n\n${text}`;
  let lines = m[1].split(/\r?\n/), hasStatus = false, hasUpdated = false;
  lines = lines.map(line => {
    if (/^status\s*:/.test(line)) { hasStatus = true; return `status: ${status}`; }
    if (/^updated\s*:/.test(line)) { hasUpdated = true; return `updated: ${today()}`; }
    return line;
  });
  if (!hasStatus) lines.push(`status: ${status}`);
  if (!hasUpdated) lines.push(`updated: ${today()}`);
  return `---\n${lines.join("\n")}\n---` + text.slice(m[0].length);
}

export default class Considerations extends View {
  init(_props, cx) {
    if (props()?.menu) return; // the header menu's popup: see renderMenu
    this.items = [];
    this.expanded = new Set(); // point paths
    this.context = null;
    this.inputs = new Map();   // point path -> InputState; kept on collapse so a draft survives
    this.note = null;          // { text, error } from the last send
    this.cancelling = null;    // { dir, names } while the confirm dialog is open
    // The box at the bottom: a new point for Claude to add and discuss.
    this.adding = InputState.new({ placeholder: "Let's discuss…" });
    this.adding.on("change", (_e, cx) => cx.notify());
    this.adding.on("submit", (_e, cx) => { this.adding.blur(); this.add(cx); });
    if (checking()) return;
    this.refresh(cx);
    // The confirm dialog runs "considerations.cancel" when the user agrees.
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        if (command === "cancel-ask") { if (this.items.length) this.cancelAll(); }
        else {
          if (command === "cancel" && this.cancelling) this.remove(this.cancelling, cx);
          this.cancelling = null;
        }
        cx.notify();
      }
    });
    cx.timer.every(POLL_MS, cx => {
      // The watch covers an existing folder; poll only to notice one appear (or a failed watch).
      if (window()?.visible === false) return;
      if (!this.context?.watch) this.refresh(cx);
    });
  }

  dir(context = this.context) {
    return context?.folder ? `${context.folder.replace(/\/$/, "")}/${DIR}` : null;
  }

  refresh(cx) {
    const loc = location(), key = JSON.stringify(loc);
    if (this.context?.key !== key) {
      this.context?.watch?.cancel();
      this.context = { key, ...loc, watch: null };
      this.items = []; this.absent = true; this.error = null;
    }
    const context = this.context, dir = this.dir();
    if (!dir) { this.absent = true; return; }
    // One read at a time per folder. The flag lives on the context: a read still running
    // for a folder the panel has left must not hold up the folder it shows now.
    if (context.loading) { context.again = true; return; }
    context.loading = true;
    cx.spawn(async cx => {
      try {
        const r = await exec("sh", ["-c", READ, "considerations", dir], { on: context.on });
        if (this.context !== context) return;
        if (r.code === 3) { this.absent = true; this.items = []; this.error = null; }
        else if (r.code !== 0) { this.error = r.stderr.trim() || `exit ${r.code}`; }
        else {
          const fields = r.stdout.split("\0"), items = [];
          for (let i = 0; i + 1 < fields.length; i += 2) items.push(parse(fields[i], fields[i + 1]));
          items.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
          this.items = items; this.absent = false; this.error = null;
        }
        if (!this.absent && !context.watching && !context.on) this.watch(dir, context, cx);
      } catch (e) {
        if (this.context === context) this.error = String(e);
      } finally {
        context.loading = false;
        if (this.context === context && context.again) { context.again = false; this.refresh(cx); }
        cx.notify();
      }
    });
  }

  // While context.watch is pending the poll stands down. `watching` stays set for an
  // ignored folder, so it is checked once per folder and then left to the poll.
  watch(dir, context, cx) {
    context.watching = true;
    cx.spawn(async cx => {
      try {
        if (await gitIgnored(context.folder)) return;
        while (this.context === context) {
          context.watch = watchFolder(dir);
          await context.watch;
          if (this.context !== context) return;
          // Also on []: an idle watch may be reclaimed, and changes since then need a read.
          this.refresh(cx);
          if (this.absent) break;
        }
      } catch { /* fall back to polling */ }
      if (this.context === context) { context.watch = null; context.watching = false; }
    });
  }

  setStatus(item, status, cx) {
    const path = `${this.dir()}/${item.name}`;
    cx.spawn(async cx => {
      try { await writeTextFile(path, withStatus(item.text, status), item.text); }
      catch (e) {
        const why = String(e).replace(/^Error:\s*/, "");
        this.note = { text: `Couldn't save ${item.name}: ${/stale|match|changed/i.test(why) ? "it changed meanwhile, try again" : why}`, error: true };
      }
      this.refresh(cx);
      cx.notify();
    });
  }

  // Delete the listed points, then the folder if nothing else is left in it,
  // so the prompt hook goes quiet.
  remove({ dir, names, on }, cx) {
    cx.spawn(async cx => {
      try {
        const r = await exec("rm", ["-f", "--", ...names.map(n => `${dir}/${n}`)], { on });
        if (r.code !== 0) this.note = { text: `Couldn't delete: ${r.stderr.trim() || `rm exited ${r.code}`}`, error: true };
        else await exec("sh", ["-c", 'd="$1"; set -- "$d"/*.md; [ -e "$1" ] && exit 0; rm -f "$d/.gitignore"; rmdir "$d" 2>/dev/null; true', "rm", dir], { on });
      } catch (e) { this.note = { text: `Couldn't delete: ${String(e).replace(/^Error:\s*/, "")}`, error: true }; }
      this.refresh(cx);
      cx.notify();
    });
  }

  // Paste a message into the agent's prompt and press Enter. hc holds it while the prompt has an
  // unfinished draft (up to 60 s after the last key), and a busy Claude queues it for after its
  // turn. exec rather than hc(): hc() gives up sooner than a draft can hold a send.
  send(text, cx, sent) {
    if (this.sending) return;
    const agent = agentFor(this.context?.folder);
    if (!agent) { this.note = { text: "No agent here to send to", error: true }; cx.notify(); return; }
    this.sending = agent;
    this.note = { text: `Sending to ${agent}… (held while its prompt has a draft)` };
    cx.notify();
    cx.spawn(async cx => {
      try {
        const r = await exec("hc", ["send", agent, text], { timeout: 120000 });
        if (r.code === 0) { this.note = { text: `Sent to ${agent}` }; sent?.(); }
        else this.note = { text: `Not sent: ${r.stderr.trim() || r.stdout.trim() || `hc send exited ${r.code}`}`, error: true };
      } catch (e) {
        this.note = { text: `Not sent to ${agent} within 2 minutes; check its prompt before sending again (${String(e).replace(/^Error:\s*/, "")})`, error: true };
      } finally { this.sending = null; }
      cx.notify();
    });
  }

  // Claude writes the new point's file (see the considerations skill); the panel only asks.
  add(cx) {
    const text = this.adding.value().trim();
    if (text) this.send(`[considerations/new] Let's discuss: ${text}`, cx, () => this.adding.set_value(""));
  }

  pathOf(item) { return `${this.dir()}/${item.name}`; }

  // Send the typed message about a point. Enter with nothing typed does nothing: Confirm takes a click.
  submit(item, cx) {
    const input = this.inputs.get(this.pathOf(item)), text = input?.value().trim();
    if (text) this.send(`[considerations/${item.name}] ${text}`, cx, () => input.set_value(""));
  }

  // The name the chat uses for a point: c3 for 03-remote.md (the hook's digest says so too).
  ref(item) {
    const n = parseInt(item.name, 10);
    return Number.isNaN(n) ? item.name : `c${n}`;
  }

  confirm(item, cx) {
    this.send(`Go with your recommendation for ${this.ref(item)} (${item.title}).`, cx);
  }

  // Bring the point into the main chat, where there's room to read it.
  discuss(item, cx) {
    this.send(`Let's discuss ${this.ref(item)} (${item.title}).`, cx);
  }

  toggle(item, cx) {
    const path = this.pathOf(item);
    if (!this.expanded.delete(path)) {
      // InputState can't be made during render: make it when the point first expands.
      if (!this.inputs.has(path)) {
        const input = InputState.new({ placeholder: "Message Claude about this…" });
        input.on("change", (_e, cx) => cx.notify());
        input.on("submit", (_e, cx) => { input.blur(); this.submit(item, cx); });
        this.inputs.set(path, input);
      }
      this.expanded.clear(); // one open at a time; drafts stay in this.inputs
      this.expanded.add(path);
    }
    cx.notify();
  }

  cancelAll() {
    const where = this.context?.folder?.split("/").filter(Boolean).pop() ?? "this folder";
    this.cancelling = { dir: this.dir(), names: this.items.map(i => i.name), on: this.context.on };
    const n = this.items.length;
    openOverlay({ mod: "confirm", kind: "dialog", width: 400, height: 170, props: {
      title: "Cancel considerations?",
      detail: `This deletes ${n === 1 ? "the 1 point" : `all ${n} points`} in ${where}/.claude/considerations and clears the panel.`,
      command: { name: "considerations.cancel" },
    } });
  }

  button(id, label, t, onClick, { primary = false, quiet = false, busy = false } = {}) {
    if (busy) onClick = () => {};
    return div().id(id).px(10).h(24).flex_none().flex().items_center().rounded(5).text_size(12).cursor_pointer()
      .border_1().border_color(primary ? t.solid : t.border)
      .when(primary, el => el.bg(t.solid))
      .text_color(primary ? t.solid_foreground : quiet ? t.muted : t.foreground)
      .when(busy, el => el.opacity(0.5).cursor_default())
      .hover(s => busy ? s : primary ? s.opacity(0.88) : s.bg(t.hover))
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(label);
  }

  row(item, t) {
    const path = this.pathOf(item), open = this.expanded.has(path), input = this.inputs.get(path);
    const typed = Boolean(input?.value().trim()), resolved = item.status !== "open";
    // An open point shows its number in the circle: the user names it c<number> in the chat.
    const number = parseInt(item.name, 10);
    const mark = item.status === "done" ? "✓" : item.status === "skip" ? "–" : Number.isNaN(number) ? "" : String(number);
    const markColor = item.status === "done" ? t.done : item.status === "skip" ? t.dim : t.muted;
    const id = `c-${item.name}`;
    return v_flex().id(id).flex_none().rounded(7).px(8).py(6).gap(8)
      .when(open, el => el.bg(t.raised))
      .child(h_flex().id(`${id}-head`).gap(8).items_start().cursor_pointer()
        .on_click((_e, cx) => this.toggle(item, cx))
        // The mark toggles open and done; a skipped point goes back to open.
        .child(div().id(`${id}-mark`).size(18).mt(1).flex_none().flex().items_center().justify_center().text_color(markColor).cursor_pointer()
          .when(item.status === "open", el => el.rounded_full().border_1().border_color(t.muted).text_size(11).font_semibold())
          .hover(s => s.text_color(t.foreground).border_color(t.foreground))
          .on_click((_e, cx) => { cx.stop_propagation(); this.setStatus(item, item.status === "open" ? "done" : "open", cx); })
          .child(mark))
        .child(div().flex_1().min_w(0).text_color(resolved ? t.dim : t.foreground).child(item.title))
        .when(item.status === "skip", el => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child("skip")))
        .when(!open && typed, el => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child("draft"))))
      .when(open, el => el
        .when(Boolean(item.summary), el => el.child(div().pl(24).text_size(13).text_color(t.muted)
          .child(TextView.markdown(`${id}-summary`, item.summary).selectable(true))))
        .when(Boolean(item.resolution), el => el.child(v_flex().ml(24).pl(8).gap(2).border_l(2).border_color(t.done)
          .child(div().text_size(11.5).font_semibold().text_color(t.done).child("Resolution"))
          .child(div().text_size(13).text_color(t.foreground).child(TextView.markdown(`${id}-resolution`, item.resolution).selectable(true)))))
        .when(Boolean(input), el => el.child(v_flex().pl(24).gap(6)
          .child(Input.new(input).w_full().h(28).px(8).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(13).text_color(t.foreground))
          .child(h_flex().gap(6).items_center()
            .when(item.status !== "done", el => el.child(this.button(`${id}-skip`, item.status === "skip" ? "Unskip" : "Skip", t,
              cx => this.setStatus(item, item.status === "skip" ? "open" : "skip", cx), { quiet: true })))
            .child(this.button(`${id}-discuss`, "Discuss", t, cx => this.discuss(item, cx), { quiet: true, busy: Boolean(this.sending) }))
            .child(div().flex_1())
            .when(typed, el => el.child(this.button(`${id}-send`, "Send", t, cx => this.submit(item, cx), { primary: true, busy: Boolean(this.sending) })))
            .when(!typed && item.status !== "done", el => el.child(this.button(`${id}-confirm`, "Confirm", t, cx => this.confirm(item, cx), { primary: true, busy: Boolean(this.sending) })))))));
  }

  // The popup the header's ⋯ opens. Its items ask the panel copy, which holds the state.
  renderMenu(t) {
    const item = (id, label, command) => div().id(id).h(30).px(10).flex().items_center().rounded(6).cursor_pointer()
      .hover(s => s.bg(t.hover))
      .on_click(() => { closeOverlay(props().overlay); run(command, {}); })
      .child(label);
    return v_flex().id("considerations-menu").size_full().p(4).bg(t.popover).text_color(t.foreground).text_size(13.5)
      .child(item("menu-cancel", "Cancel considerations…", "considerations.cancel-ask"));
  }

  render(cx) {
    if (props()?.menu) return this.renderMenu(theme());
    if (!checking() && JSON.stringify(location()) !== this.context?.key) this.refresh(cx);
    const t = theme(), bare = props()?.bare === true;
    const open = this.items.filter(i => i.status === "open").length;
    const where = this.context?.folder?.split("/").filter(Boolean).pop() ?? "";
    const empty = this.error ? this.error
      : !this.context?.folder ? "No folder"
      : this.absent || !this.items.length ? "No considerations here. Run /considerations in Claude to add the last list, or start one below."
      : null;
    return v_flex().id("considerations").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(14)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().child("Considerations"))
        .when(this.items.length > 0, el => el.child(div().text_size(12.5).text_color(t.dim).child(`${open} open · ${this.items.length}`)))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(12.5).text_color(t.dim).child(where))
        .when(this.items.length > 0, el => el.child(div().id("considerations-more").w(24).h(24).flex_none().flex().items_center().justify_center()
          .rounded(5).cursor_pointer().text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
          // Open below the button, right edges aligned: the default (at the pointer) covers it.
          .on_mouse_down("left", e => {
            const l = e.local_position ?? { x: 12, y: 12 };
            this.menuAt = { x: Math.max(0, e.position.x - l.x + 24 - MENU_W), y: e.position.y - l.y + 28 };
          })
          .on_click(() => openOverlay({ mod: "considerations", kind: "popup", width: MENU_W, height: 40, at: this.menuAt ?? "pointer", props: { menu: true } }))
          .child("⋯"))))
      .child(v_flex().id("considerations-list").flex_1().min_h(0).overflow_y_scrollbar().p(6).gap(2)
        .children(this.items.map(item => this.row(item, t)))
        .when(Boolean(empty) && (this.error || !this.items.length), el => el.child(div().p(8).w_full().text_size(12.5).text_color(this.error ? t.blocked : t.dim).child(empty))))
      .when(Boolean(this.context?.folder), el => el.child(v_flex().flex_none().px(12).py(8).gap(6).border_t(1).border_color(t.border)
        .child(h_flex().gap(6).items_center()
          .child(Input.new(this.adding).flex_1().min_w(0).h(28).px(8).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(13).text_color(t.foreground))
          .when(Boolean(this.adding.value().trim()), el => el.child(this.button("considerations-add", "Discuss", t, cx => this.add(cx), { primary: true, busy: Boolean(this.sending) }))))
        // Wraps, never truncates, so a whole error is readable.
        .when(Boolean(this.note?.text) || this.items.length > 0, el => el.child(div().w_full().text_size(12).text_color(this.note?.error ? t.blocked : t.dim)
          .child(this.note?.text ?? "Click a point to expand")))));
  }
}
