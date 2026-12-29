"use strict";

// A font kit from a website: the page is opened in a headless browser on a
// 1600x900 desktop screen, walked from top to bottom, and read once. What
// comes out, in one folder:
//
//   FONTS.md    the fonts of headings, body text, buttons and code, each
//               family's license and maker, and the closest free fonts, for
//               people and coding agents
//   fonts.css   a @font-face rule for every saved file and, per role, the
//               site's font and its closest free font as CSS variables
//   fonts.json  everything above, for tools
//   files/      the font files the page loaded, as the browser received them
//
// Nothing is written while the page is read. The kit is then made in a
// part folder inside its folder, and moved in for an earlier kit there one
// file at a time: the earlier kit's files go aside, fonts.json first, and
// the new ones come in, fonts.json last. A run that fails or is stopped
// leaves the folder as it was.

const crypto = require("crypto");
const fs = require("fs");
const { STATUS_CODES } = require("http");
const os = require("os");
const path = require("path");
const { launch, killBrowsers, openPage, stoppedAnswering, handedOut, proxyNotes, startSaid, STAND_INS } = require("./chrome");
const { SHORT } = require("./programs");
const { askedAs } = require("./proxy");
const { interfacesUnread, notPublicByForm, refusedAddresses, ruleFor } = require("./rule");
const { scanPage, SCREENS } = require("./scan");
const { UNREAD } = require("./limits");
const { buildFamilies, parseStack } = require("./families");
const { SOURCE_NAMES } = require("./license");
const { holdWay } = require("./links");
const { ofFile } = require("./given");
const { indexed, styleWords, words } = require("./match");
const { setTimeLimit, sleep } = require("./time");
const { normalizeUrl, defaultFolder } = require("./address");
const { cut: cutShort } = require("./params");
const { line, told, runWith } = require("./signed");
const { md, mdAddress, mdLine, codeSpan, cssString, toJson } = require("./text");
const version = require("./version");

// Text in the order of its code units, the same on every machine.
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// The errors that say a process or the system has as many files open as it
// may, which reading or writing a kit's folder can meet too.
const outOfFiles = (err) => err && (err.code === "EMFILE" || err.code === "ENFILE");

const SCREEN = { width: 1600, height: 900 };
const ROLE_NAMES = { heading: "Headings", body: "Body text", button: "Buttons", code: "Code" };
const ROLE_WORDS = { heading: "headings", body: "body text", button: "buttons", code: "code" };
const GENERIC = { sans: "sans-serif", serif: "serif", mono: "monospace" };
const STATUS = { open: "Open", commercial: "Commercial", unknown: "Unknown", system: "System font" };

function entry(file) {
  try {
    return fs.lstatSync(file);
  } catch {
    return null;
  }
}
const exists = (file) => Boolean(entry(file));
// What a kit writes: a file, never a folder. A link counts, as the link.
const isFile = (file) => {
  const stat = entry(file);
  return Boolean(stat && (stat.isFile() || stat.isSymbolicLink()));
};
// The names in a folder, a .. in its path read by the path's text, as the
// other steps read it (path.join()), and not from where a link leads.
const namesIn = (dir) => {
  try {
    return fs.readdirSync(path.normalize(dir));
  } catch {
    return [];
  }
};
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// A run's part folder in the kit's folder, .easyfontkit-part-<pid>-<random>;
// the list of moves a run writes in it before it moves its kit in; and the
// lock that runs saving into the same folder take turns with.
const PART = /^\.easyfontkit-part-(\d+)-[0-9a-f]{8}$/;
const MOVES = "moves.json";
const LOCK = ".easyfontkit-lock";
// The lock and the marker a takeover makes both start with the lock's name.
const isControl = (name) => PART.test(name) || name.startsWith(LOCK);

// A file in the kit's folder, { buffer, stat }, or null where there is no
// regular file of at most `most` bytes: someone else can have put anything
// under these names, so a link is not followed, and a named pipe, which
// would hold the run until another program writes in it, and a device,
// which can have no end, are not read (given.js ofFile()).
function readHere(file, most) {
  const read = (fd, stat) => {
    if (stat.size > most) return null;
    const chunks = [];
    let got = 0;
    for (let n = 1; n && got <= most; got += n) {
      const chunk = Buffer.alloc(Math.min(1 << 20, most + 1 - got));
      n = fs.readSync(fd, chunk, 0, chunk.length, null);
      chunks.push(chunk.subarray(0, n));
    }
    return got > most ? null : { buffer: Buffer.concat(chunks), stat };
  };
  try {
    return ofFile(file, read, { follow: false });
  } catch (err) {
    if (outOfFiles(err)) throw err;
    return null;
  }
}

// An earlier kit's fonts.json, { kit, stat }, or null when the file is not
// one. A process short of file descriptors cannot tell, and says so.
const KIT_MOST = 64 << 20;
function readKit(file) {
  const read = readHere(file, KIT_MOST);
  if (!read) return null;
  try {
    const kit = JSON.parse(read.buffer.toString("utf8"));
    return kit && kit.version === 1 && String(kit.generator || "").startsWith("easyfontkit") ? { kit, stat: read.stat } : null;
  } catch {
    return null;
  }
}

const sha256 = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");

// The files in the kit's files folder that the earlier kit there made, by
// name, which the new kit's take the place of. fonts.json lists them, but
// anyone can have written that list, as in a project taken from someone
// else, or in a folder another user may write in, so a file is taken as the
// kit's only when it is still the one the list records: a regular file of
// the size and the sha256 it gives, that belongs to the user the list
// belongs to. A file of another user's, or one the user changed or put
// there, stays. A kit of 0.2.1 or older recorded no sha256: a file it lists
// has to be a font file of that size, written no later than the list, which
// such a kit wrote last.
const FONT = /^(?:wOF2|wOFF|OTTO|ttcf|true|\0\x01\0\0)/;
const FONT_MOST = 64 << 20;
function kitFiles(dir, { kit, stat: { uid, mtimeMs } }) {
  const listed = new Map();
  for (const family of [].concat(kit.families || [])) {
    for (const file of [].concat((family && family.files) || [])) {
      const [, name] = /^files\/([^/\\]+)$/.exec(file && typeof file.file === "string" ? file.file : "") || [];
      if (name && !listed.has(name)) listed.set(name, file);
    }
  }
  return namesIn(path.join(dir, "files")).filter((name) => {
    const { bytes, sha256: sha } = listed.get(name) || {};
    const at = path.join(dir, "files", name);
    const stat = Number.isInteger(bytes) && entry(at);
    if (!stat || !stat.isFile() || stat.size !== bytes || stat.uid !== uid) return false;
    const read = readHere(at, FONT_MOST);
    return Boolean(read) && (sha === undefined ? stat.mtimeMs <= mtimeMs && FONT.test(read.buffer.toString("latin1", 0, 4)) : sha256(read.buffer) === sha);
  });
}

// Whether a process has ended and only its number is left, as nobody took it
// up: the first process of many a container never does, so a run killed there
// answered for good, and its lock and its part folder stood.
function onlyNumber(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "latin1");
    return "ZX".includes(stat[stat.lastIndexOf(")") + 2]);
  } catch {
    return false;
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return !onlyNumber(pid);
  } catch (err) {
    // Another user's process.
    return err.code === "EPERM";
  }
}
// The run that made a part folder or a lock has ended: its process is gone,
// or it went by this process's pid, so it was an earlier process with the
// same pid, as this process asks only about ones it did not make.
const ended = (pid) => pid === process.pid || !alive(pid);

// The part folders in dir with a list of moves: a run moved its kit in and
// had not finished. Under the lock no run is in the middle of its moves, so
// every one of these was left by a run killed outright.
function swaps(dir) {
  return namesIn(dir)
    .map((name) => [name, PART.exec(name)])
    .filter(([name, m]) => m && exists(path.join(dir, name, MOVES)))
    .map(([name]) => ({ part: path.join(dir, name) }));
}

// The kit's folder as a run finds it: null when it is missing or empty, or
// the earlier kit there, with the names of its font files that are still in
// files/ as it made them (kitFiles). A folder that holds anything else is refused, so a run
// never mixes into or replaces someone's files, and so is a kit that has
// something other than a file where the new kit puts one. The lock and the
// part folders of runs do not count. A folder a killed run left half
// replaced counts as a kit (cut): saveKit puts it back together first.
// Nothing is changed.
function earlierKit(dir) {
  let names;
  try {
    names = fs.readdirSync(path.normalize(dir)).filter((name) => !isControl(name));
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
  if (!names.length) return null;
  // First whether the folder holds a kit at all, so a folder that holds
  // none is refused for that, whatever else is in it. A run saving here
  // moves fonts.json into place before it removes its list of moves, so one
  // that finished between the first read and the look for leftover lists
  // has a fonts.json now; it is read once more before the folder is
  // refused.
  let old = readKit(path.join(dir, "fonts.json"));
  const cut = !old && swaps(dir).length > 0;
  if (!old && !cut) old = readKit(path.join(dir, "fonts.json"));
  if (!old && !cut) throw new Error(`${dir} is not empty and holds no earlier font kit. Pick another folder with --out.`);
  // Then what stands where the new kit puts its files, in a kit and in a
  // folder a killed run left half replaced alike. One lstat per name, so a
  // run saving here cannot be refused for a name that moved between two
  // separate reads. files must be a real folder, not a link: a link would
  // send the kit's reads and moves outside the folder.
  for (const name of ["FONTS.md", "fonts.css", "files"]) {
    const stat = entry(path.join(dir, name));
    if (!stat) continue;
    const ok = name === "files" ? stat.isDirectory() : stat.isFile() || stat.isSymbolicLink();
    const what = name !== "files" ? "not a file" : stat.isSymbolicLink() ? "a link, not a folder" : "not a folder";
    if (!ok) throw new Error(`No kit can be saved in ${dir}: ${path.join(dir, name)} is ${what}. Move it away, or pick another folder with --out.`);
  }
  if (cut) return { files: [], cut: true };
  return { files: kitFiles(dir, old) };
}

// The kit's folder before the page is read, without writing anything:
// refused when it holds someone else's files, or when this user cannot
// make it or write in it. Gives what earlierKit gives. A process short of
// file descriptors cannot read the folder, and says so, as the system gives
// that answer for a folder that is not there as well.
function checkFolder(dir, way = keepWay(dir)) {
  try {
    return lookAtFolder(dir, way);
  } catch (err) {
    if (outOfFiles(err)) throw new Error(`easyfontkit could not read ${dir}, as ${SHORT[err.code]}.`);
    throw err;
  }
}

// The most a run's own files take in the kit's folder, in bytes past its
// whole path: a part folder's earlier/files/ (makePart(), with a pid of up
// to 10 digits, and putInPlace()) and the longest name saveFiles() gives a
// font file. That is the room asked of the system, so one with a lower bound
// than Linux's, as macOS, refuses no folder for longer names than those in
// it; Linux's own is held with room for any (easyfontkit.js OUT_ROOM).
const OWN_ROOM = "/.easyfontkit-part-".length + 10 + 1 + 8 + "/earlier/files/".length + 80 + "-1000-".length + 40 + "-italic-99.woff2".length;

// Why there can be no kit in a folder at `target` on the disk it would be
// on, in words that follow its name, or null: the path is longer than the
// system takes, with what a run makes in it (OWN_ROOM), as macOS takes none
// of 1024 bytes, or a name on the way to it from `at`, the nearest folder
// that is there, is longer than that disk takes, 255 bytes on ext4 and 255
// characters of UTF-16 on NTFS, on Linux too. The disk is asked: lstat
// answers ENAMETOOLONG where mkdir would, and makes nothing. A name past a
// folder that is not there is not looked at, so each is asked for right
// under the one that is. The system answers the same for a whole path, so
// one as long, but of names of one letter, is asked first.
function pastDisk(at, target) {
  const past = (file) => {
    try {
      fs.lstatSync(file);
      return false;
    } catch (err) {
      return err.code === "ENAMETOOLONG";
    }
  };
  const size = Buffer.byteLength(target);
  const rest = size + OWN_ROOM - Buffer.byteLength(at);
  if (past(`${at}${`${path.sep}a`.repeat(rest >> 1)}${"a".repeat(rest % 2)}`)) return `is ${size} bytes as a whole path, ${size + OWN_ROOM} with what easyfontkit makes in it, longer than the system takes`;
  const name = path.relative(at, target).split(path.sep).find((each) => each && past(path.join(at, each)));
  return name === undefined ? null : `holds a name of ${Buffer.byteLength(name)} bytes, ${cutShort(name)}, longer than its disk takes`;
}

// The way to the kit's folder, kept from the run's first look at it on
// (links.js holdWay()). check() is asked then, and before each step that
// makes, moves or removes something there: it refuses a folder that is reached
// through a link that could lead the kit elsewhere, and one that is another
// folder than the run looked at, or is in another than the run was started in,
// as what is in there is no run's to replace. A folder that is gone by now is
// made again: of two runs that save into one new folder at the same moment,
// the one that fails removes it. keep() has a folder the run made kept from
// then on.
function keepWay(dir) {
  const target = path.resolve(dir);
  let way;
  let near;
  const keep = () => {
    way = holdWay(dir, { kit: "easyfontkit" });
    near = target;
    while (!exists(near) && path.dirname(near) !== near) near = path.dirname(near);
  };
  const check = () => {
    let why = way.wrong();
    if (why && !exists(near)) {
      keep();
      why = way.wrong();
    }
    if (!why) return;
    if (!path.isAbsolute(dir) && startGone()) throw new Error(goneMessage());
    // A refusal of a link ends with what to give as --out.
    throw new Error(`No kit can be saved in ${dir}: ${why}.${why.endsWith("as --out") ? "" : " Run it again, or pick another folder with --out."}`);
  };
  keep();
  return { check, keep };
}

function lookAtFolder(dir, way) {
  const target = path.resolve(dir);
  const shownAt = (at) => (at === target ? dir : path.isAbsolute(dir) ? at : path.relative(process.cwd(), at) || ".");
  const thenAt = (at) => (at === target ? "" : `, so ${dir} cannot be made there`);
  let at = target;
  let stat;
  for (;;) {
    try {
      stat = fs.statSync(at);
      break;
    } catch (err) {
      // A path this run cannot use at all: a link loop.
      if (err.code === "ELOOP") throw new Error(`${dir} is not a folder this run can use. Pick another folder with --out.`);
      // A link whose target is missing, at --out or on the way to it: statSync
      // finds nothing there, as for a folder not made yet, but mkdir cannot
      // make it, and would fail only once the page has been read. So is one
      // that leads to a name its disk does not take: nothing can be there.
      if (["ENOENT", "ENAMETOOLONG"].includes(err.code) && entry(at) && entry(at).isSymbolicLink()) {
        throw new Error(`${shownAt(at)} is a link to a folder that is not there${thenAt(at)}. Pick another folder with --out.`);
      }
      // ENOTDIR: a file on the way. EACCES/EPERM: a folder on the way this
      // user may not enter. Both are found one level up, where the message
      // is plain, instead of as a raw system error later. ENAMETOOLONG: a
      // name its disk does not take, or the path, told below (pastDisk()).
      if (!["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ENAMETOOLONG"].includes(err.code) || path.dirname(at) === at) throw err;
      at = path.dirname(at);
    }
  }
  const past = pastDisk(at, target);
  if (past) throw new Error(`The kit's folder ${past}. Pick another folder with --out.`);
  if (!stat.isDirectory()) throw new Error(`${shownAt(at)} is not a folder${thenAt(at)}. Pick another folder with --out.`);
  way.check();
  try {
    fs.accessSync(at, fs.constants.W_OK | fs.constants.X_OK | (at === target ? fs.constants.R_OK : 0));
  } catch {
    throw new Error(`This user may not write in ${shownAt(at)}${thenAt(at)}. Pick another folder with --out.`);
  }
  return earlierKit(dir);
}

// The kit's folder made ready for a kit written straight into it, as 0.1.1
// exported it for code that writes a kit itself: a folder the kit cannot be
// saved in is refused, as makeFontKit refuses it, a missing one is made, and
// an earlier kit's own files are removed, with its files folder when
// nothing else is in it, while the user's files stay. makeFontKit does not
// call it, since a run that then failed would lose the earlier kit. A
// folder a run killed outright left half replaced holds no whole kit to
// clear, and is refused as 0.1.1 refused it, so the earlier kit's files that
// run moved aside can still be put back.
function prepareDir(dir) {
  const way = keepWay(dir);
  const earlier = checkFolder(dir, way);
  if (earlier && earlier.cut) {
    throw new Error(`A run killed while it put its kit in ${dir} left the earlier kit there half moved. The next easyfontkit run that saves a kit there puts it back together first; or pick another folder with --out.`);
  }
  // The folder just looked at: `media/../x` by its text is x beside the
  // place a link `media` leads to.
  way.check();
  fs.mkdirSync(path.resolve(dir), { recursive: true });
  if (!earlier) return;
  const files = path.join(dir, "files");
  try {
    for (const folder of [path.dirname(files), files]) if (isFolder(folder)) hold(folder);
    way.check();
    for (const name of [...earlier.files.map((file) => path.join("files", file)), "fonts.json", "FONTS.md", "fonts.css"]) fs.rmSync(wayTo(path.join(dir, name)), { force: true });
    try {
      fs.rmdirSync(wayTo(files));
    } catch {
      // Missing, or holding files of the user's.
    }
  } finally {
    for (const at of [...held.keys()]) letGo(at);
  }
}

// The names in the kit's files folder that are not the earlier kit's: the
// user's own, which a new font file never takes. Compared without case,
// as macOS and Windows disks compare them.
function ownFiles(dir, earlier) {
  const kit = new Set((earlier ? earlier.files : []).map((name) => name.toLowerCase()));
  try {
    return fs.readdirSync(path.join(dir, "files")).filter((name) => !kit.has(name.toLowerCase()));
  } catch {
    return [];
  }
}

// Windows can refuse a rename for a moment while a virus scanner reads a
// file that was just written, so there it is tried again for up to two
// seconds, waiting in place like the rest of the move. Each try looks first
// whether the folders on both ways are still the ones held (wayTo()). A
// folder held goes on being held where it went.
function rename(from, to) {
  for (let waited = 0; ; waited += 50) {
    const ways = [from, to].map(wayTo);
    try {
      fs.renameSync(...ways);
      if (held.has(from)) held.set(to, held.get(from));
      held.delete(from);
      return;
    } catch (err) {
      if (process.platform !== "win32" || !["EPERM", "EACCES", "EBUSY"].includes(err.code) || waited >= 2_000) throw err;
      pause(50);
    }
  }
}

// Two runs that save into one folder at the same moment take turns: the
// first makes the lock file, with its pid in it, and the second waits for
// it to go, at most LOCK_WAIT. A lock whose run has ended, or one older
// than any save takes, was left by a run killed outright, and is taken
// over. Gives the function that lets go of the lock.
const LOCK_WAIT = 10_000;
const LOCK_STALE = 120_000;
const lockText = (file) => {
  const read = readHere(file, 64);
  return read ? read.buffer.toString("utf8") : "";
};
function lockOf(file) {
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch {
    return null;
  }
  // One that is not readable, or no file a run makes, as a link or a named
  // pipe, is told by its age alone.
  const text = lockText(file);
  const pid = /^\d+$/.test(text) ? Number(text) : 0;
  const age = Date.now() - stat.mtimeMs;
  // A lock with no pid yet has just been made, unless it is a few seconds old.
  return { text, mtimeMs: stat.mtimeMs, stale: age > LOCK_STALE || (pid ? ended(pid) : age > 5_000) };
}
// A stale lock is taken over by one waiter at a time: whoever makes the
// marker file removes the lock, but only while it is still the same stale
// lock. The others find the marker taken and wait, so two waiters never both
// unlink and then both go on.
function takeOver(file, holder) {
  const marker = `${file}.stale`;
  let fd;
  try {
    fd = fs.openSync(marker, "wx");
  } catch {
    // Another waiter holds the marker, or a run killed mid-takeover left it;
    // clear one old enough to be leaked and let a later pass retry.
    try {
      if (Date.now() - fs.lstatSync(marker).mtimeMs > LOCK_WAIT) fs.unlinkSync(marker);
    } catch {
      // Gone, or not ours to judge.
    }
    return;
  }
  try {
    const now = lockOf(file);
    if (now && now.text === holder.text && now.mtimeMs === holder.mtimeMs) fs.unlinkSync(file);
  } catch {
    // Gone already, or taken by someone else since.
  } finally {
    fs.closeSync(fd);
    try {
      fs.unlinkSync(marker);
    } catch {
      // Left for the next waiter; a stale marker is judged by its age too.
    }
  }
}
// The folder the run was started in is gone, as when another shell removed
// it: a relative path names nothing then. The system gives a folder that is
// gone no links, but for macOS, which leaves it those it had: there nothing
// is at the path Node keeps of it (process.cwd), nor where the folder has
// another name by now, which reads the same there.
function startGone() {
  try {
    return fs.statSync(".").nlink === 0 || (process.platform === "darwin" && !exists(process.cwd()));
  } catch {
    return false;
  }
}
// The message for a run whose folder is gone, or has a path the system does
// not give (chrome.js startSaid()): a relative --out, as the default is, names
// nothing, and a relative TMPDIR neither.
function startMessage(code) {
  const { why, from } = startSaid(code);
  return `${why[0].toUpperCase()}${why.slice(1)}, so no kit was made. Run it from ${from}, or give ${path.isAbsolute(os.tmpdir()) ? "--out as a full path" : "--out and TMPDIR as full paths"}.`;
}
const goneMessage = () => startMessage("ENOENT");

// Two runs that save into one folder at the same moment take turns: the
// first makes the lock file, with its pid in it, and the second waits for it
// to go, at most LOCK_WAIT. The wait yields to the event loop, so a stop
// signal that arrives during it ends the run before anything is written,
// as it would at any other point. The folder itself can go during the
// wait, as the run that made it removes it when its own save fails: then
// remake() makes it again for this run. The way to the folder is looked at
// each time before the lock is asked for (keepWay()), so none is made, or a
// killed run's taken away, beyond a link or in another folder that came there
// meanwhile. A relative dir in a folder the run was started in that has gone
// since, as while the page was read, cannot be made again, and the run stops
// there and says so, where it waited for a lock no run holds. Gives the
// function that lets go of the lock, which removes it only while it is still
// this run's.
async function lock(dir, remake, way) {
  const file = path.join(dir, LOCK);
  const mine = String(process.pid);
  const unlock = () => {
    try {
      if (lockText(file) === mine) fs.unlinkSync(file);
    } catch {
      // Gone already, or no longer ours.
    }
  };
  // It is made in the folder held open (hold()), and the folder stays held once
  // the run has its lock. Made by its name right after the look at the way, it
  // went into another folder that came to have that name in between, stayed
  // there, and the run went on with no lock in its own.
  const home = path.dirname(file);
  const take = () => {
    if (!isFolder(home)) remake();
    hold(home);
    way.check();
    try {
      if (held.get(home).id) return fs.openSync(wayTo(file), "wx");
    } catch (err) {
      if (err.code !== "EEXIST" && err.code !== "ENOENT") throw err;
    }
    // Taken, or gone again: tried again after the pause.
    letGo(home);
    return undefined;
  };
  for (let waited = 0; ; waited += 50) {
    way.check();
    const fd = take();
    if (fd !== undefined) {
      try {
        fs.writeSync(fd, mine);
      } catch (err) {
        fs.closeSync(fd);
        // This run made it a moment ago and could not write its pid in it,
        // as on a full disk, so it is removed as it is.
        try {
          fs.unlinkSync(through(file));
        } catch {
          // Gone already.
        }
        throw err;
      }
      fs.closeSync(fd);
      return unlock;
    }
    if (waited >= LOCK_WAIT) throw new Error(`Another run is saving a font kit in ${dir}, so no kit was made. Try again once it is done.`);
    if (stopping) throw new Error("stopped while waiting for another run to finish saving");
    const holder = lockOf(file);
    if (holder && holder.stale) takeOver(file, holder);
    await sleep(50);
  }
}

// The folders a save works in, by their paths, from when the run made or
// first looked at each: the kit's folder, its files folder, a part folder and
// those a run makes in it. Where others may write in the folder one stands
// in, as in one a team shares, another folder, or a link to one, can have its
// name by the run's next step, and what is in that is no run's. So the run
// looks right before each step that writes, moves or removes there whether
// every folder held on the way still has the number on its disk it had, and
// stops where one has not (kit lessons 3.24). Each is held open too, but on
// Windows, so that its number stays its own, and on Linux the step goes to
// that very folder, whatever has its name by then; elsewhere, and where there
// is no /proc or no descriptor left, it goes by the name. A save runs without
// a pause from its lock on, so one list serves every run of the process.
const held = new Map();
const inside = (folder) => held.get(folder)?.open || folder;
const through = (at) => path.join(inside(path.dirname(at)), path.basename(at));
function hold(at) {
  // Held since an earlier look: that folder stays the one meant.
  if (held.has(at)) return;
  const folder = { id: folderId(at) };
  held.set(at, folder);
  if (process.platform === "win32") return;
  try {
    folder.fd = fs.openSync(through(at), fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
    // The one opened, where another had the name for the look above alone.
    const open = `/proc/self/fd/${folder.fd}`;
    const id = folderId(`${open}/.`);
    if (id) Object.assign(folder, { id, open });
  } catch {
    // Reached by its name.
  }
}
function letGo(at) {
  const { fd } = held.get(at) || {};
  held.delete(at);
  if (fd !== undefined) fs.closeSync(fd);
}
const isFolder = (at) => folderId(at) !== null;
const isHeld = (at) => isFolder(at) && held.get(at)?.id === folderId(at);
// The first folder held on the way to a path, or of all of them, that is no
// longer the one held, or "".
const lostOn = (at) => [...held.keys()].find((folder) => (!at || at === folder || at.startsWith(folder + path.sep)) && !isHeld(folder)) || "";
const lostWords = (at) => at && (exists(at) ? `something else took the place of the folder ${at} meanwhile, and nothing was moved or removed through it` : `the folder ${at} is not there any more`);
// The way a step takes to a path, once the folders held on it are looked at.
function wayTo(at) {
  const folder = lostOn(at);
  if (folder) throw Object.assign(new Error(lostWords(folder)), { lost: true });
  return through(at);
}
// What the system said of a step, with the folders by their names.
const named = (text) => text.replace(/\/proc\/self\/fd\/\d+/g, (open) => [...held.keys()].find((at) => held.get(at).open === open) || open);
// A folder made, in one held, and held from then on. One just made is empty:
// with anything in it, it is another that has its name by then, and is not
// held.
function makeFolderIn(at, mode = 0o777) {
  fs.mkdirSync(wayTo(at), { mode });
  hold(at);
  if (namesIn(inside(at)).length) held.get(at).id = null;
}
// One nobody else may make, replace or remove anything in, though the umask or
// a default ACL lets them into the kit's folder: the new kit waits in such a
// folder, and the earlier kit's files. Others may look into it, as another
// user's run does into what a killed run left (swaps()). mkdir's own mode shuts
// it, so it is never open for a moment, and it keeps the group and the access
// the folder around it hands down but for the right to write (kit lessons
// 3.37). One that is open to others all the same, as by an ACL a network disk
// hands down, is shut through its descriptor, and has to be empty still.
function makeOwnFolder(at) {
  makeFolderIn(at, 0o755);
  const { fd } = held.get(at);
  if (fd === undefined || !held.get(at).id) return;
  const { mode } = fs.fstatSync(fd);
  if (!(mode & 0o022)) return;
  // Without its setgid bit where that one is refused: a systemd service with
  // RestrictSUIDSGID=yes may give no mode that has the bit.
  for (const shut of [mode & 0o7755, mode & 0o755]) {
    try {
      fs.fchmodSync(fd, shut);
      break;
    } catch {
      // Its disk keeps no modes, or lets nobody change one: it is used as it is.
    }
  }
  if (namesIn(inside(at)).length) held.get(at).id = null;
}
// A file written in a folder held, never over one that is there.
function writeFileIn(at, text, mode = 0o666) {
  fs.writeFileSync(wayTo(at), text, { flag: "wx", mode });
}
// A file in a folder held removed, or a folder held once it is empty, tried
// again for a moment while it is still used, as while a virus scanner reads
// it. What cannot be removed is left for the next run.
function removeHeld(at) {
  for (let tries = 1; !lostOn(at); tries++) {
    try {
      if (held.has(at)) fs.rmdirSync(through(at));
      else fs.rmSync(through(at), { force: true });
    } catch {
      // Still used, or not empty.
    }
    if (!exists(through(at))) return letGo(at);
    if (tries > 3) return;
    pause(100 * tries);
  }
}

// Made with mkdir, not mkdtemp: under a default ACL, mkdtemp's mode 0700
// would shut out the others that ACL lets look into the folder. A file in it
// that holds its name marks it as a run's own (see isPart), and tells whose the
// folder is: another user who may write in the kit's folder can give the one
// just made another name and put an empty one of theirs, open to all, in its
// place before it is held. A disk can give all that is made on it to one user,
// as one reached over a network does, so the folder's owner is held against the
// file's and not against this user.
const MARK = "part.txt";
function makePart(dir) {
  for (;;) {
    const part = path.join(dir, `.easyfontkit-part-${process.pid}-${crypto.randomBytes(4).toString("hex")}`);
    const mark = path.join(part, MARK);
    try {
      makeOwnFolder(part);
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      continue;
    }
    try {
      writeFileIn(mark, path.basename(part), 0o644);
      if (fs.lstatSync(`${inside(part)}/.`).uid !== fs.lstatSync(wayTo(mark)).uid) held.get(part).id = null;
    } catch (err) {
      removePart(part);
      throw err;
    }
    return part;
  }
}

// The folders a run makes in its part folder, the innermost first.
const insideOf = (part) => ["earlier/files", "earlier", "files"].map((name) => path.join(part, name));

// A part folder removed, its mark last: a run killed on the way leaves it
// with its mark, or empty, and either is known as a run's own (see tidy).
// Its files go one at a time, and only those in the folders held: a folder
// removed with all it holds goes on in whatever has its name by then. Another
// folder in it is no run's and stays, and the part folder with it, without
// the mark where it has the name of one a run makes, so that no later run
// takes it for that.
function removePart(part) {
  const mark = path.join(part, MARK);
  for (const folder of [...insideOf(part), part]) {
    if (!held.has(folder) || lostOn(folder)) continue;
    for (const at of namesIn(inside(folder)).map((name) => path.join(folder, name))) {
      if (at === mark || isFolder(at)) continue;
      // A link at the name of a folder held goes as the link it is.
      letGo(at);
      removeHeld(at);
    }
    if (folder !== part) removeHeld(folder);
  }
  if (namesIn(inside(part)).every((name) => name === MARK) || insideOf(part).some((at) => isFolder(at) && !isHeld(at))) {
    removeHeld(mark);
    removeHeld(part);
  }
}

// A part folder a run of this user's made: its own folder, with the mark in
// it that such a run writes, this user's too. By its name alone it can be
// any folder: someone who may write in the kit's folder can give that name
// to another folder of this user's, as files, whose files they may not
// remove themselves. Windows gives no owner to compare. A run killed as it
// made the mark leaves that empty, and nothing beside it.
const mine = (stat) => !process.getuid || stat.uid === process.getuid();
function isPart(part) {
  const stat = entry(part);
  if (!stat || !stat.isDirectory() || !mine(stat)) return false;
  const mark = readHere(wayTo(path.join(part, MARK)), 255);
  if (!mark || !mine(mark.stat)) return false;
  const said = mark.buffer.toString("utf8");
  return said === path.basename(part) || (!said && namesIn(inside(part)).length === 1);
}

// What a move takes, to know it again where it went: a rename keeps a
// file's size and time, and so those of each file in a folder. By its names
// alone, a folder of fonts the user had changed since went with the part
// folder.
function idOf(file) {
  const one = (at) => {
    const { size, mtimeMs } = fs.lstatSync(at);
    return { size, mtimeMs };
  };
  if (!fs.lstatSync(file).isDirectory()) return one(file);
  return { files: fs.readdirSync(file).sort(byText).map((name) => ({ name, ...one(path.join(file, name)) })) };
}
function isSame(file, id) {
  try {
    return JSON.stringify(idOf(file)) === JSON.stringify(id);
  } catch {
    // Not there any more.
    return false;
  }
}

// Moves back, last first, each move whose file is still where it went,
// unless something has taken its old place: all of moves, or only the
// first done when the others were not made. Gives what could not go back,
// or "": what went into a folder that is no longer the one held cannot.
function undo(dir, moves, done = moves.length) {
  let left = "";
  for (const [from, to, id] of moves.slice(0, done).reverse()) {
    try {
      if (!isSame(wayTo(path.join(dir, to)), id)) continue;
      if (exists(wayTo(path.join(dir, from)))) throw new Error(`${path.normalize(from)} is taken`);
      rename(path.join(dir, to), path.join(dir, from));
    } catch (err) {
      left = left || err.message;
    }
  }
  return left;
}

// A list of moves is followed only when every move is one putInPlace itself
// writes: a file name with no slash of its own, going between the kit's
// folder and this part folder and nowhere else. A planted or edited list,
// one that points outside the folder or at another name, is treated as
// unreadable, so putBack keeps the part and refuses rather than moving or
// removing anything the list names. Nor is any folder the moves pass
// through a link: the part, its earlier, earlier/files and files, and the
// kit's own files. A link there would carry the moves outside the folder.
const partMove = (own) => {
  const safe = (name) => name && !name.includes("/") && !name.includes("\\") && name !== "." && name !== "..";
  return ([from, to]) => {
    if (typeof from !== "string" || typeof to !== "string") return false;
    for (const name of ["fonts.json", "FONTS.md", "fonts.css"]) {
      if (from === name && to === `${own}/earlier/${name}`) return true;
      if (from === `${own}/${name}` && to === name) return true;
    }
    if (from === `${own}/files` && to === "files") return true;
    const asideTo = `${own}/earlier/files/`;
    if (from.startsWith("files/") && to.startsWith(asideTo)) {
      const f = from.slice("files/".length);
      return safe(f) && to === `${asideTo}${f}`;
    }
    const newFrom = `${own}/files/`;
    if (from.startsWith(newFrom) && to.startsWith("files/")) {
      const f = from.slice(newFrom.length);
      return safe(f) && to === `files/${f}`;
    }
    return false;
  };
};
// Nor is a list followed unless it and its part folder are this user's
// own, as a run of this user's leaves them: someone else who may write in
// the kit's folder, but not in its files folder, could put there a list
// that names only moves a run makes, and have the run move the user's files
// into that part folder and remove them with it.
function readMoves(part) {
  const through = [part, ...insideOf(part), path.join(path.dirname(part), "files")];
  for (const folder of through) {
    const stat = entry(folder);
    if (folder === part ? !stat || !stat.isDirectory() || !mine(stat) : stat && !stat.isDirectory()) return null;
    if (stat) hold(folder);
  }
  const list = readHere(wayTo(path.join(part, MOVES)), KIT_MOST);
  if (!list || !mine(list.stat)) return null;
  try {
    const moves = JSON.parse(list.buffer.toString("utf8"));
    if (!Array.isArray(moves) || !moves.every((move) => Array.isArray(move))) return null;
    return moves.every(partMove(path.basename(part))) ? moves : null;
  } catch {
    return null;
  }
}

// The new kit, made in the part folder, put in place of the earlier kit.
// The earlier kit's own files go aside into the part folder, fonts.json
// first, and the new ones come in, fonts.json last, so a fonts.json in the
// folder always goes with the files next to it. The moves are written down
// in the part folder before the first one, and that list is removed after
// the last, so a run killed in between can be undone by the next one. Each
// move is a rename within the folder that never takes the place of
// anything, and one that fails puts back every file moved before it.
function putInPlace(dir, part, earlier) {
  const own = path.basename(part);
  const moves = [];
  const plan = (from, to) => moves.push([from, to, idOf(wayTo(path.join(dir, from)))]);
  if (earlier) {
    for (const name of ["fonts.json", "FONTS.md", "fonts.css"]) {
      if (isFile(path.join(dir, name))) plan(name, `${own}/earlier/${name}`);
    }
    for (const name of earlier.files) plan(`files/${name}`, `${own}/earlier/files/${name}`);
  }
  for (const name of ["FONTS.md", "fonts.css"]) plan(`${own}/${name}`, name);
  const withFiles = held.has(path.join(part, "files"));
  if (withFiles && !held.has(path.join(dir, "files"))) plan(`${own}/files`, "files");
  else if (withFiles) for (const name of fs.readdirSync(inside(path.join(part, "files")))) plan(`${own}/files/${name}`, `files/${name}`);
  plan(`${own}/fonts.json`, "fonts.json");
  makeOwnFolder(path.join(part, "earlier"));
  makeOwnFolder(path.join(part, "earlier", "files"));
  // Nobody else may write in the list either, which the next run follows.
  writeFileIn(path.join(part, `${MOVES}.tmp`), JSON.stringify(moves), 0o644);
  rename(path.join(part, `${MOVES}.tmp`), path.join(part, MOVES));
  let done = 0;
  try {
    for (const [from, to] of moves) {
      if (exists(wayTo(path.join(dir, to)))) throw new Error(`${path.normalize(to)} is in the way`);
      rename(path.join(dir, from), path.join(dir, to));
      done++;
    }
  } catch (err) {
    const left = undo(dir, moves, done);
    if (!left) throw new Error(`The new kit could not be put in place in ${dir} (${err.message}), ${earlier ? "so the earlier kit there is as it was." : "so nothing was saved there."}`);
    // The part folder holds them, with its list of moves, and stays, also
    // where it is under another name now.
    const error = new Error(
      lostOn(path.join(part, "earlier", "files"))
        ? `The new kit could not be put in place in ${dir} (${err.message}${left === err.message ? "" : `; ${left}`}). ${earlier ? "Some of the earlier kit's files" : "The rest of its files"} are in the folder that had that name. Once it has it again, the next run that saves a kit there puts back what was there before.`
        : `The new kit could not be put in place in ${dir} (${err.message}), and some of ${earlier ? "the earlier kit's" : "its"} files could not be moved back (${left})${earlier ? `: they are in ${path.join(part, "earlier")}` : ""}. The next run that saves a kit there tries again to put them back.`,
    );
    error.keepPart = true;
    throw error;
  }
  removeHeld(path.join(part, MOVES));
  // As before, without font files: a files folder that held only the
  // earlier kit's goes too.
  if (!withFiles) {
    try {
      fs.rmdirSync(wayTo(path.join(dir, "files")));
    } catch {
      // Missing, or holding files of the user's.
    }
  }
}

// What runs killed outright in the middle of their moves had moved, put
// back, so the earlier kit is whole again; then their part folders go,
// with the new kits they had made.
function putBack(dir) {
  // Under the lock no run is in the middle of its moves, so every leftover
  // list is from a run killed outright, whatever pid its part folder names;
  // a pid that has come round again on another process is not mistaken for
  // the killed run.
  for (const { part } of swaps(dir)) {
    const moves = readMoves(part);
    const left = moves ? undo(dir, moves) : "its list of moves cannot be followed";
    if (left) {
      throw new Error(`A run killed while it put its kit in ${dir} left the earlier kit there half moved, and it could not be put back together (${left}), so no kit was made. The earlier kit's files that could not go back are in ${lostOn(path.join(part, "earlier", "files")) ? "the folder that had that name" : path.join(part, "earlier")}; move them back by hand, or pick another folder with --out.`);
    }
    removePart(part);
  }
}

// The first folder mkdir -p would make for target: the highest one on its
// path that is not there yet, or "" when target is there.
function firstMissing(target) {
  let missing = "";
  for (let at = target; !entry(at); at = path.dirname(at)) {
    missing = at;
    if (path.dirname(at) === at) break;
  }
  return missing;
}

// A folder's path without the \\?\ Node.js puts before the first one mkdir
// made on Windows.
const plainPath = (at) => at.replace(/^\\\\\?\\(UNC\\)?/, (start, share) => (share ? "\\\\" : ""));

// The number of the folder at a path on its disk, or null where none is.
const folderId = (at) => {
  try {
    const stat = fs.lstatSync(at, { bigint: true });
    return stat.isDirectory() ? `${stat.dev}:${stat.ino}` : null;
  } catch {
    return null;
  }
};

// The folders made for a kit that was not saved, each with the number it had
// as the run made it, from the kit's folder up, as long as they are empty and
// still the ones the run made: another folder can have come in the place of
// one since, as through a link put on the way. One a mkdir that failed partway
// did not get to is passed over.
function removeMade(made) {
  for (const at of [...made.keys()].sort((a, b) => b.length - a.length)) {
    const now = folderId(at);
    if (now === null) continue;
    if (now !== made.get(at)) return;
    try {
      fs.rmdirSync(at);
    } catch {
      return;
    }
  }
}

// Once the new kit is in place: the part folder, which holds the earlier
// kit by then, and the part folders of runs killed outright while they
// wrote their kit, before they moved anything, each only where a run of this
// user's made it (isPart) or where it is empty, as one of a run killed right
// as it made it: one a run of 0.2.1 or older left with files in it, which
// wrote no mark in it, stays. Nothing here fails the run: what cannot be
// removed is left for the next run.
function tidy(dir, part) {
  removePart(part);
  for (const name of namesIn(dir)) {
    const left = path.join(dir, name);
    const m = PART.exec(name);
    if (!m || !ended(Number(m[1])) || exists(path.join(left, MOVES))) continue;
    // The outermost first: one looked at through a link is no run's.
    for (const folder of [left, ...insideOf(left).reverse()]) if (isFolder(folder) && (folder === left || held.has(path.dirname(folder)))) hold(folder);
    try {
      if (isPart(left)) removePart(left);
      else fs.rmdirSync(left);
    } catch {
      // Not empty, no folder, or no longer the one looked at.
    }
  }
}

// The kit, written by write() into a part folder of its own inside dir and
// put in place of the earlier kit there, or nothing at all: on any error
// the part folder goes, and so do the folders made for it. Runs saving into
// one folder take turns, and the first to save after a run killed in the
// middle of its moves puts the earlier kit back together. All of it runs
// without a pause, so a stop signal is handled before it starts or after it
// is done, never halfway. The folder is read again here, as it can have
// changed while the page was read.
async function saveKit(dir, write, way = keepWay(dir)) {
  const made = new Map();
  let unlock = null;
  let part = "";
  let earlier = null;
  try {
    // Resolved once, so a .. in --out cannot make mkdirSync report a folder
    // off the path removeMade walks and leave the run's own folder behind
    // while removing one that was already there. A mkdir that fails partway,
    // as on a full disk, reports nothing, so the first folder it would make
    // is found before.
    const target = path.resolve(dir);
    // Made again, and then this run's, when it goes while this run waits
    // for the lock, also when this run had made it before: two runs that
    // make the same new path at the same moment can each count part of it
    // as their own, and the one that fails removes that part. made holds each
    // folder this run has made, from `first`, the highest of them, down.
    const counted = (first) => {
      for (let at = target; first; at = path.dirname(at)) {
        made.set(at, folderId(at));
        if (plainPath(at) === plainPath(first) || path.dirname(at) === at) break;
      }
    };
    const makeFolder = () => {
      way.check();
      const missing = firstMissing(target);
      let first;
      try {
        first = fs.mkdirSync(target, { recursive: true });
      } catch (err) {
        counted(missing);
        throw err;
      }
      counted(first);
      if (first) way.keep();
    };
    makeFolder();
    // The wait yields to the event loop; the rest runs without a pause, so a
    // stop signal is handled before the save starts or after it is done,
    // never halfway. The folder is read here, under the lock, as the one
    // read before the page may be out of date now, and held since lock() made
    // the lock in it.
    unlock = await lock(dir, makeFolder, way);
    const files = path.join(dir, "files");
    way.check();
    putBack(dir);
    if (isFolder(files)) hold(files);
    earlier = earlierKit(inside(path.dirname(files)));
    part = makePart(dir);
    write(part, ownFiles(dir, earlier));
    way.check();
    putInPlace(dir, part, earlier);
    tidy(dir, part);
  } catch (err) {
    // Whether something else has the place of a folder the run works in,
    // which a step can also fail for in words of the system's.
    const lost = err.lost ? err.message : err.code ? lostWords(lostOn()) : "";
    err.message = named(err.message);
    if (part && !err.keepPart) removePart(part);
    for (const at of [...held.keys()]) letGo(at);
    if (unlock) unlock();
    removeMade(made);
    // The new kit is written beside the earlier one before it takes its
    // place, so a replacing run needs room for both. A disk or quota that
    // runs out is said plainly, and the earlier kit is untouched. One that
    // runs out before the folder was read here, at the lock, finds the
    // earlier kit by reading it now.
    if (err.code === "ENOSPC" || err.code === "EDQUOT") {
      let had = earlier;
      try {
        had = had || earlierKit(dir);
      } catch {
        // Not a kit: nothing to say about it.
      }
      const kept = had && !had.cut;
      throw new Error(`There is no room on the disk to write the new kit${kept ? " beside the earlier one" : ""} in ${dir}, so no kit was made.${kept ? " The earlier kit there is as it was." : ""}`);
    }
    // A process short of file descriptors, or a system short of them, as
    // it writes the kit.
    if (lost || (outOfFiles(err) && !err.keepPart)) throw new Error(`The new kit could not be written in ${dir}, as ${lost || SHORT[err.code]}. ${earlier && !earlier.cut ? "The earlier kit there is as it was." : "Nothing was saved there."}`);
    throw err;
  }
  for (const at of [...held.keys()]) letGo(at);
  unlock();
}

// The Latin letters that have no decomposition, which NFKD leaves as they
// are, are written as their usual ASCII letters. They were dropped with the
// letters of other scripts: Weiß Antiqua gave wei-antiqua-700.ttf and
// Kırmızı Sans k-rm-z-sans-700.ttf. Capitals are in lower case by then, ẞ
// as ß, and one of these letters with a mark has lost the mark, ǿ as ø.
const LATIN = { ß: "ss", ı: "i", ł: "l", ø: "o", æ: "ae", œ: "oe", đ: "d", ð: "d", þ: "th", ħ: "h", ŋ: "ng" };

// A text in plain ASCII, in lower case, its words joined by hyphens: empty
// for one with no ASCII letter or digit left, as a name written wholly in
// Thai, Devanagari or Han.
const ascii = (text) =>
  String(text || "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[ßıłøæœđðþħŋ]/g, (letter) => LATIN[letter])
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

const slug = (text) => ascii(text) || "font";

const weightText = ({ min, max }) => (min === max ? String(min) : `${min} ${max}`);

// Plain ASCII cut to a length that leaves a file name well under the 255
// bytes a disk allows: a font can give itself a name of any length. A slug
// is "font" where nothing is left.
const shortAscii = (text, most) => ascii(text).slice(0, most).replace(/-+$/, "");
const shortSlug = (text, most) => shortAscii(text, most) || "font";

// files/<family>-<weight or "variable">[-<style>][-italic].<format>, the
// style when it is more than a weight ("grid" in Geist Pixel Grid), and
// numbered when two files would still share a name (the latin and
// latin-ext parts of one weight, or two families with the same first 80
// characters) or a name a file of the user's has in the kit's files folder
// (own). A family whose name has no ASCII letter or digit left is "font"; a
// style with none is left out, where it gave a second "font", as
// font-700-font.ttf for a style written in Han.
function saveFiles(families, dir, own = []) {
  const taken = new Set(own.map((name) => name.toLowerCase()));
  // Where the kit's folder has no files folder yet, this one goes in as that
  // (putInPlace()), with the access any folder made there has.
  const files = path.join(dir, "files");
  if (held.has(path.join(path.dirname(dir), "files"))) makeOwnFolder(files);
  else makeFolderIn(files);
  for (const family of families) {
    // The words of the family's name, composed, as the words of a file's
    // style are: a file's own names are read composed (readable in sfnt.js),
    // and a name the page's CSS gives stays as the page wrote it. 0.1.6
    // compared the words in lower case but otherwise as written, so a style
    // word the file wrote composed and the CSS name decomposed went into the
    // file's name a second time: acme-italico-400-italico.ttf for the style
    // Itálico under the CSS name Acme Itálico.
    const named = new Set(words(family.name.normalize("NFC")).map((part) => part.toLowerCase()));
    for (const file of family.files) {
      // A variable file's style is only its default instance.
      const style = file.variable ? [] : styleWords(file.style).filter((word) => !named.has(word.normalize("NFC").toLowerCase()));
      const styled = style.length ? shortAscii(style.join(" "), 40) : "";
      const stem = `${shortSlug(family.name, 80)}-${file.variable ? "variable" : file.weight.min}${styled ? `-${styled}` : ""}${file.italic ? "-italic" : ""}`;
      let name = `${stem}.${file.format}`;
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${stem}-${n}.${file.format}`;
      taken.add(name.toLowerCase());
      writeFileIn(path.join(dir, "files", name), file.buffer);
      file.file = `files/${name}`;
      file.sha256 = sha256(file.buffer);
    }
  }
}

// A family's name as fonts.css writes it: a CSS string whose quote,
// backslash, control characters and characters that turn text around or do
// not show are escaped as CSS reads them back (lib/text.js cssString).
const quote = cssString;
// Generic families and system keywords stay bare: quoted, they would name a
// font called "sans-serif".
const cssName = (name) => (/^(-apple-system|BlinkMacSystemFont|system-ui|ui-[a-z-]+|serif|sans-serif|monospace|cursive|fantasy|emoji|math)$/i.test(name) ? name : quote(name));

// The weights a free family is loaded in: each weight the site uses, moved
// to the nearest one the family has.
function freeWeights(free, used) {
  const have = free.weights.length ? free.weights : [400];
  const pick = (w) => have.reduce((best, h) => (Math.abs(h - w) < Math.abs(best - w) ? h : best), have[0]);
  return [...new Set((used.length ? used : [400]).map(pick))].sort((a, b) => a - b);
}

// A family's name in an address of Google Fonts, its spaces as +.
const plus = (name) => encodeURIComponent(name).replace(/%20/g, "+");

function freeImports(picks) {
  const google = picks.filter(({ free }) => free.from === "Google Fonts");
  const lines = [];
  if (google.length) {
    const families = google.map(({ free, weights }) => `family=${plus(free.family)}:wght@${weights.join(";")}`);
    lines.push(`@import url("https://fonts.googleapis.com/css2?${families.join("&")}&display=swap");`);
  }
  for (const { free, weights } of picks.filter(({ free }) => free.from !== "Google Fonts")) {
    for (const w of weights) lines.push(`@import url("https://cdn.jsdelivr.net/npm/@fontsource/${encodeURIComponent(free.id)}/${w}.css");`);
  }
  return lines;
}

// The free family each role falls back to: the role's own family when it is
// open, else its first free match.
function freePick(family) {
  if (!family) return null;
  if (family.license.status === "open" && !family.system) return { name: family.name, own: true };
  const free = family.free[0];
  return free ? { name: free.family, free } : null;
}

// The free family a role's -free variable names in fonts.css, and what
// loads it there. A role's own open family is backed by its saved files.
// With none of them saved, as with --no-files, it is loaded from Google
// Fonts or Fontsource like any other free family, where the index lists it
// (free); one the index does not list is loaded by nothing (unloaded).
function freeInCss(family) {
  const pick = freePick(family);
  if (!pick || !pick.own || family.files.some((file) => file.file)) return pick;
  const free = family.listed && indexed(family.listed.id);
  return free ? { name: free.family, free } : { ...pick, unloaded: true };
}

// Whether the kit was made without its font files: some were read, and
// none was saved.
const withoutFiles = (families) => families.some((family) => family.files.length) && families.every((family) => family.files.every((file) => !file.file));

// The -free variables that name an open family of the site's that nothing
// in fonts.css loads, and how many families they name.
function unloadedFree(kit, byKey) {
  const roles = Object.entries(kit.roles).filter(([, info]) => (freeInCss(byKey.get(info.key)) || {}).unloaded);
  return { names: roles.map(([role]) => `--font-${role}-free`), families: new Set(roles.map(([, info]) => info.key)).size };
}
// named says that the text before it has named Google Fonts and
// Fontsource; otherwise it names them itself.
const unloadedText = ({ names, families }, loads, named) =>
  `${list(names)} ${names.length === 1 ? "names" : "name"} ${families === 1 ? "an open font of the site's that is" : "open fonts of the site's that are"} on neither${named ? "" : " Google Fonts nor Fontsource"}, so ${loads(families === 1 ? "it" : "them")}.`;

// Text as lines of a CSS comment, each at most 76 characters with the
// comment's indent.
const commentLines = (text) =>
  text
    .split(" ")
    .reduce((rows, word) => (rows.length && `${rows[rows.length - 1]} ${word}`.length <= 73 ? [...rows.slice(0, -1), `${rows[rows.length - 1]} ${word}`] : [...rows, word]), [])
    .map((row) => `   ${row}`);

// The page's address goes into a CSS comment, and the page sets it: a path,
// a redirect or a #fragment with */ in it would end the comment and put
// rules of the page's choosing, like an @import, at the top of fonts.css.
// Each * is written as %2A, which is the same address, so none can.
const inComment = (text) => String(text).replace(/\*/g, "%2A");

function writeCss(kit, families, dir) {
  const byKey = new Map(families.map((family) => [family.key, family]));
  const host = new URL(kit.url).hostname.replace(/^www\./, "");
  const picks = new Map();
  for (const role of Object.values(kit.roles)) {
    const pick = freeInCss(byKey.get(role.key));
    if (!pick || !pick.free) continue;
    const used = picks.get(pick.free.id) || { free: pick.free, used: new Set() };
    role.weights.forEach((w) => used.used.add(w));
    picks.set(pick.free.id, used);
  }
  const imports = freeImports([...picks.values()].map(({ free, used }) => ({ free, weights: freeWeights(free, [...used]) })));
  // A kit made without its font files has no @font-face rule, and the
  // comment says so, as fonts.css is taken as it is. It speaks of @import
  // lines only when there are some.
  const unloaded = unloadedFree(kit, byKey);
  // A kit with no font file of the page's at all, as for a site that draws
  // its text with the visitor's own fonts, or one whose files were none of
  // them usable, says that no rule follows.
  const none = families.every((family) => !family.files.length);
  const about = none
    ? commentLines(`No font file of the page's is in the kit, so no @font-face rule follows. --font-heading, --font-body, --font-button and --font-code are the site's own fonts; the -free ones are the closest free fonts${imports.length ? ", which the @import lines load from Google Fonts or Fontsource" : ""}. FONTS.md says how each one is licensed. */`)
    : withoutFiles(families)
      ? commentLines(
          `The font files were read but not saved, so no @font-face rule follows. --font-heading, --font-body, --font-button and --font-code are the site's own fonts; the -free ones are the closest free fonts${imports.length ? ", which the @import lines load from Google Fonts or Fontsource" : ""}.${unloaded.names.length ? ` ${unloadedText(unloaded, (it) => `nothing here loads ${it}`, imports.length > 0)}` : ""} FONTS.md says how each one is licensed. */`,
        )
      : // Each saved file: a file of the page's that was not read, as one
        // larger than a run reads of one, is not saved and has no rule.
        commentLines("Each saved font file has a @font-face rule below, under its family's name. --font-heading, --font-body, --font-button and --font-code are the site's own fonts; the -free ones are the closest free fonts. FONTS.md says how each one is licensed. */");
  const lines = [`/* Fonts of ${inComment(host)}, read from ${inComment(kit.url)} on ${kit.capturedAt.slice(0, 10)} by easyfontkit ${version}.`, ...about, "", ...imports];
  if (imports.length) lines.push("");
  for (const family of families) {
    for (const file of family.files.filter((f) => f.file)) {
      lines.push(
        "@font-face {",
        `  font-family: ${quote(family.name)};`,
        `  src: url("${file.file}") format("${file.format === "ttf" ? "truetype" : file.format === "otf" ? "opentype" : file.format}");`,
        `  font-weight: ${weightText(file.weight)};`,
        `  font-style: ${file.italic ? "italic" : "normal"};`,
        ...(file.unicodeRange ? [`  unicode-range: ${file.unicodeRange};`] : []),
        "  font-display: swap;",
        "}",
        "",
      );
    }
  }
  lines.push(":root {");
  for (const [role, info] of Object.entries(kit.roles)) {
    const family = byKey.get(info.key);
    const stack = parseStack(info.stack);
    const generic = GENERIC[family ? family.category : "sans"];
    const own = family && !family.system ? [quote(family.name), ...stack.filter((name) => !family.cssNames.some((css) => css.toLowerCase() === name.toLowerCase())).map(cssName)] : stack.map(cssName);
    if (!own.includes(generic)) own.push(generic);
    lines.push(`  --font-${role}: ${[...new Set(own)].join(", ")};`);
    const pick = freeInCss(family);
    if (pick) lines.push(`  --font-${role}-free: ${quote(pick.name)}, ${generic};`);
  }
  lines.push("}", "");
  writeFileIn(path.join(dir, "fonts.css"), lines.join("\n"));
}

const short = (text, n) => {
  const one = String(text || "").replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n - 1).trim()}…` : one;
};
const list = (items) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);

const sentence = (text) => {
  const one = String(text || "").trim();
  return one ? `${one.charAt(0).toUpperCase()}${one.slice(1)}${/[.!?]["”']?$/.test(one) ? "" : "."}` : "";
};

// The license of a family as FONTS.md writes it. The file's text, its
// license page and the reasoning, which can quote a name a file or a page
// gave, are set in as Markdown on one line (lib/text.js md, mdAddress and
// mdLine).
function licenseLine(family) {
  const l = family.license;
  if (family.system) return "None needed from the site: it sends no file and asks for a font already on the visitor's computer.";
  const head = { open: `Open${l.name ? `, ${md(l.name)}` : ""}.`, commercial: "Commercial.", unknown: "Unknown." }[l.status];
  // The file's own words say it best; the reasoning is given when they are
  // missing or when the call came from somewhere else.
  const fromText = /^the font file (says|names)/.test(l.basis);
  const parts = [head];
  if (!fromText || !l.text) parts.push(mdLine(sentence(l.basis)));
  if (l.text) parts.push(`The file says "${md(short(l.text, 200))}"${/[.!?]$/.test(short(l.text, 200)) ? "" : "."}`);
  if (l.url) parts.push(`License page: ${mdAddress(l.url)}`);
  return parts.join(" ");
}

function writeMarkdown(kit, families, dir) {
  const byKey = new Map(families.map((family) => [family.key, family]));
  const host = new URL(kit.url).hostname.replace(/^www\./, "");
  // Every text from outside, a page's or a font file's, is set in on one
  // line with its control characters and the characters that do not show
  // left out and Markdown's own characters escaped, an address in angle
  // brackets as the browser writes it (lib/text.js), so no name can add a
  // heading, a link, a table cell or a line, or reach a terminal that shows
  // the file as a control (kit lessons 3.18).
  const lines = [`# Fonts of ${md(host)}`, "", `Read from ${mdAddress(kit.url)} on ${kit.capturedAt.slice(0, 10)} by easyfontkit ${version}.`, ""];
  const roles = Object.entries(kit.roles);
  if (roles.length) {
    lines.push("| Role | Font | Weights | License | Closest free font |", "| --- | --- | --- | --- | --- |");
    for (const [role, info] of roles) {
      const family = byKey.get(info.key);
      const pick = freePick(family);
      const free = !pick ? "" : pick.own ? "itself" : md(pick.name);
      const also = info.also.length ? `, also ${list(info.also.map(md))}` : "";
      lines.push(`| ${ROLE_NAMES[role]} | ${md(info.family)}${info.italic ? " (italic)" : ""}${also} | ${info.weights.join(", ")} | ${STATUS[family.license.status]} | ${free} |`);
    }
  } else {
    lines.push("No text was found in headings, body text, buttons or code.");
  }
  const section = (family) => {
    lines.push("", `## ${md(family.name)}`, "");
    if (family.roles.length) lines.push(`- Used for: ${list(family.roles.map((role) => ROLE_WORDS[role]))}`);
    else lines.push("- Loaded by the page, but not drawn in its headings, body text, buttons or code");
    if (family.system) {
      lines.push(`- CSS: ${codeSpan(family.stack)}`);
      if (family.drawnWith) lines.push(`- Drawn here with ${md(family.drawnWith)}; each visitor gets their own system's font`);
    } else {
      // A CSS name is the family's name when the two are one text composed:
      // a file's own name is read composed, and the page's CSS may write the
      // same name decomposed. 0.1.6, which read no name written decomposed,
      // wrote a CSS name line that looked like the family's name where the
      // file wrote the name composed. A family named by a CSS name has that
      // name as the page wrote it, so the family's name is composed here too.
      const one = family.name.normalize("NFC");
      if (family.cssNames.length && !family.cssNames.every((name) => name.normalize("NFC") === one)) lines.push(`- CSS name: ${family.cssNames.map(md).join(", ")}`);
      const service = SOURCE_NAMES[family.source];
      lines.push(`- Served from: ${service && family.host ? `${service} (${md(family.host)})` : family.host ? md(family.host) : service || "unknown"}`);
      if (family.license.maker) lines.push(`- Maker: ${md(family.license.maker)}`);
      if (family.license.designer && family.license.designer !== family.license.maker) lines.push(`- Designer: ${md(family.license.designer)}`);
      if (family.license.copyright) lines.push(`- Copyright: ${md(short(family.license.copyright, 160))}`);
    }
    lines.push(`- License: ${licenseLine(family)}`);
    if (family.files.length) {
      const saved = family.files.map((file) => `${file.file ? md(file.file) : mdAddress(file.url)} (${file.variable ? `variable, weights ${file.weight.min} to ${file.weight.max}` : `weight ${file.weight.min}`}${file.italic ? ", italic" : ""}, ${Math.round(file.bytes / 1024)} KB)`);
      lines.push(`- Files: ${saved.join("; ")}`);
    } else if (family.missing) {
      lines.push("- Files: Chrome drew with it, but its file was not caught");
    } else if (family.notLoaded || family.notUsable) {
      const why = [
        ...(family.notLoaded ? [`${list(family.notLoaded.map(mdAddress))} did not load while the page was read`] : []),
        ...(family.notUsable ? [`${list(family.notUsable.map(mdAddress))} ${family.notUsable.length === 1 ? "was not a usable font file" : "were not usable font files"}`] : []),
        ...(family.notRead ? [`${list(family.notRead.map(mdAddress))} ${family.notRead.length === 1 ? "was" : "were"} not read`] : []),
      ];
      lines.push(`- Files: none read, as ${why.join(", and ")}`);
    } else if (family.notRead) {
      lines.push(`- Files: not read: ${list(family.notRead.map(mdAddress))}`);
    }
    if (family.listed && family.license.status === "open") lines.push(`- Also on ${family.listed.from}: ${family.listed.from === "Google Fonts" ? `https://fonts.google.com/specimen/${plus(family.listed.family)}` : `https://fontsource.org/fonts/${encodeURIComponent(family.listed.id)}`}`);
    if (family.free.length) {
      lines.push("- Closest free fonts:");
      for (const free of family.free) lines.push(`  - ${md(free.family)} (${free.from}, ${md(free.license)}): ${md(free.basis)}`);
    }
  };
  const drawn = families.filter((family) => family.roles.length);
  const others = families.filter((family) => !family.roles.length);
  drawn.forEach(section);
  if (others.length) {
    lines.push("", "## Other fonts the page loads", "", "These files were loaded too, but none of the text read above was drawn with them: icon fonts, or text further from the usual places.");
    others.forEach(section);
  }
  // A kit made without its font files says so, as fonts.css then declares
  // none of them. When nothing loads any of its -free fonts, it does not
  // say they are loaded from Google Fonts or Fontsource.
  const saved = !withoutFiles(families);
  const unloaded = unloadedFree(kit, byKey);
  const fromLibraries = !unloaded.names.length || Object.values(kit.roles).some((info) => (freeInCss(byKey.get(info.key)) || {}).free);
  lines.push(
    "",
    "## How to use",
    "",
    families.every((family) => !family.files.length)
      ? "fonts.css sets a variable per role. No font file of the page's is in the kit, so it declares none:"
      : saved
        ? "fonts.css declares every saved file under its family's name and sets a variable per role. Keep it next to the files folder:"
        : "fonts.css sets a variable per role. The font files were not saved, so it declares none of them:",
    "",
    "```css",
    '@import "fonts.css";',
    "h1, h2, h3 { font-family: var(--font-heading); }",
    "body { font-family: var(--font-body); }",
    "```",
    "",
    `\`--font-heading\` and the others are the site's own fonts. \`--font-heading-free\` and the other -free variables are the closest free fonts${fromLibraries ? ", loaded from Google Fonts or Fontsource" : ""}.${unloaded.names.length ? ` ${unloadedText({ ...unloaded, names: unloaded.names.map((name) => `\`${name}\``) }, (it) => `fonts.css does not load ${it}`, fromLibraries)}` : ""} A commercial font is licensed by its maker, and the site's license does not carry over to other uses.`,
  );
  if (kit.notes.length) lines.push("", "## Notes", "", ...kit.notes.map((note) => `- ${mdLine(note)}`));
  writeFileIn(path.join(dir, "FONTS.md"), lines.join("\n") + "\n");
}

function publicFamily(family) {
  return {
    ...family,
    files: family.files.map((file) => ({
      file: file.file || "",
      url: file.url,
      format: file.format,
      weight: file.weight,
      style: file.style,
      italic: file.italic,
      variable: file.variable,
      unicodeRange: file.unicodeRange,
      bytes: file.bytes,
      ...(file.sha256 ? { sha256: file.sha256 } : {}),
    })),
  };
}

// A request never carries the address's #fragment, so a change in that
// alone is not a move to another page.
const bare = (address) => address.replace(/#.*$/s, "");

// Who a message is about: the address asked, as it was given, and when the
// page moved on from it, by a redirect, a script or a meta refresh, the
// address it went to. That is told against the address of the first
// request Chrome sent for the page (first), not the one asked: Chrome
// writes some characters of an address otherwise than Node does, like a |
// in its path. When Chrome sent none, the page did not move.
function where(asked, to, first) {
  return to && first && bare(to) !== bare(first) ? `${asked} led to ${to}, which` : asked;
}

const httpStatus = (status) => `HTTP ${status}${STATUS_CODES[status] ? ` ${STATUS_CODES[status]}` : ""}`;

// A bot check served instead of the page, by its title, which can be of any
// length, and the error status it often comes with.
function botCheck(asked, { pageUrl, first, challenge, answer }) {
  return `${where(asked, pageUrl, first)} answered with a bot check ("${short(told(challenge, asked, pageUrl), 100)}")${answer.status >= 400 ? `, ${httpStatus(answer.status)},` : ""} instead of its page, so no kit was made. Open the site in a normal browser and try again later.`;
}

// A page that answers with an error status, after any redirects, is not the
// page that was asked for, and its fonts are often only the browser's
// defaults. What to try next depends on the status.
function errorPage(asked, { answer: { status, url }, first }) {
  const next =
    status >= 500 || status === 408 || status === 429
      ? "The site may be down or busy; try again later."
      : status === 401 || status === 403
        ? "The page may need a login, or the site may turn away headless browsers; check the page in a normal browser."
        : "Give the address of a page that loads without an error, like the site's home page.";
  return `${where(asked, url, first)} answered with an error, ${httpStatus(status)}, so no kit was made. ${next}`;
}

// A page that moved itself on to an address that could not be opened at
// all ends on the browser's own error page, whose fonts are the browser's.
// A redirect can also lead to a server that takes the connection and never
// answers. In a redirect loop every address answers, and Chrome gives up at
// whichever one it has reached, so the one to name is the one asked.
function notOpened(asked, { failed: { url, error, noAnswer }, first }, { sandboxed = false } = {}) {
  if (noAnswer) return `${where(asked, url, first)} did not answer in ${noAnswer} s, so no kit was made. The site may be down or slow; try again later, or give it more time with --timeout.`;
  if (error === "net::ERR_TOO_MANY_REDIRECTS") return `Could not open ${asked}: ${error}`;
  // A redirect to an address that is not a web address, as mailto:, which
  // the browser hands to a program of the machine instead of a page: on
  // Linux to the stand-ins, which start nothing, and elsewhere, or from a
  // browser in a sandbox of its own, as one installed as a snap or a
  // Flatpak, to the system, which can open it (see triedNotes).
  if (handedOut(url)) {
    const reached = !STAND_INS || sandboxed ? ", and the system may have opened it with a program of its own, such as the mail program" : "";
    return `${where(asked, url, first)} is not a web address, so no kit was made${reached}. Give the address of a page of the site itself.`;
  }
  return `${where(asked, url, first)} could not be opened${error ? ` (${error})` : ""}, so no kit was made. Check the page in a normal browser.`;
}

// A page that led to an address the run's rule does not take (why, see
// rule.js), by a redirect, a script or a refresh: the kit's proxy kept the
// browser from it, which shows the proxy's empty answer or its own error
// page in the page's place.
const keptOut = (asked, to, why) => `${asked} led to ${to}, which ${why}, so no kit was made.`;

// The settings that name a proxy for programs to reach the web through, as
// a network that reaches the web only through one gives them, which the
// kit does not use since 0.2.2: its browser goes through the kit's own
// proxy, which connects to each site itself (see proxy.js).
const PROXY_SETTINGS = ["https_proxy", "HTTPS_PROXY", "http_proxy", "HTTP_PROXY", "all_proxy", "ALL_PROXY"];

// What the address given did that such a network makes it do: no name is
// found, no connection is made, or no answer comes.
const UNREACHED = /net::ERR_(NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED|CONNECTION_[A-Z_]+|ADDRESS_UNREACHABLE|INTERNET_DISCONNECTED|TIMED_OUT|EMPTY_RESPONSE)$|: no answer in \d+ s\. |whose name could not be looked up, so no kit was made\.$/;

// A message that says the address given could not be reached, with the
// word, when one of those settings is given, that the kit does not use the
// proxy it names; the setting's value is not said, as it can hold a
// password. An address of this machine or of a private network by its form,
// as a server under development that is not running, gets no such word.
function notThroughProxy(message, url) {
  const name = PROXY_SETTINGS.find((one) => process.env[one]);
  if (!name || !UNREACHED.test(message) || notPublicByForm(new URL(url))) return message;
  return `${message}${/[.!?]$/.test(message) ? "" : "."} easyfontkit does not use the proxy ${name} names: its browser connects to each site itself, so on a network that reaches the web only through that proxy, no site can be read.`;
}

// The notes on the addresses that are not web addresses the page tried to
// open, three of them, each once, and how many more there were. One the
// guard cancelled, or a window the page asked for, was not opened on any
// system. On Linux the rest, as the first address of a frame, found a
// session bus where nothing listens and the browser's stand-ins, unless the
// browser runs in a sandbox of its own (sandboxed), as one installed as a
// snap or a Flatpak, which may not take them; on macOS and Windows the
// browser hands those to the system, which can open them with a program of
// its own (opened), and they are named before the others, so a note says
// that the system may have opened one. Among those and among the others the
// addresses go by their text, and the first three are named: several
// sessions of the browser tell of what a page tried, in an order a busy
// machine can change. An address tried in more than one way is noted by
// the way that went furthest: one the browser began to go to (started), as
// a frame's first address, reached it, also when the guard cancelled a
// move of the page's to the same address. The rest are counted as at least
// so many when the page tried more addresses than a run keeps (more).
function triedNotes(tried = [], { sandboxed = false, more = false } = {}) {
  const rank = { asked: 0, cancelled: 1, window: 2, started: 3 };
  const byAddress = new Map();
  for (const one of tried) {
    const known = byAddress.get(one.url);
    if (!known || rank[one.how] > rank[known.how]) byAddress.set(one.url, one);
  }
  const opened = ({ how }) => (!STAND_INS || sandboxed) && how !== "cancelled" && how !== "window";
  const list = [...byAddress.values()].sort((a, b) => opened(b) - opened(a) || byText(a.url, b.url));
  const notes = list.slice(0, 3).map(({ url, how }) => {
    if (!opened({ how })) return `The page tried to open ${url}, which is not a web address: it was not opened.`;
    if (sandboxed) return `The page tried to open ${url}, which is not a web address, in a way easyfontkit may not stop in a browser installed as a snap or a Flatpak, so the system may have opened it with a program of its own, such as the mail program.`;
    return `The page tried to open ${url}, which is not a web address, in a way easyfontkit stops only on Linux, so the system may have opened it with a program of its own, such as the mail program.`;
  });
  const others = list.length - 3;
  if (others > 0) notes.push(`It tried ${more ? "at least " : ""}${others} more ${others === 1 ? "address that is not a web address" : "addresses that are not web addresses"} as well.`);
  return notes;
}

// How a note opens on a font file: by its address, or a font given as a
// data: address, or made as a blob: address, by its label, "A font the page
// gave as a data: address (font/woff2, 3 KB)".
const opening = (label) => String(label).replace(/^a font /, "A font ");

// The notes on the font files a run did not read (scan.unread), as the
// page's had come to more than a run keeps of them, a file to more than it
// reads of one, or the browser no longer held them: for each of those, the
// first of them by address, or key, as text, and how many there were. Which
// one a note names does not follow the order the files came in. A label
// follows from its address or key (scan.js readFiles), so the label only
// makes the order total.
function unreadNotes(unread = []) {
  const notes = [];
  for (const why of Object.keys(UNREAD)) {
    const these = unread.filter((one) => one.why === why);
    if (!these.length) continue;
    const [first] = [...these].sort((a, b) => byText(a.url, b.url) || byText(a.label, b.label));
    if (these.length > 1) notes.push(`${these.length} font files, the first of them ${first.label}, were not read, as ${UNREAD[why][1]}.`);
    else notes.push(`${/^(data|blob):/.test(first.url) ? opening(first.label) : `The font file ${first.label}`} was not read, as ${UNREAD[why][0]}.`);
  }
  return notes;
}

// The notes on the font files that came and were not usable (scan.skipped),
// by address, or key, and then by label and reason as text, as readFiles
// gives them: in whatever order the list stands, the notes are the same. A
// label follows from its address or key, so the label only makes the order
// total; an address can come with two reasons, as two answers of it can.
function skippedNotes(skipped = []) {
  const ordered = [...skipped].sort((a, b) => byText(a.url, b.url) || byText(a.label, b.label) || byText(a.reason, b.reason));
  return ordered.map((one) => `${opening(one.label || one.url)} was not ${one.outside ? "reached" : "a usable font file"}: ${one.reason}.`);
}

// A page that moved itself on to about:blank shows nothing, and the font
// files it had loaded before it went are not the fonts of a page.
function wentBlank(asked, { pageUrl, first, left }) {
  return `${where(asked, pageUrl, first)} moved itself on to ${left}, an empty page, so no kit was made. Check the page in a normal browser.`;
}

// A page that did not draw, so that it could not be scrolled: mostly one
// that waits for a style sheet that does not come, which holds back the
// fonts it asks for too. Read as it stands, it would give the browser's
// default fonts. And a page that lost one of its style sheets while it was
// read, its connection closed under it with one of the errors such a close
// gives (error, see scan.js scanPage): read without that sheet, the page
// may not draw the fonts it asks for, while other sheets of the page can
// still give some.
function stalledPage(asked, { pageUrl, first, stalled: { sheet, error } }) {
  if (error) return `${where(asked, pageUrl, first)} lost its style sheet ${sheet} while it was read (${error}), so no kit was made: read without it, the page may not draw the fonts it asks for. Try again, or check the page in a normal browser.`;
  const what = sheet ? `stayed blank: it waits for its style sheet ${sheet}, which did not come` : "stopped answering the browser while it was read";
  return `${where(asked, pageUrl, first)} ${what}, so no kit was made. Try again later, or check the page in a normal browser.`;
}

// The notes on the style sheets of the page that did not load while it was
// read, lost with an error that leaves a kit or still on their way when the
// read ended, with no error then (scan.lost, see scan.js lostSheets): the
// page read was drawn without them, so fonts they ask for may be missing
// from the kit, as a font file that did not load is missing. Each sheet
// once, with the least of its errors, by address as text whatever order the
// list stands in, three named and the rest counted.
function lostNotes(lost = []) {
  const bySheet = new Map();
  const ordered = [...lost].sort((a, b) => byText(a.sheet, b.sheet) || byText(a.error, b.error) || byText(a.blocked || "", b.blocked || ""));
  for (const one of ordered) if (!bySheet.has(one.sheet)) bySheet.set(one.sheet, one);
  const sheets = [...bySheet.values()];
  const notes = sheets.slice(0, 3).map(({ sheet, error, blocked, outside }) => {
    const why = outside ? `it ${outside}` : [error, blocked ? `blocked: ${blocked}` : ""].filter(Boolean).join(", ");
    return `The style sheet ${sheet} did not load while the page was read${why ? ` (${why})` : ""}: fonts it asks for may be missing from the kit.`;
  });
  const others = sheets.length - 3;
  if (others > 0) notes.push(`${others} more of the page's style sheets did not load while it was read.`);
  return notes;
}

// The notes on the scripts of the page, and the data its scripts asked for,
// that the browser lost as their connections were closed under it
// (scan.scripts, see scan.js lostScripts): what such a script builds was not
// on the page as it was read, so the fonts it uses may be missing from the
// kit, and another run may get them. The kit is made all the same: a page
// can lose a script it does not need, as a tracker's. Each address once,
// with the least of its errors, by address as text whatever order the list
// stands in, three named and the rest counted.
function scriptNotes(lost = []) {
  const byAddress = new Map();
  const ordered = [...lost].sort((a, b) => byText(a.url, b.url) || byText(a.error, b.error) || byText(a.kind, b.kind));
  for (const one of ordered) if (!byAddress.has(one.url)) byAddress.set(one.url, one);
  const all = [...byAddress.values()];
  const notes = all.slice(0, 3).map(({ url, kind, error }) =>
    kind === "script"
      ? `The script ${url} did not load while the page was read (${error}): fonts of what it puts on the page may be missing from the kit. Run easyfontkit again.`
      : `The data ${url} that a script of the page asked for did not load while the page was read (${error}): fonts of what the script makes of it may be missing from the kit. Run easyfontkit again.`,
  );
  const others = all.length - 3;
  if (others > 0) notes.push(`${others} more of the page's scripts and data did not load while it was read.`);
  return notes;
}

// A page that showed no text and loaded no fonts after it lost a script, or
// data its script asked for, as their connections were closed under it: the
// least such address by text is named, as the page may show text with it.
function lostAll(asked, { pageUrl, first, scripts: [{ url, kind, error }] }) {
  const what = kind === "script" ? `its script ${url}` : `the data ${url} its script asked for`;
  return `${where(asked, pageUrl, first)} lost ${what} while it was read (${error}), so no kit was made: read without it, the page showed no text and loaded no fonts. Try again, or check the page in a normal browser.`;
}

// A count of pixels written with commas between groups of three digits, as
// 18,164.
const pixels = (count) => String(Math.round(count)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

// The note on a page the walk left with content below it (scan.walked, see
// scan.js walk), for lack of time, at the most screens it scrolls, or where
// the page stopped moving, as when its script stops it on the way down:
// fonts used only further down may be missing from the kit. Where the walk
// ended in an element of the page that scrolls inside it, the note names
// that element by what tells it (walked.element) and gives its figures. A
// page whose window did not move and says the wheel cannot move it gets
// none, as a visitor cannot scroll it either.
function walkNotes(walked) {
  if (!walked || !walked.stopped) return [];
  const { stopped, down, height, element } = walked;
  if (element) {
    if (stopped === "time") return [`The run's time ran short before the element ${element}, which scrolls inside the page, was scrolled to its end (read down to ${pixels(down)} of its ${pixels(height)} pixels): fonts used only further down in it may be missing from the kit. Give it more time with --timeout.`];
    if (stopped === "wheel") return [`The element ${element}, which scrolls inside the page, stopped moving before its end (read down to ${pixels(down)} of its ${pixels(height)} pixels), as when the page's script stops it on the way down: fonts used only further down in it may be missing from the kit.`];
    return [`The run scrolls at most ${SCREENS} screens, of the page and of the elements that scroll inside it, which took it ${pixels(down)} of the ${pixels(height)} pixels of the element ${element} down: fonts used only further down in it may be missing from the kit.`];
  }
  if (stopped === "time") return [`The run's time ran short before the page was scrolled to its end (read down to ${pixels(down)} of ${pixels(height)} pixels): fonts used only further down may be missing from the kit. Give it more time with --timeout.`];
  if (stopped === "wheel") return [`The page stopped scrolling before its end (read down to ${pixels(down)} of ${pixels(height)} pixels), as when its script stops it on the way down: fonts used only further down may be missing from the kit.`];
  return [`The run scrolls at most ${SCREENS} screens, which took it ${pixels(down)} of the page's ${pixels(height)} pixels down: fonts used only further down may be missing from the kit.`];
}

// A page whose process crashed while it was read, as one can that runs out
// of memory, one that loads very large files on a machine or in a job held
// to a memory limit, or one whose own scripts use more than the browser
// gives a page, or one that holds more than the browser can handle, as a
// page whose text asks for families of some 65000 @font-face rules does,
// with gigabytes free. The browser does not say why. Another try gives the
// same when the page itself is the cause, and may help once more memory is
// free otherwise, which the run cannot tell, so the message offers none.
function crashedPage(asked) {
  return `The browser's page crashed while ${asked} was read, so no kit was made. A page can crash when it runs out of memory, as one that loads very large files on a machine or in a job held to a memory limit, or one whose own scripts use more than the browser gives a page, or when it holds more than the browser can handle.`;
}

// The runs going on in this process, for a stop signal, and whether one has
// come: a run waiting for another to let go of a folder's lock gives up at
// once when it has, so the folder is left as it was.
const runs = new Set();
let stopping = false;

// The kit of a website, made or refused. The address given and every other is
// told without a user name and a password in it, in the lines of the log, in
// what a run throws and in the kit (see signed.js).
function makeFontKit(rawUrl, options = {}) {
  const { log } = options;
  return runWith([rawUrl], () => readFonts(rawUrl, { ...options, ...(log ? { log: (said) => log(line(said)) } : {}) }));
}

// What was read of a page, told so before anything is made of it: a font's
// name, its key and the name of its file can come from an address, and the
// page's rules, the browser's faces and the files are matched by theirs. A
// file's bytes, and what they say, stay as they are.
function toldScan({ files, labels, ...read }, ...given) {
  return { ...told(read, ...given), labels, files: files.map((file) => ({ ...file, urls: [...new Set(told(file.urls, ...given))] })) };
}

async function readFonts(rawUrl, { dir, files = true, timeLimit = 120_000, log = () => {} } = {}) {
  setTimeLimit(timeLimit);
  // MAKERSMCP_REFUSE_ADDRESSES, a value of which that does not parse ends
  // the run here, before any work, as it ends the command as it takes its
  // parameters (easyfontkit.js main).
  const refused = refusedAddresses();
  const url = normalizeUrl(rawUrl);
  // The folder by default is named from the host (lib/address.js
  // defaultFolder()), as build() counts its name. One given with .. in it is
  // read as its text says, a name before a .. left out with it, so the folder
  // looked at below is the one the kit is saved in: the system reads such a
  // name all the same, and follows it where it is a link, or refuses the
  // whole path for it.
  const target = dir ? (/(^|[\\/])\.\.([\\/]|$)/.test(dir) ? path.normalize(dir) : dir) : defaultFolder(url);
  // A relative --out, as the default is, names a folder in the one the run
  // was started in. When that folder was removed before the run started,
  // as from another shell, or the system does not give its path, the run
  // stops before anything else and says to give full paths, which do not
  // need it: --out, and TMPDIR when that is relative too (see launch). The
  // command asks as it takes its parameters (easyfontkit.js folderTooLong()).
  if (!path.isAbsolute(target)) {
    try {
      process.cwd();
    } catch (err) {
      throw new Error(startMessage(err.code));
    }
  }
  // Refused before the page is read: a folder of someone else's, or one
  // this user cannot write in. The way to it is kept from here on, so the kit
  // goes to the folder looked at here, however long the page takes.
  const way = keepWay(target);
  const earlier = checkFolder(target, way);
  // This machine's network interfaces, whose addresses the rule refuses
  // away from the address given (rule.js ownIp): where the system does not
  // let them be read, no address could be told from one of this machine's.
  const unread = interfacesUnread();
  if (unread) {
    throw new Error(`This machine's network interfaces could not be read: ${SHORT[unread.code] || unread.words}. Without them easyfontkit cannot tell this machine's own addresses from those on the public internet, so no kit was made.${SHORT[unread.code] ? "" : " Run it where the system lets a program read them: on Linux, a service needs AF_NETLINK among its RestrictAddressFamilies."}`);
  }
  const run = { dir: target, earlier: Boolean(earlier && !earlier.cut) };
  runs.add(run);
  try {
    // The rule for every address the browser may reach, and the address
    // given held to it first: it is opened whatever its host and port, but
    // where MAKERSMCP_REFUSE_ADDRESSES refuses it, its name answers with
    // addresses that mix, or it is on the host of Chrome's own reports.
    const rule = ruleFor(url, { refused });
    const why = await rule.judge(url);
    if (why) throw new Error(notThroughProxy(`${url} ${why}, so no kit was made.`, url));
    let scan;
    const chrome = await launch(SCREEN, { rule });
    const sandboxed = Boolean(chrome.sandboxed);
    let cdp;
    let crashed = false;
    try {
      cdp = await openPage(chrome, SCREEN);
      // A stop signal that comes once the page has crashed says that (see
      // stopRuns), as the run fails for it whatever comes after: where a
      // job is held to a memory limit, the system can stop the whole job
      // right after it ends the page.
      if (cdp.crashing) cdp.crashing.then(() => (run.crashed = line(crashedPage(url))));
      scan = await scanPage(cdp, url, log);
      // A browser that stopped answering, or quit, while the page was read
      // ends the run whatever the reading made of it: the server or the page
      // that seemed not to answer was the browser, and a role or a file read
      // after it stopped is missing. So does a page that crashed.
      if (cdp.lost) throw cdp.lost;
      if (cdp.crashed) throw cdp.crashed;
    } catch (err) {
      const why = (cdp && (cdp.lost || cdp.crashed)) || err;
      crashed = Boolean(why.crashed);
      if (why.errorText || why.noAnswer) throw new Error(notThroughProxy(why.message, url));
      throw why.crashed ? new Error(crashedPage(url)) : stoppedAnswering(chrome.name, why);
    } finally {
      if (cdp) cdp.close();
      // A page that crashed is said at once, and its browser is closed
      // after, which takes a few seconds, in which such a stop can come: the
      // process ends once it is closed, or at the stop, which kills it
      // (stopRuns) and ends the process with the run's exit code, 1.
      if (crashed) chrome.close().catch(() => {});
      else await chrome.close();
    }
    // Nothing waits from here to the end.
    // Where the page ended, held to the rule: an address it was kept from is
    // told by the rule's words, not as one that answered with an error (the
    // proxy's own 403) or could not be opened.
    const ended = scan.failed ? scan.failed.url : scan.answer.status >= 400 ? scan.answer.url : "";
    const barred = ended ? await rule.judge(ended) : "";
    if (barred) throw new Error(keptOut(url, ended, barred));
    if (scan.challenge) throw new Error(botCheck(url, scan));
    if (scan.answer.status >= 400) throw new Error(errorPage(url, scan));
    if (scan.failed) throw new Error(notOpened(url, scan, { sandboxed }));
    if (scan.left) throw new Error(wentBlank(url, scan));
    if (scan.stalled) throw new Error(stalledPage(url, scan));
    // A page none of whose text was read in the run's time is not one that
    // has none.
    if (!Object.keys(scan.roles).length && scan.cut.length) {
      throw new Error(`The run's time ran out before the text of ${scan.pageUrl} could be read, so no kit was made. The machine or the site may be slow; try again, or give it more time with --timeout.`);
    }
    if (!Object.keys(scan.roles).length && !scan.files.length) {
      if (scan.scripts && scan.scripts.length) throw new Error(lostAll(url, scan));
      throw new Error(`${scan.pageUrl} showed no text and loaded no fonts, so nothing was read. The site may turn away headless browsers; check the page in a normal browser.`);
    }
    log("Reading the font files");
    const given = [url, scan.pageUrl];
    scan = toldScan(scan, ...given);
    const built = buildFamilies(scan);
    let kit;
    await saveKit(target, (part, own) => {
      if (files) saveFiles(built.families, part, own);
      const notes = [...built.notes];
      notes.push(...skippedNotes(scan.skipped));
      notes.push(...unreadNotes(scan.unread));
      notes.push(...lostNotes(scan.lost));
      notes.push(...scriptNotes(scan.scripts));
      notes.push(...triedNotes(scan.tried, { sandboxed, more: scan.triedMore }));
      // What else the page had the browser ask for and the kit's proxy
      // refused: a font file or a style sheet has its own note above.
      const known = new Set([...scan.skipped.flatMap((one) => [one.url, one.outside]), ...(scan.lost || []).map((one) => one.sheet)].filter((address) => /^https?:/i.test(address)).map((address) => askedAs(new URL(address))));
      notes.push(...proxyNotes(chrome.proxy.refused.filter(({ what }) => !known.has(what)), chrome.proxy.refusedMore));
      notes.push(...walkNotes(scan.walked));
      if (scan.cut.length) notes.push(`The run's time ran out before the ${list(scan.cut.map((role) => ROLE_WORDS[role]))} could be read: give it more time with --timeout.`);
      if (!files) notes.push("Run with --no-files: the font files were read but not saved.");
      kit = told({
        version: 1,
        url: scan.pageUrl,
        capturedAt: new Date().toISOString(),
        generator: `easyfontkit ${version}`,
        roles: built.roles,
        families: built.families.map(publicFamily),
        notes: notes.map(line),
      }, ...given);
      // Each character that acts on a terminal or hides in text as a \u
      // escape, as on stdout (lib/text.js toJson): the file reads back the
      // same.
      writeFileIn(path.join(part, "fonts.json"), `${toJson(kit, 2)}\n`);
      writeMarkdown(kit, kit.families, part);
      writeCss(kit, kit.families, part);
    }, way);
    // With how many of the page's font files were not read, which the notes
    // name.
    return { dir: target, kit, unread: scan.unread.length };
  } finally {
    runs.delete(run);
  }
}

// For a process that is being stopped: the runs going on, none of which
// has written anything yet, each with the message on its page when that
// has crashed (crashed), and their browsers, which are killed at once,
// those of runs that have ended too.
function stopRuns() {
  stopping = true;
  const stopped = [...runs];
  runs.clear();
  killBrowsers();
  return stopped;
}

module.exports = { makeFontKit, normalizeUrl, prepareDir, earlierKit, saveKit, plainPath, makeFolderIn, writeFileIn, startMessage, stopRuns, slug, triedNotes, unreadNotes, skippedNotes, lostNotes, scriptNotes, walkNotes };
