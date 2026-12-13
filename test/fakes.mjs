// Fakes for Herdr's functions, shared by the folder source tests.
// Not a test file: `node --test test/` only runs *.test.mjs.

// A point folder's stdout as the read command prints it: name NUL text NUL ...
export function readOutput(files) {
  return Object.entries(files).map(([name, text]) => `${name}\0${text}\0`).join("");
}

// A fake `exec`. Every call stays pending until the test settles it:
//   call.output(files)    exit 0 with those files ({ name: text })
//   call.absent()         exit 3, the folder is absent
//   call.fail(stderr, code = 1)
//   call.reject(error)    exec itself rejects (can't start, unreachable)
//   call.timeOut()        exec rejects as Herdr's does when options.timeout runs out
//   call.answer()         settle from `folders`: output if folders[dir] is set, else absent
//   (nothing)             never settles
// `folders` maps a point dir to its files; tests change it to change the "disk".
// With `auto`, every call answers from `folders` as soon as it is made.
export function fakeExec({ folders = {}, auto = false } = {}) {
  const calls = [];
  const exec = (command, args = [], options = {}) => new Promise((resolve, reject) => {
    const call = {
      command, args, options, dir: args[3], on: options.on ?? null, settled: false,
      resolve(result) { if (!call.settled) { call.settled = true; resolve(result); } },
      reject(error) { if (!call.settled) { call.settled = true; reject(error); } },
      output(files) { call.resolve({ code: 0, stdout: readOutput(files), stderr: "" }); },
      absent() { call.resolve({ code: 3, stdout: "", stderr: "" }); },
      fail(stderr, code = 1) { call.resolve({ code, stdout: "", stderr }); },
      // Herdr doesn't document the message; its binary has "timed out after ".
      timeOut() { call.reject(new Error(`timed out after ${options.timeout ?? 30000} ms`)); },
      answer() { const files = folders[call.dir]; files ? call.output(files) : call.absent(); },
    };
    calls.push(call);
    if (auto) call.answer();
  });
  return {
    exec, calls, folders,
    pending() { return calls.filter(c => !c.settled); },
    last() { return calls[calls.length - 1]; },
  };
}

// A manual repeating timer: `every(ms, fn)` as Herdr's cx.timer.every, ticked by the test.
export function manualTimer() {
  const timers = [];
  return {
    every(ms, fn) {
      const t = { ms, fn, cancelled: false };
      timers.push(t);
      return { cancel() { t.cancelled = true; } };
    },
    tick() { for (const t of timers) if (!t.cancelled) t.fn(); },
    get running() { return timers.filter(t => !t.cancelled); },
  };
}

// A visible() check whose answer the test sets: visible.set(false).
export function flag(value = true) {
  const f = () => value;
  f.set = v => { value = v; };
  return f;
}

// Let settled promises and the reads they start run to completion.
export async function flush() {
  for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r));
}

// A fake `watchFolder`. Each call returns a promise with cancel(), as Herdr's FolderWatch,
// and stays pending until the test settles it:
//   call.fire(paths)   resolves with those paths, a change was seen
//   call.reclaim()     resolves with [], as when Herdr reclaims an idle watch
//   call.reject(error) the watch failed (too many folders, too big a tree)
//   (nothing)          never settles, as on a git-ignored folder on Linux
// cancel() resolves with [] like Herdr's, and sets call.cancelled.
export function fakeWatch() {
  const calls = [];
  const watchFolder = path => {
    const call = { path, settled: false, cancelled: false };
    const promise = new Promise((resolve, reject) => {
      call.fire = paths => { if (!call.settled) { call.settled = true; resolve(paths); } };
      call.reject = error => { if (!call.settled) { call.settled = true; reject(error); } };
    });
    call.reclaim = () => call.fire([]);
    promise.cancel = () => { if (!call.settled) call.cancelled = true; call.fire([]); };
    calls.push(call);
    return promise;
  };
  return {
    watchFolder, calls,
    pending() { return calls.filter(c => !c.settled); },
    last() { return calls[calls.length - 1]; },
  };
}
