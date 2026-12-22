"use strict";

// The folder a run makes for itself in the system's temp folder. /tmp leaves
// each user their own names there, by its sticky bit, but TMPDIR can name any
// folder, a team's among them. Whoever may write in that one may give what is in
// it another name at any moment, and something else of the person's the name a
// run goes by (kit lessons 3.36): the run would then write into that, have a
// browser start from it, and take it away at its end. The file is the same in
// every kit that has it, and so is its test, test/temp.test.js: a change to one
// is a change to all.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

// Whether others may give what this user has in the folder `place` another name:
// the folder is another user's, or others may write in it and it has no sticky
// bit. Root may do so in any folder. One that gives no look is told by the step
// that needs it.
function othersRename(place) {
  if (typeof process.getuid !== "function") return false;
  try {
    const { uid, mode } = fs.statSync(place);
    return ![0, process.getuid()].includes(uid) || ((mode & 0o022) !== 0 && (mode & 0o1000) === 0);
  } catch {
    return false;
  }
}

const look = (at) => {
  try {
    const stat = fs.lstatSync(at, { bigint: true });
    return stat.isDirectory() ? stat : null;
  } catch {
    return null;
  }
};
const alike = (a, b) => Boolean(a && b) && a.dev === b.dev && a.ino === b.ino;

// The folders made, each with a look at it, and at the one around it where it has
// one.
const made = new Map();

// A new folder for this run alone in the folder `place`, named `start` and six
// characters more, as fs.mkdtemp() makes one. Where others may give that one
// another name, what the run gets is a folder in it, whose name, 16 hex digits,
// nobody else can read there: a path below it leads into the run's own folder,
// or nowhere.
function makeTemp(place, start) {
  const outer = fs.mkdtempSync(path.join(place, start));
  if (!othersRename(place)) {
    made.set(outer, { own: look(outer) });
    return outer;
  }
  const around = look(outer);
  const own = path.join(outer, crypto.randomBytes(8).toString("hex"));
  let inner = null;
  if (around && around.uid === BigInt(process.getuid()) && !(around.mode & 0o077n)) {
    fs.mkdirSync(own, { mode: 0o700 });
    inner = look(own);
  }
  if (!inner || inner.uid !== around.uid || !alike(look(outer), around)) throw new Error(`another folder came in the place of ${outer} as it was made, in a temp folder where others may do that`);
  made.set(own, { own: inner, outer, around });
  return own;
}

// Whether `dir`, a folder of makeTemp()'s, is there under its name still. Asked
// before it is removed, and before anything there is moved or removed by name.
const isMade = (dir) => Boolean(made.get(dir)) && alike(look(dir), made.get(dir).own);

// Once `dir` is removed: the folder around it goes too, where it has one and that
// is empty, and it is known no more.
function forgetTemp(dir) {
  const { outer, around } = made.get(dir) || {};
  made.delete(dir);
  if (!outer || !alike(look(outer), around)) return;
  try {
    fs.rmdirSync(outer);
  } catch {
    // Something is left in it.
  }
}

module.exports = { othersRename, makeTemp, isMade, forgetTemp };
