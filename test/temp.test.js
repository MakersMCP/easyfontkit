"use strict";

// The kit's temp.js: the folder of a run in the system's temp folder, and one in
// a folder where others may change names. The test is the same in every kit that
// has that file: a change to one is a change to all.

const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const LIB = [["skills", require("../package.json").name, "scripts", "lib"], ["src"]].map((at) => path.join(__dirname, "..", ...at, "temp.js")).find((file) => fs.existsSync(file));
const { othersRename, makeTemp, isMade, forgetTemp } = require(LIB);

const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "temp-test-")));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const posix = { skip: process.platform === "win32" ? "Windows keeps no such modes" : false };

let n = 0;
// A folder of the mode given, as TMPDIR can name one.
function place(mode) {
  const at = path.join(dir, `place-${++n}`);
  fs.mkdirSync(at);
  fs.chmodSync(at, mode);
  return at;
}

test("others may change names in a folder they may write in, unless it has the sticky bit, and in one of another user's", posix, () => {
  for (const [mode, may] of [[0o700, false], [0o755, false], [0o775, true], [0o777, true], [0o1777, false], [0o2770, true], [0o3770, false]]) assert.equal(othersRename(place(mode)), may, mode.toString(8));
  assert.equal(othersRename(path.join(dir, "not-there")), false);
  const { getuid } = process;
  const mine = place(0o700);
  process.getuid = () => getuid.call(process) + 1;
  try {
    assert.equal(othersRename(mine), getuid.call(process) !== 0);
  } finally {
    process.getuid = getuid;
  }
});

test("in a temp folder that leaves each user their own names, a run's folder is the one mkdtemp makes", posix, () => {
  const temp = place(0o1777);
  const made = makeTemp(temp, "kit-run-");
  assert.equal(path.dirname(made), temp);
  assert.match(path.basename(made), /^kit-run-[A-Za-z0-9]{6}$/);
  assert.equal(fs.statSync(made).mode & 0o777, 0o700);
  assert.equal(isMade(made), true);
  // Another folder under its name, and one it is asked to know no more.
  fs.renameSync(made, path.join(temp, "away"));
  fs.mkdirSync(made);
  assert.equal(isMade(made), false);
  fs.rmdirSync(made);
  fs.renameSync(path.join(temp, "away"), made);
  assert.equal(isMade(made), true);
  forgetTemp(made);
  assert.deepEqual([fs.readdirSync(temp), isMade(made)], [[path.basename(made)], false]);
});

test("where others may change names, it is one in that folder with a name nobody else can read, so its path leads into it or nowhere", posix, () => {
  const temp = place(0o777);
  const made = makeTemp(temp, "kit-run-");
  const outer = path.dirname(made);
  assert.equal(path.dirname(outer), temp);
  assert.match(path.basename(outer), /^kit-run-[A-Za-z0-9]{6}$/);
  assert.match(path.basename(made), /^[0-9a-f]{16}$/);
  assert.deepEqual([outer, made].map((at) => fs.statSync(at).mode & 0o777), [0o700, 0o700]);
  assert.notEqual(path.basename(makeTemp(temp, "kit-run-")), path.basename(made));
  // Something of the person's takes the name.
  fs.writeFileSync(path.join(made, "own"), "the run's");
  const away = path.join(temp, "away");
  fs.renameSync(outer, away);
  fs.mkdirSync(outer);
  fs.writeFileSync(path.join(outer, "thesis"), "the person's");
  assert.equal(isMade(made), false);
  assert.equal(fs.existsSync(path.join(made, "own")), false);
  forgetTemp(made);
  assert.deepEqual(fs.readdirSync(outer), ["thesis"]);
  assert.ok(fs.existsSync(path.join(away, path.basename(made), "own")));
});

test("the folder around it goes with it, but only while it is that folder and empty", posix, () => {
  const temp = place(0o777);
  const [one, two, three] = [1, 2, 3].map(() => makeTemp(temp, "kit-run-"));
  for (const made of [one, two, three]) fs.rmdirSync(made);
  forgetTemp(one);
  assert.equal(fs.existsSync(path.dirname(one)), false);
  // An empty folder that came in its place, and one with something in it.
  fs.renameSync(path.dirname(two), path.join(temp, "away"));
  fs.mkdirSync(path.dirname(two));
  forgetTemp(two);
  assert.ok(fs.existsSync(path.dirname(two)));
  fs.writeFileSync(path.join(path.dirname(three), "late"), "");
  forgetTemp(three);
  assert.ok(fs.existsSync(path.dirname(three)));
  // One it never made is none of its.
  assert.equal(isMade(temp), false);
  forgetTemp(temp);
  assert.ok(fs.existsSync(temp));
});

test("a folder that comes in its place as it is made is refused, and nothing is made in it", posix, () => {
  const { mkdtempSync, lstatSync } = fs;
  for (const kind of ["link", "open folder"]) {
    const temp = place(0o777);
    const other = place(0o777);
    fs.mkdtempSync = (...args) => {
      const outer = mkdtempSync(...args);
      fs.rmdirSync(outer);
      if (kind === "link") fs.symlinkSync(other, outer);
      else fs.renameSync(other, outer);
      return outer;
    };
    // A link has a mode on macOS, that of the umask it is made under.
    fs.lstatSync = (...args) => {
      const stat = lstatSync(...args);
      if (stat.isSymbolicLink()) stat.mode &= ~0o077n;
      return stat;
    };
    try {
      assert.throws(() => makeTemp(temp, "kit-run-"), /^Error: another folder came in the place of .*kit-run-[A-Za-z0-9]{6} as it was made, in a temp folder where others may do that$/);
    } finally {
      Object.assign(fs, { mkdtempSync, lstatSync });
    }
    assert.deepEqual(fs.readdirSync(kind === "link" ? other : path.join(temp, fs.readdirSync(temp)[0])), [], kind);
  }
});
