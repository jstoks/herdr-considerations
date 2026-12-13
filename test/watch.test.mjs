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
function setup(folders = { [dirA]: { "1-a.md": point("A one") } }) {
  const fake = fakeExec({ auto: true, folders }), watch = fakeWatch(), timer = manualTimer();
  const source = folderSource({ exec: fake.exec, watchFolder: watch.watchFolder, every: timer.every, visible: flag(true) });
  return { fake, watch, timer, source };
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

// R2: a watch for a folder the panel has left changes nothing.

test("show(B) cancels A's pending watch, and A's watch settling later changes nothing", async () => {
  const dirB = "/w/b/.claude/considerations";
  const { fake, watch, source } = setup({ [dirA]: { "1-a.md": point("A one") }, [dirB]: { "1-b.md": point("B one") } });
  source.show(A);
  await flush();
  const watchA = watch.last();
  source.show(B);
  await flush();
  assert.equal(watchA.cancelled, true);
  const reads = fake.calls.length, watches = watch.calls.length;
  watchA.fire([`${dirA}/2-a.md`]); // no-op once cancelled, as Herdr's
  await flush();
  assert.equal(fake.calls.length, reads);
  assert.equal(watch.calls.length, watches);
  assert.equal(watch.last().path, dirB);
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
