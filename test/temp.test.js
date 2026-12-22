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
const { othersRename, makeTemp, isMade, isOurs, forgetTemp } = require(LIB);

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

test("where others may change names, it is a folder in one that only this user may list, under a name made by chance, so its path leads into it or nowhere", posix, () => {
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

test("a folder that a program the run started made again at its name is the run's to remove, but none that another folder's name or a link leads to", posix, () => {
  // The person's folder in a temp folder that leaves each user their own names,
  // where a name that led there, or a link to it, had it taken away.
  const theirs = place(0o1777);
  for (const mode of [0o1777, 0o700, 0o777]) {
    const parent = place(0o755);
    const temp = path.join(parent, "temp");
    fs.mkdirSync(temp);
    fs.chmodSync(temp, mode);
    const said = mode.toString(8);
    const made = makeTemp(temp, "kit-run-");
    const name = path.basename(made);
    assert.equal(isOurs(made), true, said);
    // Made again once it was gone, by a number it did not have.
    fs.renameSync(made, path.join(path.dirname(made), "first"));
    assert.equal(isOurs(made), true, said);
    fs.mkdirSync(made);
    assert.deepEqual([isMade(made), isOurs(made)], [false, true], said);
    fs.mkdirSync(path.join(theirs, name));
    // The folder it is in goes, and a link leads to theirs, or theirs has its name.
    const room = path.dirname(made);
    fs.renameSync(room, path.join(parent, "away"));
    fs.symlinkSync(theirs, room);
    assert.ok(fs.existsSync(made));
    assert.equal(isOurs(made), false, said);
    fs.unlinkSync(room);
    fs.renameSync(theirs, room);
    assert.equal(isOurs(made), false, said);
    fs.renameSync(room, theirs);
    // A link to the folder it is in still leads to the run's own.
    fs.symlinkSync(path.join(parent, "away"), room);
    assert.equal(isOurs(made), true, said);
    // Where others may change names in the folder it is in by now, only itself.
    fs.chmodSync(path.join(parent, "away"), 0o777);
    assert.equal(isOurs(made), false, said);
    fs.rmdirSync(made);
    fs.renameSync(path.join(room, "first"), made);
    assert.equal(isOurs(made), true, said);
    forgetTemp(made);
    assert.equal(isOurs(made), false, said);
  }
  assert.equal(isOurs(theirs), false);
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

// lstat as `change` has it, for the folders below `at`.
function withLooks(at, change, fn) {
  const { lstatSync } = fs;
  fs.lstatSync = (file, options) => {
    const stat = lstatSync(file, options);
    if (stat && String(file).startsWith(at + path.sep) && stat.isDirectory()) change(stat, String(file));
    return stat;
  };
  try {
    return fn();
  } finally {
    fs.lstatSync = lstatSync;
  }
}

test("a disk that gives every folder one mode, and may give all one user, has a folder made there all the same", posix, () => {
  // As ntfs-3g and vfat are mounted: 0777 and the user of the mount.
  for (const uid of [BigInt(process.getuid()), 0n, 1234n]) {
    const temp = place(0o777);
    withLooks(temp, (stat) => {
      stat.mode |= 0o777n;
      stat.uid = uid;
    }, () => {
      const made = makeTemp(temp, "kit-run-");
      assert.match(path.relative(temp, made), /^kit-run-[A-Za-z0-9]{6}\/[0-9a-f]{16}$/);
      assert.equal(isMade(made), true);
      fs.rmdirSync(made);
      forgetTemp(made);
      assert.deepEqual(fs.readdirSync(temp), []);
    });
  }
});

test("another user's folder that came in its place is refused, whether it takes one of this user's or not, and nothing is left in it", posix, () => {
  const { mkdirSync } = fs;
  // An access list may let this user into one that its mode shuts, on a Mac.
  for (const [takes, mode] of [[true, 0o777n], [true, 0n], [false, 0o777n]]) {
    const temp = place(0o777);
    if (!takes) {
      fs.mkdirSync = (at, options) => {
        if (/[0-9a-f]{16}$/.test(at)) throw Object.assign(new Error("EACCES: permission denied, mkdir"), { code: "EACCES" });
        return mkdirSync(at, options);
      };
    }
    try {
      withLooks(temp, (stat, at) => {
        if (path.dirname(at) === temp) Object.assign(stat, { uid: stat.uid + 1n, mode: stat.mode | mode });
      }, () => assert.throws(() => makeTemp(temp, "kit-run-"), /^Error: another folder came in the place of /));
    } finally {
      fs.mkdirSync = mkdirSync;
    }
    assert.deepEqual(fs.readdirSync(path.join(temp, fs.readdirSync(temp)[0])), [], `${takes} ${mode}`);
  }
});

test("a folder of this user's that comes in its place right after the look at it is refused, and what it holds stays", posix, () => {
  const temp = place(0o777);
  const mine = place(0o700);
  fs.writeFileSync(path.join(mine, "thesis"), "the person's");
  const { mkdirSync } = fs;
  fs.mkdirSync = (at, options) => {
    fs.rmdirSync(path.dirname(at));
    fs.renameSync(mine, path.dirname(at));
    return mkdirSync(at, options);
  };
  try {
    assert.throws(() => makeTemp(temp, "kit-run-"), /^Error: another folder came in the place of /);
  } finally {
    fs.mkdirSync = mkdirSync;
  }
  assert.deepEqual(fs.readdirSync(path.join(temp, fs.readdirSync(temp)[0])), ["thesis"]);
});

test("where the folder in it cannot be made, as on a full disk, the system's own error is given and nothing is left", posix, () => {
  const temp = place(0o777);
  const { mkdirSync } = fs;
  fs.mkdirSync = () => {
    throw Object.assign(new Error("ENOSPC: no space left on device, mkdir"), { code: "ENOSPC" });
  };
  try {
    assert.throws(() => makeTemp(temp, "kit-run-"), { code: "ENOSPC" });
  } finally {
    fs.mkdirSync = mkdirSync;
  }
  assert.deepEqual(fs.readdirSync(temp), []);
});

test("on a disk that numbers a folder anew at every look, the one at the name is taken for it, but no other user's", posix, () => {
  for (const mode of [0o1777, 0o777]) {
    const temp = place(mode);
    let looks = 0n;
    let theirs = 0n;
    withLooks(temp, (stat) => {
      stat.ino = mode === 0o777 ? ++looks : 0n;
      stat.uid += theirs;
    }, () => {
      const made = makeTemp(temp, "kit-run-");
      assert.deepEqual([isMade(made), isOurs(made)], [true, true], mode.toString(8));
      theirs = 1n;
      assert.equal(isMade(made), false);
      theirs = 0n;
      fs.rmdirSync(made);
      forgetTemp(made);
      assert.deepEqual(fs.readdirSync(temp), []);
    });
  }
});

test("a name that leads to another folder at every look is not taken for one on such a disk, so nothing there is removed", posix, () => {
  const { lstatSync } = fs;
  for (const mode of [0o1777, 0o777]) {
    const temp = place(mode);
    const mine = [place(0o700), place(0o700)];
    const made = makeTemp(temp, "kit-run-");
    for (const at of new Set([made, path.dirname(made) === temp ? made : path.dirname(made)])) {
      // This user's own folders, one after the other, and then one and none.
      for (const finds of [mine, [mine[0], path.join(temp, "none")]]) {
        let looks = 0;
        fs.lstatSync = (file, options) => lstatSync(file === at ? finds[looks++ % 2] : file, options);
        try {
          if (at === made) assert.equal(isMade(made), false, `${mode.toString(8)} ${finds}`);
          else {
            fs.rmdirSync(made);
            forgetTemp(made);
          }
        } finally {
          fs.lstatSync = lstatSync;
        }
        if (at !== made) break;
      }
    }
    // The folder around it was no longer known by its name, and stays.
    if (mode === 0o777) assert.ok(fs.existsSync(path.dirname(made)));
    else assert.equal(isMade(made), true);
  }
});

test("a folder of this user's that comes in its place between the looks at the one made in it is refused as well", posix, () => {
  const temp = place(0o777);
  const mine = place(0o700);
  const { lstatSync } = fs;
  let looks = 0;
  fs.lstatSync = (file, options) => {
    if (/[0-9a-f]{16}$/.test(file) && ++looks === 2) {
      fs.renameSync(path.dirname(file), path.join(temp, "away"));
      fs.renameSync(mine, path.dirname(file));
    }
    return lstatSync(file, options);
  };
  try {
    assert.throws(() => makeTemp(temp, "kit-run-"), /^Error: another folder came in the place of /);
  } finally {
    fs.lstatSync = lstatSync;
  }
  assert.equal(looks, 2);
});
