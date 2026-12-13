import test from "node:test";
import assert from "node:assert/strict";
import { folderSource } from "../mods/considerations/points.js";
import { fakeExec, fakeWatch, manualTimer, flag, flush } from "./fakes.mjs";

const A = { folder: "/w/a", on: null, space: "s1" };
const B = { folder: "/w/b", on: null, space: "s2" };
const dirA = "/w/a/.claude/considerations";

const point = title => `---\ntitle: ${title}\nstatus: open\n---\n\nBody\n`;
const titles = source => source.state.items.map(i => i.title);

// Reads answer from the fake disk at once; watches wait for the test.
function setup(folders = { [dirA]: { "1-a.md": point("A one") } }, { auto = true, watchFolder } = {}) {
  const fake = fakeExec({ auto, folders }), watch = fakeWatch(), timer = manualTimer(), visible = flag(true);
  const source = folderSource({ exec: fake.exec, watchFolder: watchFolder ?? watch.watchFolder, every: timer.every, visible });
  return { fake, watch, timer, visible, source };
}

// R1: the watch only makes updates faster; the poll is the guarantee.

test("a watch pending that never fires: a file changes, the poll ticks, the new items show", async () => {
  const { fake, watch, timer, source } = setup();
  source.show(A);
  await flush();
  assert.equal(watch.pending().length, 1); // as on a git-ignored folder on Linux
  fake.folders[dirA]["2-a.md"] = point("A two");
  timer.tick();
  await flush();
  assert.deepEqual(titles(source), ["A one", "A two"]);
});

test("the watch settles with paths: a read runs at once, without a tick", async () => {
  const { fake, watch, source } = setup();
  source.show(A);
  await flush();
  assert.equal(watch.pending().length, 1);
  assert.equal(watch.last().path, dirA);
  fake.folders[dirA]["2-a.md"] = point("A two");
  watch.last().fire([`${dirA}/2-a.md`]);
  await flush();
  assert.deepEqual(titles(source), ["A one", "A two"]);
});

test("the watch settles with [] (reclaimed): a read runs, and a new watch starts", async () => {
  const { fake, watch, source } = setup();
  source.show(A);
  await flush();
  const first = watch.last();
  fake.folders[dirA]["2-a.md"] = point("A two");
  first.reclaim();
  await flush();
  assert.deepEqual(titles(source), ["A one", "A two"]);
  assert.equal(watch.pending().length, 1);
  assert.notEqual(watch.last(), first);
  assert.equal(watch.last().path, dirA);
});

test("the watch rejects: no new watch, and the poll still reads", async () => {
  const { fake, watch, timer, source } = setup();
  source.show(A);
  await flush();
  watch.last().reject(new Error("too many folders"));
  await flush();
  fake.folders[dirA]["2-a.md"] = point("A two");
  timer.tick();
  await flush();
  assert.deepEqual(titles(source), ["A one", "A two"]);
  assert.equal(watch.calls.length, 1);
});

test("a remote location is never watched", async () => {
  const R = { folder: "/r/x", on: "box", space: "s3" };
  const { watch, timer, source } = setup({ "/r/x/.claude/considerations": { "1-x.md": point("X one") } });
  source.show(R);
  await flush();
  timer.tick();
  await flush();
  assert.deepEqual(titles(source), ["X one"]);
  assert.equal(watch.calls.length, 0);
});

test("an absent folder isn't watched until a read finds it", async () => {
  const { fake, watch, timer, source } = setup({});
  source.show(A);
  await flush();
  timer.tick();
  await flush();
  assert.equal(source.state.absent, true);
  assert.equal(watch.calls.length, 0);
  fake.folders[dirA] = { "1-a.md": point("A one") };
  timer.tick();
  await flush();
  assert.deepEqual(titles(source), ["A one"]);
  assert.equal(watch.pending().length, 1);
  assert.equal(watch.last().path, dirA);
});

test("a change between the read that finds the folder and its watch starting still shows at once", async () => {
  const { fake, watch, source } = setup(undefined, { auto: false });
  source.show(A);
  const first = fake.last();
  first.answer(); // finds "A one"
  fake.folders[dirA]["2-a.md"] = point("A two"); // written before the watch started
  await flush();
  assert.equal(watch.pending().length, 1);
  for (const call of fake.pending()) call.answer();
  await flush();
  assert.deepEqual(titles(source), ["A one", "A two"]);
});

test("a watch that settles while the window is hidden doesn't read; the first tick once visible does and watches again", async () => {
  const { fake, watch, timer, visible, source } = setup();
  source.show(A);
  await flush();
  const reads = fake.calls.length, first = watch.last();
  visible.set(false);
  fake.folders[dirA]["2-a.md"] = point("A two");
  first.fire([`${dirA}/2-a.md`]);
  await flush();
  assert.equal(fake.calls.length, reads, "no read while hidden");
  assert.deepEqual(titles(source), ["A one"]);
  visible.set(true);
  timer.tick();
  await flush();
  assert.deepEqual(titles(source), ["A one", "A two"]);
  assert.equal(watch.pending().length, 1);
  assert.notEqual(watch.last(), first);
});

test("a settle starts the next watch before its one read, so a write during that read isn't missed", async () => {
  const { fake, watch, source } = setup(undefined, { auto: false });
  source.show(A);
  fake.last().answer();
  await flush();
  for (const call of fake.pending()) call.answer(); // the read after the first watch starts
  await flush();
  const reads = fake.calls.length, first = watch.last();
  fake.folders[dirA]["2-a.md"] = point("A two");
  first.fire([`${dirA}/2-a.md`]);
  await flush();
  assert.equal(fake.pending().length, 1, "one read");
  assert.equal(watch.pending().length, 1, "watching again before that read returns");
  assert.notEqual(watch.last(), first);
  fake.last().answer();
  await flush();
  assert.equal(fake.calls.length, reads + 1, "one read per settle");
  assert.deepEqual(titles(source), ["A one", "A two"]);
});

test("the folder is deleted, the next watch rejects, the folder comes back: it is watched again", async () => {
  const { fake, watch, timer, source } = setup();
  source.show(A);
  await flush();
  delete fake.folders[dirA];
  watch.last().fire([dirA]);
  await flush();
  for (const call of watch.pending()) call.reject(new Error("no such folder")); // started on that settle
  await flush();
  assert.equal(source.state.absent, true);
  fake.folders[dirA] = { "1-a.md": point("A again") };
  timer.tick();
  await flush();
  assert.deepEqual(titles(source), ["A again"]);
  assert.equal(watch.pending().length, 1);
  assert.equal(watch.last().path, dirA);
});

test("a read that finds the folder while the window is hidden reads no more; the first tick once visible does", async () => {
  const { fake, watch, timer, visible, source } = setup(undefined, { auto: false });
  source.show(A);
  visible.set(false);
  fake.folders[dirA]["2-a.md"] = point("A two");
  fake.last().output({ "1-a.md": point("A one") }); // read before 2-a.md was written
  await flush();
  assert.equal(fake.calls.length, 1, "no read while hidden");
  visible.set(true);
  timer.tick();
  for (const call of fake.pending()) call.answer();
  await flush();
  assert.deepEqual(titles(source), ["A one", "A two"]);
  assert.equal(watch.pending().length, 1);
});

test("watchFolder throwing is treated as a rejected watch: items shown, the poll still reads", async () => {
  const unhandled = [];
  const onUnhandled = e => unhandled.push(e);
  process.on("unhandledRejection", onUnhandled);
  try {
    let tries = 0;
    const { fake, timer, source } = setup(undefined, { watchFolder: () => { tries++; throw new Error("too many folders"); } });
    source.show(A);
    await flush();
    assert.deepEqual(titles(source), ["A one"]);
    fake.folders[dirA]["2-a.md"] = point("A two");
    timer.tick();
    await flush();
    assert.deepEqual(titles(source), ["A one", "A two"]);
    assert.equal(tries, 1, "not tried again for this location");
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

// R2: a watch for a folder the panel has left changes nothing.

test("show(B) cancels A's pending watch, and A's watch settling later changes nothing", async () => {
  const dirB = "/w/b/.claude/considerations";
  const { fake, watch, source } = setup({ [dirA]: { "1-a.md": point("A one") }, [dirB]: { "1-b.md": point("B one") } });
  source.show(A);
  await flush();
  const watchA = watch.last();
  const reads = fake.calls.length, watches = watch.calls.length;
  source.show(B); // cancelling settles A's watch with [], as Herdr's does
  await flush();
  assert.equal(watchA.cancelled, true);
  assert.deepEqual([...new Set(fake.calls.slice(reads).map(c => c.dir))], [dirB], "no read of A");
  assert.deepEqual(watch.calls.slice(watches).map(c => c.path), [dirB], "A not watched again");
  assert.deepEqual(titles(source), ["B one"]);
});

test("stop() cancels the pending watch and the timer", async () => {
  const { fake, watch, timer, source } = setup();
  source.show(A);
  await flush();
  const reads = fake.calls.length;
  source.stop();
  await flush();
  assert.equal(watch.last().cancelled, true);
  assert.equal(timer.running.length, 0);
  assert.equal(fake.calls.length, reads);
  assert.equal(watch.calls.length, 1);
});
