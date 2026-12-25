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

test("a look at what a given file holds moves no place in it, as macOS opens /dev/stdin as the process's own, whose place the run's own read of the file starts at", (t) => {
  const { file } = place("words the run reads after the look");
  const own = fs.openSync(file, "r");
  const { openSync, closeSync } = fs;
  t.after(() => {
    Object.assign(fs, { openSync, closeSync });
    fs.closeSync(own);
  });
  fs.openSync = (at, ...rest) => (at === file ? own : openSync(at, ...rest));
  fs.closeSync = (fd) => (fd === own ? undefined : closeSync(fd));
  keepGiven(file);
  assert.equal(changedGiven(), null);
  const bytes = Buffer.alloc(100);
  assert.equal(bytes.toString("utf8", 0, fs.readSync(own, bytes, 0, bytes.length, null)), "words the run reads after the look");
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

// While `cp take.wav take.wav` or a second render of the same film writes, the
// file is cut short and half there, and a program that read it then gave a result
// of that: a run that took the file for the same one again, as it held the same
// by the next look, saved it with exit code 0.
test("a given file that was saved again as it was, or only touched, is told of, as what a program read of it meanwhile can be half of it", () => {
  for (const [again, why] of [
    [(file) => fs.writeFileSync(file, "the take"), WRITTEN],
    [(file) => fs.utimesSync(file, 1700000000, 1700000099), WRITTEN],
    // A memory card keeps times by two seconds, so a write right after the look
    // can leave the time as it was.
    [(file) => {
      fs.appendFileSync(file, ", longer");
      fs.utimesSync(file, 1700000000, 1700000000);
    }, WRITTEN],
    [(file) => {
      fs.writeFileSync(`${file}.new`, "the take");
      fs.renameSync(`${file}.new`, file);
    }, OTHER],
  ]) {
    forgetGiven();
    const { file } = place();
    assert.equal(keepGiven(file), null);
    again(file);
    assert.equal(keepGiven(file), why);
    assert.deepEqual(changedGiven(), { file, why });
  }
});

// Two writes within one tick of the system's clock have one time, and a memory card's
// clock ticks every two seconds: of two pictures of one length written in a row the
// second passed for the first on GitHub's Ubuntu 22.04. A time still to come, as of a
// disk whose clock runs ahead, tells as little.
test("a given file written again with the length and the time it had is told of where that time is too near to the look, or after it, to tell", () => {
  for (const [ahead, looks] of [[-1.5, 1], [0, 1], [0, 2], [60, 1]]) {
    forgetGiven();
    const { file } = place();
    const time = Math.round(Date.now() + ahead * 1000) / 1000;
    fs.utimesSync(file, time, time);
    for (let n = 0; n < looks; n++) assert.equal(keepGiven(file), null);
    fs.writeFileSync(file, "the talk");
    fs.utimesSync(file, time, time);
    assert.equal(keepGiven(file), WRITTEN);
    assert.deepEqual(changedGiven(), { file, why: WRITTEN });
  }
});

test("a given file that has another number by a later look, as its disk can give it, is the same where it holds what it held at its size and time, and a film past 64 MiB where its size and time are", () => {
  const { at, file } = place();
  const put = (to, make, time = 1700000000) => {
    const next = path.join(at, "next");
    make(next);
    fs.utimesSync(next, time, time);
    fs.renameSync(next, to);
    return to;
  };
  const take = (next) => fs.writeFileSync(next, "the take");
  // Holes alone, so nothing of it is on the disk, and nothing of it is read.
  const film = (next) => {
    fs.closeSync(fs.openSync(next, "w"));
    fs.truncateSync(next, 64 * 1024 * 1024 + 1);
  };
  const long = put(path.join(at, "film.mp4"), film);
  for (const one of [file, long]) assert.equal(keepGiven(one), null);
  for (let looks = 0; looks < 2; looks++) {
    put(file, take);
    put(long, film);
    for (const one of [file, long]) assert.equal(keepGiven(one), null);
    assert.equal(changedGiven(), null);
  }
  // What is written there next is told of all the same.
  put(long, film, 1700000099);
  assert.equal(keepGiven(long), OTHER);
  fs.writeFileSync(file, "the talk");
  assert.equal(keepGiven(file), WRITTEN);
});

test("a document read whole in one go is asked about as it is opened, and what is saved there later is the next run's, unless something else reads it too", () => {
  const { file } = place();
  assert.equal(keepGiven(file, { once: true }), null);
  assert.equal(keepGiven(file, { once: true }), null);
  fs.writeFileSync(file, "another take");
  assert.equal(changedGiven(), null);
  assert.equal(keepGiven(file, { once: true }), WRITTEN);
  assert.equal(changedGiven(), null);
  assert.equal(keepGiven(file), WRITTEN);
  assert.deepEqual(changedGiven(), { file, why: WRITTEN });
});

test("a given file is the one the system opens by its name, also by one with a .. after a link, and by whichever name it is asked about it is held from the first look on", posix, () => {
  const [here, there] = [place("here"), place("there")];
  fs.mkdirSync(path.join(there.at, "media"));
  fs.symlinkSync(path.join(there.at, "media"), path.join(here.at, "media"));
  const name = `${path.relative(process.cwd(), here.at)}/media/../take.wav`;
  assert.equal(fs.readFileSync(name, "utf8"), "there");
  assert.equal(keepGiven(name), null);
  // What path.resolve() makes of the name is another file.
  fs.writeFileSync(here.file, "another take");
  assert.equal(keepGiven(name), null);
  assert.equal(changedGiven(), null);
  assert.equal(keepGiven(here.file), null);
  fs.writeFileSync(there.file, "another take");
  assert.equal(keepGiven(name), WRITTEN);
  assert.deepEqual(changedGiven(), { file: name, why: WRITTEN });
  assert.equal(keepGiven(here.file), null);
  assert.equal(homeOf(name).ino, fs.statSync(here.at, { bigint: true }).ino);
  // One file by two ways to write its name.
  forgetGiven();
  assert.equal(keepGiven(here.file), null);
  fs.writeFileSync(here.file, "one more take");
  assert.equal(keepGiven(`${here.at}/../${path.basename(here.at)}/take.wav`), WRITTEN);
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
  const { at } = place();
  fs.writeFileSync(path.join(at, "other.wav"), "the talk");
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

test("on a disk that gives a file another number once the system has let it go, as FAT does, the same file is no other one, and a longer one neither", () => {
  const { statSync } = fs;
  let moved = 0n;
  try {
    fs.statSync = (...asked) => {
      const stat = statSync(...asked);
      if (stat) stat.ino += asked[1] && asked[1].bigint ? moved : Number(moved);
      return stat;
    };
    for (const size of [8, 64 * 1024 * 1024 + 1]) {
      forgetGiven();
      const { file } = place();
      fs.truncateSync(file, size);
      assert.equal(keepGiven(file), null);
      moved += 10n;
      assert.equal(keepGiven(file), null);
      moved += 10n;
      assert.equal(changedGiven(), null);
      fs.appendFileSync(file, ".");
      moved += 10n;
      assert.equal(keepGiven(file), OTHER);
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

// Another program can hold a file, or its rights, for a moment.
const unread = { skip: process.platform === "win32" || process.getuid() === 0 ? "no file can be made here that cannot be read" : false };

test("a given file that cannot be read in the moment it is looked at again is not told as changed while the look at it is the same", unread, () => {
  const { file } = place();
  const now = Date.now() / 1000;
  fs.utimesSync(file, now, now);
  assert.equal(keepGiven(file), null);
  fs.chmodSync(file, 0);
  try {
    assert.equal(changedGiven(), null);
  } finally {
    fs.chmodSync(file, 0o600);
  }
});
