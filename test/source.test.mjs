import test from "node:test";
import assert from "node:assert/strict";
import { folderSource } from "../mods/considerations/points.js";
import { fakeExec, manualTimer, flag, flush } from "./fakes.mjs";

const A = { folder: "/w/a", on: null, space: "s1" };
const B = { folder: "/w/b", on: null, space: "s2" };
const dirA = "/w/a/.claude/considerations", dirB = "/w/b/.claude/considerations";

const point = title => `---\ntitle: ${title}\nstatus: open\n---\n\nBody\n`;
const titles = source => source.state.items.map(i => i.title);

function setup(options = {}) {
  const fake = fakeExec(options), timer = manualTimer(), visible = flag(true);
  let changes = 0;
  const source = folderSource({ exec: fake.exec, every: timer.every, visible, onChange: () => { changes++; } });
  return { fake, timer, visible, source, changes: () => changes };
}

// R2: only the newest read for the folder still shown updates the panel.

test("a read for A that finishes after show(B) is dropped, and B's items show", async () => {
  const { fake, source } = setup();
  source.show(A);
  const readA = fake.last();
  source.show(B);
  const readB = fake.last();
  assert.equal(readB.dir, dirB);
  readB.output({ "1-b.md": point("B one") });
  await flush();
  readA.output({ "1-a.md": point("A one") });
  await flush();
  assert.equal(source.state.folder, "/w/b");
  assert.deepEqual(titles(source), ["B one"]);
});

test("a read for A that never returns doesn't block B", async () => {
  const { fake, source } = setup();
  source.show(A); // left pending for ever
  source.show(B);
  assert.equal(fake.last().dir, dirB);
  fake.last().output({ "1-b.md": point("B one") });
  await flush();
  assert.deepEqual(titles(source), ["B one"]);
  // and later reads of B aren't held up either
  source.refresh();
  assert.equal(fake.pending().filter(c => c.dir === dirB).length, 1);
  fake.last().output({ "1-b.md": point("B one"), "2-b.md": point("B two") });
  await flush();
  assert.deepEqual(titles(source), ["B one", "B two"]);
});

test("show(A), show(B), show(A) quickly ends on A's newest read only", async () => {
  const { fake, source } = setup();
  source.show(A);
  const firstA = fake.last();
  source.show(B);
  const readB = fake.last();
  source.show(A);
  const newestA = fake.last();
  assert.notEqual(newestA, firstA);
  assert.equal(newestA.dir, dirA);
  newestA.output({ "1-a.md": point("A newest") });
  await flush();
  firstA.output({ "1-a.md": point("A old") });
  readB.output({ "1-b.md": point("B one") });
  await flush();
  assert.equal(source.state.folder, "/w/a");
  assert.deepEqual(titles(source), ["A newest"]);
});

test("two refresh() calls during one read cause exactly one more read after it", async () => {
  const { fake, source } = setup();
  source.show(A);
  source.refresh();
  source.refresh();
  assert.equal(fake.calls.length, 1, "one read in flight");
  fake.last().output({ "1-a.md": point("A one") });
  await flush();
  assert.equal(fake.calls.length, 2, "one more read after it");
  fake.last().output({ "1-a.md": point("A one"), "2-a.md": point("A two") });
  await flush();
  assert.equal(fake.calls.length, 2);
  assert.deepEqual(titles(source), ["A one", "A two"]);
});

test("show() with the location already shown starts no read", () => {
  const { fake, source } = setup();
  source.show(A);
  source.show({ ...A });
  assert.equal(fake.calls.length, 1);
});

test("a read still running at its second tick reads once more after it, so a change made meanwhile shows", async () => {
  const { fake, timer, source } = setup();
  source.show(A);
  const first = fake.last();
  timer.tick();
  timer.tick();
  assert.equal(fake.pending().length, 1, "one read in flight");
  first.output({ "1-a.md": point("A one") }); // read just before 2-a.md was written
  await flush();
  assert.equal(fake.pending().length, 1, "the tick's read runs after it");
  fake.last().output({ "1-a.md": point("A one"), "2-a.md": point("A two") });
  await flush();
  assert.deepEqual(titles(source), ["A one", "A two"]);
});

test("a tick during a read that started since the previous tick queues nothing: the next tick reads", async () => {
  const { fake, timer, source } = setup();
  source.show(A);
  timer.tick();
  fake.last().output({ "1-a.md": point("A one") });
  await flush();
  assert.equal(fake.calls.length, 1, "a slow read isn't chased");
  timer.tick();
  assert.equal(fake.pending().length, 1, "the next tick reads");
  fake.last().output({ "1-a.md": point("A one"), "2-a.md": point("A two") });
  await flush();
  assert.deepEqual(titles(source), ["A one", "A two"]);
});

test("a read queued during a read doesn't start if the window is hidden when it ends; the next tick once visible reads", async () => {
  const { fake, timer, visible, source } = setup();
  source.show(A);
  source.refresh();
  visible.set(false);
  fake.last().output({ "1-a.md": point("A one") });
  await flush();
  assert.equal(fake.calls.length, 1, "no read while hidden");
  visible.set(true);
  timer.tick();
  assert.equal(fake.pending().length, 1, "the first tick once visible reads");
  fake.last().output({ "1-a.md": point("A one"), "2-a.md": point("A two") });
  await flush();
  assert.deepEqual(titles(source), ["A one", "A two"]);
});

// R1: the poll keeps the shown folder no more than one interval out of date.

test("the poll ticks every 2000 ms by default", () => {
  const { timer } = setup();
  assert.deepEqual(timer.running.map(t => t.ms), [2000]);
});

test("a file changes, then the poll ticks: the new items show", async () => {
  const { fake, timer, source } = setup({ auto: true, folders: { [dirA]: { "1-a.md": point("A one") } } });
  source.show(A);
  await flush();
  assert.deepEqual(titles(source), ["A one"]);
  fake.folders[dirA]["1-a.md"] = point("A one, edited");
  timer.tick();
  await flush();
  assert.deepEqual(titles(source), ["A one, edited"]);
});

test("the folder is absent, then created, then the poll ticks: its items show", async () => {
  const { fake, timer, source } = setup({ auto: true });
  source.show(A);
  await flush();
  assert.equal(source.state.absent, true);
  fake.folders[dirA] = { "1-a.md": point("A one") };
  timer.tick();
  await flush();
  assert.equal(source.state.absent, false);
  assert.deepEqual(titles(source), ["A one"]);
});

test("the folder is deleted, then the poll ticks: absent with no items", async () => {
  const { fake, timer, source } = setup({ auto: true, folders: { [dirA]: { "1-a.md": point("A one") } } });
  source.show(A);
  await flush();
  delete fake.folders[dirA];
  timer.tick();
  await flush();
  assert.equal(source.state.absent, true);
  assert.deepEqual(source.state.items, []);
});

test("while visible() is false ticks don't read, and the next tick once it is true does", async () => {
  const { fake, timer, visible, source } = setup({ auto: true, folders: { [dirA]: { "1-a.md": point("A one") } } });
  source.show(A);
  await flush();
  const before = fake.calls.length;
  visible.set(false);
  fake.folders[dirA]["2-a.md"] = point("A two");
  timer.tick();
  timer.tick();
  await flush();
  assert.equal(fake.calls.length, before);
  assert.deepEqual(titles(source), ["A one"]);
  visible.set(true);
  timer.tick();
  await flush();
  assert.deepEqual(titles(source), ["A one", "A two"]);
});

test("a remote location is polled the same way, on its machine", async () => {
  const R = { folder: "/r/x", on: "box", space: "s3" }, dirR = "/r/x/.claude/considerations";
  const { fake, timer, source } = setup({ auto: true, folders: { [dirR]: { "1-x.md": point("X one") } } });
  source.show(R);
  await flush();
  assert.deepEqual(titles(source), ["X one"]);
  fake.folders[dirR]["2-x.md"] = point("X two");
  timer.tick();
  await flush();
  assert.deepEqual(titles(source), ["X one", "X two"]);
  assert.ok(fake.calls.every(c => c.on === "box"));
  assert.equal(source.state.on, "box");
});

test("a read that ends calls onChange; stop() ends the poll", async () => {
  const { fake, timer, source, changes } = setup({ auto: true, folders: { [dirA]: { "1-a.md": point("A one") } } });
  source.show(A);
  await flush();
  assert.ok(changes() > 0);
  source.stop();
  const before = fake.calls.length;
  timer.tick();
  source.refresh();
  await flush();
  assert.equal(fake.calls.length, before);
  assert.equal(timer.running.length, 0);
});

test("show() of a location with no folder clears the panel and calls onChange", () => {
  const { fake, source, changes } = setup();
  source.show(A);
  const before = changes();
  source.show({ folder: null, on: null, space: "s9" });
  assert.equal(source.state.folder, null);
  assert.deepEqual(source.state.items, []);
  assert.equal(fake.calls.length, 1);
  assert.equal(changes(), before + 1);
});
