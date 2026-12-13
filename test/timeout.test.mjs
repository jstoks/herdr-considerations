import test from "node:test";
import assert from "node:assert/strict";
import { folderSource } from "../mods/considerations/points.js";
import { fakeExec, manualTimer, flag, flush } from "./fakes.mjs";

const A = { folder: "/w/a", on: null, space: "s1" };
const R = { folder: "/r/x", on: "box", space: "s3" };

const point = title => `---\ntitle: ${title}\nstatus: open\n---\n\nBody\n`;
const titles = source => source.state.items.map(i => i.title);

// A source showing `location` with "One" already read.
async function shown(location = A, options = {}) {
  const fake = fakeExec(), timer = manualTimer();
  const source = folderSource({ exec: fake.exec, every: timer.every, ...options });
  source.show(location);
  fake.last().output({ "1.md": point("One") });
  await flush();
  assert.deepEqual(titles(source), ["One"]);
  return { fake, timer, source };
}

// R3: a read that takes too long is abandoned; the panel keeps its points and says why.

test("reads pass exec a 5000 ms timeout by default, or the readTimeout given", async () => {
  assert.equal((await shown()).fake.last().options.timeout, 5000);
  assert.equal((await shown(A, { readTimeout: 800 })).fake.last().options.timeout, 800);
});

for (const [where, location] of [["local", A], ["remote", R]]) {
  test(`a ${where} read times out with items shown: items kept, error says the read timed out`, async () => {
    const { fake, timer, source } = await shown(location);
    timer.tick();
    fake.last().timeOut();
    await flush();
    assert.deepEqual(titles(source), ["One"]);
    assert.equal(source.state.error, "Read timed out");
  });
}

test("after a timed-out read, the next poll's read succeeds: error cleared, new items shown", async () => {
  const { fake, timer, source } = await shown();
  timer.tick();
  fake.last().timeOut();
  await flush();
  timer.tick();
  fake.last().output({ "1.md": point("One"), "2.md": point("Two") });
  await flush();
  assert.equal(source.state.error, null);
  assert.deepEqual(titles(source), ["One", "Two"]);
});

for (const [name, settle, error] of [
  ["exits non-zero with stderr", c => c.fail("cat: 1.md: Permission denied\n", 1), "cat: 1.md: Permission denied"],
  ["exits non-zero with no stderr", c => c.fail("", 2), "exit 2"],
  ["is rejected by exec", c => c.reject(new Error("machine box is unreachable")), "machine box is unreachable"],
]) {
  test(`a read that ${name}: items kept, error says why`, async () => {
    const { fake, timer, source } = await shown();
    timer.tick();
    settle(fake.last());
    await flush();
    assert.deepEqual(titles(source), ["One"]);
    assert.equal(source.state.error, error);
  });
}

test("a timed-out read no longer blocks the next one for the same folder", async () => {
  const { fake, timer, source } = await shown();
  timer.tick();
  fake.last().timeOut();
  await flush();
  timer.tick();
  assert.equal(fake.pending().length, 1, "the next poll reads again");
  fake.last().output({ "1.md": point("One"), "2.md": point("Two") });
  await flush();
  assert.deepEqual(titles(source), ["One", "Two"]);
  assert.equal(source.state.error, null);
});

// Herdr may not honour exec's timeout (say, on another machine): the poll is the backstop.
// With the defaults (2000 ms poll, 5000 ms timeout) the fourth tick after a read starts is the
// first one sure to come more than 5000 ms after it.

for (const [where, location] of [["local", A], ["remote", R]]) {
  test(`a ${where} read exec never settles: abandoned once the timeout has surely passed, items kept, read again`, async () => {
    const { fake, timer, source } = await shown(location);
    timer.tick(); // starts a read that never settles
    const hung = fake.last();
    for (let i = 0; i < 3; i++) timer.tick();
    await flush();
    assert.equal(source.state.error, null, "not before 5000 ms can have passed");
    assert.equal(fake.pending().length, 1);
    timer.tick();
    await flush();
    assert.equal(source.state.error, "Read timed out");
    assert.deepEqual(titles(source), ["One"]);
    const next = fake.last();
    assert.notEqual(next, hung);
    assert.equal(next.settled, false, "the tick reads again");
    next.output({ "1.md": point("One"), "2.md": point("Two") });
    await flush();
    assert.equal(source.state.error, null);
    assert.deepEqual(titles(source), ["One", "Two"]);
  });
}

test("an abandoned read's late result is dropped and doesn't let a second read run beside the next", async () => {
  const { fake, timer, source } = await shown();
  timer.tick();
  const hung = fake.last();
  for (let i = 0; i < 4; i++) timer.tick();
  await flush();
  const next = fake.last();
  hung.output({ "1.md": point("Stale") });
  await flush();
  assert.deepEqual(titles(source), ["One"]);
  assert.equal(source.state.error, "Read timed out");
  source.refresh();
  assert.deepEqual(fake.pending(), [next], "one read in flight");
  next.output({ "1.md": point("One") });
  await flush();
  assert.equal(source.state.error, null);
});

test("ticks while the window is hidden still count towards abandoning a read", async () => {
  const visible = flag(true);
  const { fake, timer, source } = await shown(A, { visible });
  source.refresh();
  visible.set(false);
  for (let i = 0; i < 4; i++) timer.tick();
  await flush();
  assert.equal(source.state.error, "Read timed out");
  assert.equal(fake.pending().length, 1, "no new read while hidden");
  visible.set(true);
  timer.tick();
  assert.equal(fake.pending().length, 2, "the first tick once visible reads");
});

test("an exec that never settles: beside it just one more read starts, and the panel keeps saying the read timed out", async () => {
  const { fake, timer, source } = await shown(R);
  timer.tick(); // starts a read that never settles
  const hung = fake.last();
  for (let i = 0; i < 4; i++) timer.tick(); // abandoned; the tick reads again, and that hangs too
  assert.equal(fake.pending().length, 2);
  for (let i = 0; i < 40; i++) timer.tick();
  await flush();
  assert.equal(fake.pending().length, 2, "no more reads pile up");
  assert.equal(source.state.error, "Read timed out");
  assert.deepEqual(titles(source), ["One"]);
  hung.timeOut();
  await flush();
  timer.tick();
  assert.equal(fake.pending().length, 2, "once one settles, the next tick reads");
  fake.last().output({ "1.md": point("One"), "2.md": point("Two") });
  await flush();
  assert.equal(source.state.error, null);
  assert.deepEqual(titles(source), ["One", "Two"]);
});
