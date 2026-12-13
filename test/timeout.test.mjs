import test from "node:test";
import assert from "node:assert/strict";
import { folderSource } from "../mods/considerations/points.js";
import { fakeExec, manualTimer, flush } from "./fakes.mjs";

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
  ["is rejected by exec", c => c.reject(new Error("machine box is unreachable")), "Error: machine box is unreachable"],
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

test("a timed-out read no longer blocks the next one for the same folder, and can't apply later", async () => {
  const { fake, timer, source } = await shown();
  timer.tick();
  const late = fake.last();
  late.timeOut();
  await flush();
  timer.tick();
  assert.equal(fake.calls.length, 3, "the next poll reads again");
  const next = fake.last();
  late.output({ "9.md": point("Late") }); // exec settles once: this is ignored
  next.output({ "1.md": point("One"), "2.md": point("Two") });
  await flush();
  assert.deepEqual(titles(source), ["One", "Two"]);
  assert.equal(source.state.error, null);
});
