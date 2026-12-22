"use strict";

// The files a run reads by their names: how one is opened, so that whatever
// has the name holds the run up for nothing, and how each file the run was
// given is known again, so that a run reads one file and no two. The file is
// the same in every kit that has it, and so is its test, test/given.test.js: a
// change to one is a change to all.

const fs = require("fs");
const path = require("path");

// What `read` makes of the regular file at a name, given its descriptor and
// the look at it, or null where something else has the name. A look at a name
// and a read by it are two steps, and a named pipe can come to the name in
// between: an open of one waits in the system for a writer, where neither
// Ctrl-C nor a kill reaches the run. So the file is opened without waiting,
// asked what it is by its descriptor and read from there (kit lessons 3.2). An
// open that fails throws the system's own error, as one of a name that is not
// there. With `follow` false a link at the name is not followed.
function ofFile(file, read, { follow = true } = {}) {
  const { O_RDONLY, O_NONBLOCK = 0, O_NOFOLLOW = 0 } = fs.constants;
  const fd = fs.openSync(file, O_RDONLY | O_NONBLOCK | (follow ? 0 : O_NOFOLLOW));
  try {
    const stat = fs.fstatSync(fd);
    return stat.isFile() ? read(fd, stat) : null;
  } finally {
    fs.closeSync(fd);
  }
}

// A look at what a name leads to, its numbers whole, or null where there is
// none: NTFS gives a file a number past what a double holds.
function look(at) {
  try {
    return fs.statSync(at, { bigint: true });
  } catch {
    return null;
  }
}
const alike = (x, y) => Boolean(x && y && x.ino) && x.dev === y.dev && x.ino === y.ino;

const OTHER = "another file came in its place while the run worked";
const WRITTEN = "it changed while the run worked. Run it again once nothing writes to it";

// By whole path, each file the run was given as it was when the run first
// asked about it: `file`, the name it was given by, `was`, the look at it, and
// `home`, the look at the folder it was in, for links.js holdWay().
const kept = new Map();

// Why the file at a whole path is no longer the one that was kept, or null.
// Its size and the time it was written tell that something wrote into it, as
// `cp new.wav take.wav` does or a program that renders to the same name; its
// number on the disk, that another file took the name. Another name for the
// file, other rights or a read change none of these. A disk that numbers a file
// anew at every look, as some reached over a network do, or not at all, has its
// size and time compared alone. One that is gone, or gives no look, is left to
// the read that follows, which has the words for that.
function changed(at, { was }) {
  const now = look(at);
  if (!now) return null;
  if (!alike(now, was) && alike(now, look(at))) return OTHER;
  return now.size !== was.size || now.mtimeNs !== was.mtimeNs ? WRITTEN : null;
}

// Asked before each time the kit, or a program of its, opens a file the run was
// given: why it is no longer the file the run knows, in the words that follow
// "Cannot read <file>: ", or null. The first time it is asked it keeps the file
// as it is then. A run reads such a file more than once, as to tell what it is,
// to measure it and to draw it, and one written over in between gave a result
// that was neither file's, with exit code 0 (kit lessons 2.10).
function keepGiven(file) {
  const at = path.resolve(file);
  if (kept.has(at)) return changed(at, kept.get(at));
  const was = look(at);
  if (was && was.isFile()) kept.set(at, { file, was, home: look(path.dirname(at)) });
  return null;
}

// Asked once the last of them is read, before the run's own files go to their
// place: the first file it was given that is no longer the one it read, as
// { file, why }, or null.
function changedGiven() {
  for (const [at, one] of kept) {
    const why = changed(at, one);
    if (why) return { file: one.file, why };
  }
  return null;
}

// The look at the folder a given file was in as it was kept, or null.
const homeOf = (file) => (kept.get(path.resolve(file)) || { home: null }).home;

// Nothing kept any more, as where one process does another run after this one.
const forgetGiven = () => kept.clear();

module.exports = { ofFile, keepGiven, changedGiven, homeOf, forgetGiven };
