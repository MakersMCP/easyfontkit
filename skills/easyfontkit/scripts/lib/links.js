"use strict";

// Whether the folder a run is to write in is reached through a link that can
// lead the run elsewhere. The file is the same in every kit that has it, and
// so is its test, test/links.test.js: a change to one is a change to all.

const fs = require("fs");
const path = require("path");

// The most links the system follows on one path: 32 on macOS, 40 on Linux.
const MOST_LINKS = process.platform === "darwin" ? 32 : 40;

// The folder the run was started in, or null where it is gone since.
function startFolder() {
  try {
    return process.cwd();
  } catch {
    return null;
  }
}

// A path as the system names it, every link in it followed, or as it is where
// the system gives no other: that of a folder below one this user may not
// look in, or one longer than the system takes.
function real(at) {
  try {
    return fs.realpathSync.native(at);
  } catch {
    return at;
  }
}

// What the system tells of a path, null where nothing is there, or undefined
// where it gives no look: what is below such a folder can be open all the
// same, on Windows and in a sandbox.
function told(look, at) {
  try {
    return fs[look](at, { bigint: true, throwIfNoEntry: false }) || null;
  } catch (err) {
    return err.code === "EACCES" || err.code === "EPERM" ? undefined : null;
  }
}

// With every link in it followed, or not one that is its last name.
const reached = (at) => told("statSync", at);
const there = (at) => told("lstatSync", at);

// Whether two looks are at one folder, by its disk and its number there.
const alike = (x, y) => x && y && x.ino && x.dev === y.dev && x.ino === y.ino;

// Whether two paths lead to one folder: by its numbers, or by its real path,
// where a disk gives no numbers or not the same ones each time. On Linux
// numbers that stay the same have the last word: a link in /proc can lead to
// a folder that has the real path of one here in another process's view of
// the disks.
function same(a, b) {
  const x = reached(a);
  const y = reached(b);
  if (!x || !y) return false;
  return alike(x, y) || ((process.platform !== "linux" || !alike(x, reached(a))) && real(a) === real(b));
}

// Whether this run knows only some of the machine's users by their numbers and
// all others by one, as in a sandbox that has this user alone.
function fewUsers() {
  try {
    return !/^\s*0\s+0\s+4294967295\s*$/.test(fs.readFileSync("/proc/self/uid_map", "utf8"));
  } catch {
    return process.platform === "linux";
  }
}

// Whether a link was put in its folder by one whose place that is, by the
// looks at both: this user, the system's own (root), or the user the folder
// belongs to, as a service that lays out a folder for the next run. Another
// user who may write in the folder, as in a shared one, is none of these.
// Windows names no user of a file.
function rightful(link, folder) {
  const user = Number(link.uid);
  if (typeof process.getuid !== "function" || user === process.getuid() || user === 0) return true;
  if (!folder || user !== Number(folder.uid)) return false;
  // That one number does not tell whose a link is where others may write.
  return !(user === 65534 && Number(folder.mode) & 0o22 && fewUsers());
}

// Whether a link is part of how the machine is laid out, for a run that is not
// root's own: one of root's in a folder that only root may write in. One that
// a container run as root left in a project is the project's, as is what this
// user clones or unpacks.
function laidOut(link, folder) {
  if (typeof process.getuid !== "function" || process.getuid() === 0 || Number(link.uid) !== 0) return false;
  return Boolean(folder) && Number(folder.uid) === 0 && !(Number(folder.mode) & 0o22);
}

// The text of a link, or null where it is not to be read or is not UTF-8: read
// as text that would name another place than the one its bytes lead to.
function textOf(link) {
  try {
    const bytes = fs.readlinkSync(link, { encoding: "buffer" });
    const text = bytes.toString("utf8");
    return Buffer.from(text, "utf8").equals(bytes) ? text : null;
  } catch {
    return null;
  }
}

// Every link the system goes through on its way down the whole path `target`,
// in its order, those another link's text leads through among them, as
// { met, seen, stuck }. Of each, `at` is the link, `look` the look at it,
// `home` the folder it is in, `to` where it leads in the end, null where the
// walk stopped on that way, `by` the part of `target` it was met at, and
// `below` says that the text of another link led to it. A place, as `home` and
// `to`, is its path, `at`, and the looks at the folders from the root down to
// it, `down`. `seen` is the last part of `target` the walk found, `by`, and
// the path it is at, `at`, or null. `stuck` is the part of `target` at a link
// that the system follows further than the walk can, else null.
// The walk goes name by name, as the system does. realpath() alone does not
// do: it names no link on the way, and it gives an error for a link that
// leads by a folder whose whole path is longer than the system takes, where
// the system goes all the same, by the few letters of each link's own text.
function linksTo(target) {
  const names = (text) => text.split(path.sep === "\\" ? /[\\/]/ : "/").filter(Boolean);
  const { root } = path.parse(target);
  const met = [];
  let seen = null;
  let at = root;
  let down = [there(root)];
  const place = () => ({ at, down: [...down] });
  let end = root.length;
  // What is still to walk, the next one last: a name, or the link whose text
  // ends there.
  const left = names(target.slice(root.length)).map((name) => {
    end = target.indexOf(name, end) + name.length;
    return { name, by: target.slice(0, end), below: false };
  }).reverse();
  while (left.length) {
    const { name, by, below, ends } = left.pop();
    if (ends) {
      ends.to = place();
      if (!below) seen = { by, at };
      continue;
    }
    if (name === ".") continue;
    if (name === "..") {
      at = path.dirname(at);
      if (down.length > 1) down.pop();
      continue;
    }
    const next = path.join(at, name);
    const look = there(next);
    // One that is not to be looked at is gone past, for the links below it:
    // where a link leads that way in the end is held against the system too.
    if (look ? !look.isSymbolicLink() : look === undefined && (!below || reached(by))) {
      at = next;
      down.push(look);
      if (look && !below) seen = { by, at };
      continue;
    }
    const text = look && met.length < MOST_LINKS ? textOf(next) : null;
    if (text === null) {
      // Nothing is there, or nothing the walk can go through. Where the system
      // finds nothing either, there is nothing to be led to: what is not there
      // is still to be made, or the end of a link that leads nowhere, which
      // the kit names in its own words.
      if (reached(by) === null) return { met, seen, stuck: null };
      return { met, seen, stuck: look || !met.length ? by : met[met.length - 1].by };
    }
    const link = { at: next, look, home: place(), to: null, by, below };
    met.push(link);
    left.push({ ends: link, by, below });
    const start = path.parse(text).root;
    for (const each of names(text.slice(start.length)).reverse()) left.push({ name: each, by, below: true });
    if (path.isAbsolute(text)) {
      at = path.resolve(at, start);
      down = [there(at)];
    }
  }
  return { met, seen, stuck: null };
}

// Why `kit` writes nothing to `dir` over a link, in the words that follow the
// folder's name in a refusal, or null. A project or an archive can bring a
// link, which git, tar and unzip make as this user, and through it a run
// would write, and remove an earlier run's files, wherever it leads. So no
// folder is written to through a link at its own name, nor through one on its
// way that is in a folder the run knows and leads out of it, unless root laid
// the machine out so, nor through one another user put there, nor by a link
// that leads through one of these, nor by one whose end cannot be told. The
// folders the run knows are the one it was started in, those the files it is
// given are in and those it is given: a run started elsewhere, as an MCP
// server starts one, gets whole paths. Any other link on the way is the
// system's, this user's own or the folder owner's, as /tmp is on a Mac. One
// that leads nowhere is the kit's to name.
// What is judged is the whole path that path.resolve() makes of `dir`, so the
// run writes by that path alone. `start` is the folder the run was started
// in, null where it is gone, `files` are the paths of the user's files and
// folders the run reads, as they were given, and `shown` gives a path of the
// user's as the kit's messages show one.
function throughLink(dir, { kit, start = startFolder(), files = [], shown = (at) => at }) {
  // A name that is not UTF-8 is read as another one, which can be there too.
  const nameless = start === null || (start.includes("\ufffd") && !same(start, "."));
  if (nameless && !path.isAbsolute(dir)) return `it is named from the folder ${kit} runs in, which is gone or has a name that is not UTF-8: give a whole path as --out`;
  const whole = (at) => path.resolve(start || "", at);
  const target = whole(dir);
  const own = there(target);
  if (own && own.isSymbolicLink()) return `it is a link, and ${kit} writes to no folder that is one: give the folder it leads to as --out`;
  const named = (at) => shown(path.isAbsolute(dir) ? at : path.relative(start, at) || at);
  const refused = ({ by, below }, why) => `${named(by)}, on its way, ${below ? "leads through" : "is"} a link ${why}: give the folder by its real path as --out`;
  const lost = (by) => `${named(by)}, on its way, is a link ${kit} cannot follow to its end: give a folder that is not below it as --out`;

  const known = [];
  const knows = (folder, as) => {
    if (known.some((one) => one.folder === folder)) return;
    const look = reached(folder);
    known.push({ folder, as, whole: real(folder), look: alike(look, reached(folder)) ? look : null });
  };
  if (start !== null) knows(start, `the folder ${kit} runs in`);
  for (const file of files) {
    if (start === null && !path.isAbsolute(file)) continue;
    const look = reached(whole(file));
    if (look && look.isDirectory()) knows(whole(file), `the folder ${shown(file)}`);
    knows(path.dirname(whole(file)), `the folder ${shown(file)} is in`);
  }
  // Those of them a place is in, or is: by its path, or by the folders above
  // it, as one folder can have two whole paths, on a disk that is in two
  // places or takes a name in capitals and small letters alike. A disk with no
  // numbers to tell a folder by has the real paths compared.
  const within = (at, { whole }) => at === whole || at.startsWith(whole.endsWith(path.sep) ? whole : whole + path.sep);
  const around = ({ at, down }) => known.filter((folder) => within(at, folder) || (folder.look ? down.some((look) => alike(look, folder.look)) : within(real(at), folder)));

  const { met, seen, stuck } = linksTo(target);
  // Told first, as Linux follows no other user's link in a folder like /tmp.
  const theirs = met.find(({ look, home }) => !rightful(look, home.down[home.down.length - 1]));
  if (theirs) return refused(theirs, "another user made");
  for (const link of met) {
    // One the walk stopped on the way of, which `stuck` speaks for.
    if (link.to === null) continue;
    // The end the walk came to is held against the one the system comes to.
    if (!same(link.at, link.to.at)) return lost(link.by);
    if (laidOut(link.look, link.home.down[link.home.down.length - 1])) continue;
    const into = around(link.to);
    const left = around(link.home).find((folder) => !into.includes(folder));
    if (left) return refused(link, `that leads out of ${left.as}`);
  }
  if (stuck !== null) return lost(stuck);
  // So is the last folder there is on the way, by the names after a link.
  return !met.length || !seen || same(seen.by, seen.at) ? null : lost(met[met.length - 1].by);
}

module.exports = { throughLink };
