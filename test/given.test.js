"use strict";

// The kit's given.js on real files. The test is the same in every kit that has
// given.js, as that file is: a change to one is a change to all.

const { test, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const LIB = [["skills", require("../package.json").name, "scripts", "lib"], ["src"]].map((at) => path.join(__dirname, "..", ...at, "given.js")).find((file) => fs.existsSync(file));
const { ofFile, keepGiven, changedGiven, homeOf, forgetGiven } = require(LIB);

const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "given-test-")));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
beforeEach(forgetGiven);

const posix = { skip: process.platform === "win32" ? "Windows has no named pipe in a folder, and lets few users make a link" : false };

const OTHER = "another file came in its place while the run worked";
const WRITTEN = "it changed while the run worked. Run it again once nothing writes to it";

let made = 0;
// A new folder with take.wav in it, whose time is a while ago, so that a write
// now gives it another one on every disk.
function place(text = "the take") {
  const at = path.join(dir, `place-${++made}`);
  fs.mkdirSync(at);
  const file = path.join(at, "take.wav");
  fs.writeFileSync(file, text);
  fs.utimesSync(file, 1700000000, 1700000000);
  return { at, file };
}

test("a file is read from the descriptor it was opened as, and a name that has something else gives null at once", posix, () => {
  const { at, file } = place();
  const text = (fd, stat) => {
    const bytes = Buffer.alloc(stat.size);
    fs.readSync(fd, bytes, 0, bytes.length, 0);
    return bytes.toString();
  };
  assert.equal(ofFile(file, text), "the take");
  assert.equal(ofFile(at, text), null);
  // A named pipe that nothing writes to: an open that waits never comes back,
  // so it is tried in a process of its own.
  const pipe = path.join(at, "pipe");
  assert.equal(spawnSync("mkfifo", [pipe]).status, 0);
  const tried = spawnSync(process.execPath, ["-e", `process.stdout.write(String(require(${JSON.stringify(LIB)}).ofFile(process.argv[1], () => "read")))`, pipe], { encoding: "utf8", timeout: 20000 });
  assert.equal(tried.signal, null, "it waited for a writer");
  assert.equal(tried.stdout, "null");
  // A link is followed unless it is asked not to be, and what is not there is
  // told of in the system's error.
  fs.symlinkSync("take.wav", path.join(at, "link.wav"));
  assert.equal(ofFile(path.join(at, "link.wav"), text), "the take");
  assert.throws(() => ofFile(path.join(at, "link.wav"), text, { follow: false }), { code: "ELOOP" });
  assert.throws(() => ofFile(path.join(at, "none.wav"), text), { code: "ENOENT" });
});

test("the descriptor is closed whatever the read does", () => {
  const { file } = place();
  let open = null;
  assert.throws(() => ofFile(file, (fd) => {
    open = fd;
    throw new Error("the read's own");
  }), /the read's own/);
  assert.throws(() => fs.fstatSync(open), { code: "EBADF" });
});

test("a given file that stays as it was is the same at every look, by whichever name of its path, read, linked or given other rights too", () => {
  const { at, file } = place();
  assert.equal(changedGiven(), null);
  for (const name of [file, path.join(at, "..", path.basename(at), "take.wav"), path.relative(process.cwd(), file)]) assert.equal(keepGiven(name), null);
  fs.readFileSync(file);
  fs.chmodSync(file, 0o400);
  fs.linkSync(file, path.join(at, "again.wav"));
  assert.equal(keepGiven(file), null);
  assert.equal(changedGiven(), null);
  fs.chmodSync(file, 0o600);
});

test("a given file written over in place is told of at the next look and at the last, as given and as what happened, at the same size and with its time put back to the second too", () => {
  for (const write of [
    (file) => fs.writeFileSync(file, "another take"),
    (file) => fs.writeFileSync(file, "the talk"),
    (file) => fs.appendFileSync(file, "."),
    (file) => fs.truncateSync(file, 3),
    (file) => {
      fs.writeFileSync(file, "the talk");
      fs.utimesSync(file, 1700000000, 1700000000.5);
    },
  ]) {
    forgetGiven();
    const { at, file } = place();
    const still = path.join(at, "music.mp3");
    fs.writeFileSync(still, "music");
    const name = path.relative(process.cwd(), file);
    assert.equal(keepGiven(still), null);
    assert.equal(keepGiven(name), null);
    write(file);
    assert.equal(keepGiven(file), WRITTEN);
    assert.deepEqual(changedGiven(), { file: name, why: WRITTEN });
    // It stays told: what the run read before is of the file that was.
    assert.equal(keepGiven(file), WRITTEN);
    assert.equal(keepGiven(still), null);
  }
});

test("another file at a given file's name is told of, of the same size and time too, and one that is gone is left to the read that follows", () => {
  const { at, file } = place();
  assert.equal(keepGiven(file), null);
  const next = path.join(at, "next.wav");
  fs.writeFileSync(next, "the talk");
  fs.utimesSync(next, 1700000000, 1700000000);
  fs.renameSync(file, path.join(at, "away.wav"));
  assert.equal(keepGiven(file), null);
  assert.equal(changedGiven(), null);
  fs.renameSync(next, file);
  assert.equal(keepGiven(file), OTHER);
  assert.deepEqual(changedGiven(), { file, why: OTHER });
  fs.renameSync(path.join(at, "away.wav"), file);
  assert.equal(keepGiven(file), null);
});

test("a link a file was given by is held to the file it led to", posix, () => {
  const { at, file } = place();
  const other = path.join(at, "other.wav");
  fs.copyFileSync(file, other);
  const link = path.join(at, "link.wav");
  fs.symlinkSync("take.wav", link);
  assert.equal(keepGiven(link), null);
  fs.rmSync(link);
  fs.symlinkSync("other.wav", link);
  assert.equal(keepGiven(link), OTHER);
});

test("on a disk that numbers a file anew at each look, or not at all, its size and its time tell", () => {
  const { statSync } = fs;
  let n = 1000n;
  try {
    for (const ino of [() => n++, () => 0n]) {
      forgetGiven();
      fs.statSync = (...asked) => Object.assign(statSync(...asked), { ino: ino() });
      const { file } = place();
      assert.equal(keepGiven(file), null);
      assert.equal(keepGiven(file), null);
      fs.writeFileSync(file, "another take");
      assert.equal(keepGiven(file), WRITTEN);
    }
  } finally {
    fs.statSync = statSync;
  }
});

test("the folder a given file was in is kept from the first look at it, and a pipe or a folder given is not kept", () => {
  const { at, file } = place();
  assert.equal(homeOf(file), null);
  keepGiven(file);
  assert.equal(homeOf(file).ino, fs.statSync(at, { bigint: true }).ino);
  fs.renameSync(at, `${at}-away`);
  fs.mkdirSync(at);
  assert.equal(homeOf(path.join(at, "take.wav")).ino, fs.statSync(`${at}-away`, { bigint: true }).ino);
  keepGiven(at);
  assert.equal(homeOf(at), null);
  assert.equal(keepGiven(path.join(at, "none.wav")), null);
  assert.equal(changedGiven(), null);
  forgetGiven();
  assert.equal(homeOf(file), null);
});
