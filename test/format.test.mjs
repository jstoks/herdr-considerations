import test from "node:test";
import assert from "node:assert/strict";
import { parse, withStatus } from "../mods/considerations/points.js";

// The README's "A point's file" example.
const README_EXAMPLE = `---
title: bin/wt-setup sets TimeZone=Etc/UTC on test DBs
status: open        # open | done | skip
updated: 2026-12-05
---

<expanded summary: what it is, why it matters, the options, the recommendation>

## Resolution

<only once done: what was decided or done, with links>
`;

test("parse reads status as open unless it is open, done or skip", () => {
  for (const [status, expected] of [
    ["open", "open"],
    ["done", "done"],
    ["skip", "skip"],
    ["DONE", "done"],
    ["pending", "open"],
    ["", "open"],
  ]) {
    const item = parse("3.md", `---\ntitle: A point\nstatus: ${status}\n---\n\nBody\n`);
    assert.equal(item.status, expected, `status: ${status}`);
  }
});

test("parse ignores trailing comments after status and updated", () => {
  for (const [text, status, updated] of [
    [README_EXAMPLE, "open", "2026-12-05"],
    ["---\nstatus: done # was open\nupdated: 2026-01-02   # by Claude\n---\nx", "done", "2026-01-02"],
    ["---\nstatus: skip\t# tab before the comment\nupdated: '2026-03-04' # quoted\n---\nx", "skip", "2026-03-04"],
  ]) {
    const item = parse("1.md", text);
    assert.equal(item.status, status);
    assert.equal(item.updated, updated);
  }
});

test("parse strips quotes around a title", () => {
  for (const [line, title] of [
    [`title: "A quoted title"`, "A quoted title"],
    [`title: 'Single: quoted'`, "Single: quoted"],
    [`title:   plain title  `, "plain title"],
    [`title: "only one side`, `"only one side`],
  ]) {
    assert.equal(parse("1.md", `---\n${line}\n---\nx`).title, title);
  }
});

test("parse of a file without frontmatter takes the title from the file name and the whole text as summary", () => {
  const text = "  Just a note\n\nwith two paragraphs.\n";
  assert.deepEqual(parse("7-hand-made.md", text), {
    name: "7-hand-made.md",
    text,
    title: "7-hand-made",
    status: "open",
    updated: null,
    summary: "Just a note\n\nwith two paragraphs.",
    resolution: null,
  });
});

test("parse reads a file with CRLF line endings", () => {
  const text = README_EXAMPLE.replace(/\n/g, "\r\n");
  const item = parse("2.md", text);
  assert.equal(item.title, "bin/wt-setup sets TimeZone=Etc/UTC on test DBs");
  assert.equal(item.status, "open");
  assert.equal(item.updated, "2026-12-05");
  assert.equal(item.summary, "<expanded summary: what it is, why it matters, the options, the recommendation>");
  assert.equal(item.resolution, "<only once done: what was decided or done, with links>");
});

test("parse splits a Resolution section from the summary", () => {
  for (const [body, summary, resolution] of [
    ["Summary.\n\n## Resolution\n\nWent with option B.\n", "Summary.", "Went with option B."],
    ["Summary.\n\n## Resolution\n", "Summary.", null],
    ["Summary.\n\n## Resolution   \n\n   \n", "Summary.", null],
    ["Summary.\n\n## Resolutions\n\nnot it\n", "Summary.\n\n## Resolutions\n\nnot it", null],
    ["Summary only.\n", "Summary only.", null],
  ]) {
    const item = parse("4.md", `---\ntitle: T\nstatus: done\n---\n\n${body}`);
    assert.equal(item.summary, summary);
    assert.equal(item.resolution, resolution);
  }
});

const DAY = "2026-12-13";

test("withStatus changes only the status and updated lines", () => {
  for (const [what, text, expected] of [
    [
      "no frontmatter",
      "Just a note\n\n## Resolution\n",
      "---\nstatus: done\nupdated: 2026-12-13\n---\n\nJust a note\n\n## Resolution\n",
    ],
    [
      "frontmatter without status",
      "---\ntitle: \"Quoted: title\"\nupdated: 2026-01-01  # replaced, comment and all\nextra:  spaced   value \n---\n\nBody\n\n## Resolution\n\nDone.\n",
      "---\ntitle: \"Quoted: title\"\nupdated: 2026-12-13\nextra:  spaced   value \nstatus: done\n---\n\nBody\n\n## Resolution\n\nDone.\n",
    ],
    [
      "frontmatter without updated",
      "---\ntitle: T\nstatus: open        # open | done | skip\n# a comment line\n---\nBody without a blank line\n",
      "---\ntitle: T\nstatus: done\n# a comment line\nupdated: 2026-12-13\n---\nBody without a blank line\n",
    ],
    [
      "frontmatter with both",
      README_EXAMPLE,
      README_EXAMPLE.replace("status: open        # open | done | skip", "status: done").replace("updated: 2026-12-05", "updated: 2026-12-13"),
    ],
  ]) {
    assert.equal(withStatus(text, "done", DAY), expected, what);
  }
});

test("withStatus output parses back with the new status and date", () => {
  for (const status of ["open", "done", "skip"]) {
    const item = parse("1.md", withStatus(README_EXAMPLE, status, DAY));
    assert.equal(item.status, status);
    assert.equal(item.updated, DAY);
    assert.equal(item.title, "bin/wt-setup sets TimeZone=Etc/UTC on test DBs");
    assert.equal(item.resolution, "<only once done: what was decided or done, with links>");
  }
});

test("withStatus on a CRLF file keeps CRLF in the frontmatter too", () => {
  const text = "---\r\ntitle: T\r\nstatus: open\r\n---\r\n\r\nBody\r\n";
  assert.equal(withStatus(text, "skip", DAY), "---\r\ntitle: T\r\nstatus: skip\r\nupdated: 2026-12-13\r\n---\r\n\r\nBody\r\n");
});

test("withStatus adds CRLF frontmatter to a CRLF file without frontmatter", () => {
  assert.equal(withStatus("Note\r\n", "done", DAY), "---\r\nstatus: done\r\nupdated: 2026-12-13\r\n---\r\n\r\nNote\r\n");
});
