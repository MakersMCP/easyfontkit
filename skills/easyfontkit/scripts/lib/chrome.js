"use strict";

// The browser: a Chrome, Chromium, Edge or Brave already on this machine,
// started headless with a throwaway profile and driven over the DevTools
// protocol on a pipe, its file descriptors 3 and 4. It opens no port, so no
// other program on the machine can read or drive it. Everything it asks the
// network for goes through the kit's own proxy (lib/proxy.js), which holds
// each request to the run's rule for addresses (lib/rule.js). No browser is
// downloaded, and the one started downloads none of its components.

const crypto = require("crypto");
const dgram = require("dgram");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { timeLeft, sleep } = require("./time");
const { startProxy, keyOf, OWN_NAME } = require("./proxy");
const { REPORTS_HOST, UNRESOLVED } = require("./rule");
const { NOTHING, SHORT, chromePlace, findChrome, cannotStart, couldNotStart, endedEarly, worded, ownSandbox, lowLimits } = require("./programs");
const { wholePath } = require("./program");
const { cut } = require("./params");
const { signIns } = require("./signin");
const { othersRename, makeTemp, isMade, isOurs, forgetTemp } = require("./temp");

// The browsers this process has started and not closed yet, each with its
// profile, from the moment it is spawned.
const open = new Set();

// The programs Chrome on Linux hands an address it does not open itself to,
// such as mailto:, news: and snews:, without asking, when it finds no
// desktop portal to hand it to over the session bus: xdg-settings, which it
// asks first whether it is itself the program for such addresses, then
// xdg-email for mailto: and xdg-open for the rest, and the browsers
// xdg-open goes on to. It finds each by its name on PATH. On macOS and
// Windows it asks the system instead.
const HANDLERS = ["xdg-open", "xdg-email", "xdg-settings", "x-www-browser", "www-browser", "sensible-browser"];
const STAND_INS = process.platform !== "darwin" && process.platform !== "win32";

// The temp folder holds the browser's profile, easyfontkit-chrome- and the
// 6 characters mkdtemp adds, and the longest path easyfontkit makes in it
// is a stand-in's, stand-ins/sensible-browser (standIns()): 53 bytes past
// the temp folder's own path, which leaves the temp folder 4042 of the 4095
// bytes Linux takes in a path, the system's temp folder judged by its whole
// path. The links to the entries of the user's own config folder are left
// out where their names do not fit (downloadsIn()), and the browser makes
// its own files from inside the profile where its path is long (tempOf()).
// A longer temp folder is refused as the run takes its parameters, where
// until 0.2.1 the run was refused only as it made the profile, once a
// --params-once file was gone (tempTooLong()).
const PROFILE_ROOM = 1 + "easyfontkit-chrome-".length + 6 + "/stand-ins/".length + Math.max(...HANDLERS.map((name) => name.length));
const TEMP_MOST = 4095 - PROFILE_ROOM;

// The variable the temp folder comes from, as Node's os.tmpdir() reads
// them: the first that is set, else the one that would set it.
const TEMP_NAMES = process.platform === "win32" ? ["TEMP", "TMP"] : ["TMPDIR", "TMP", "TEMP"];
const tempVariable = () => TEMP_NAMES.find((name) => process.env[name]) || TEMP_NAMES[0];

// Why the folder the run was started in names nothing for it, by the code the
// system gave for its path, and where to run it from: it was removed, as from
// another shell; its path is longer than the system gives, past 4095 bytes;
// or the system keeps it from the run, as macOS the path of a folder the
// terminal has no permission for (EPERM).
function startSaid(code) {
  if (code === "ENOENT") return { why: "the folder the run was started in is gone", from: "a folder that is there" };
  if (["ENOBUFS", "ERANGE", "ENAMETOOLONG"].includes(code)) return { why: "the folder the run was started in has a path longer than the system takes", from: "a folder nearer the root" };
  return { why: `the system does not give the path of the folder the run was started in (${code})`, from: "another folder" };
}

// An error with exit code 1 for a temp folder whose whole path is longer
// than TEMP_MOST bytes, or null. In one where others may give the profile
// another name that is 17 bytes less, as the profile is a folder with a name
// of 16 letters in the one mkdtemp makes there (temp.js makeTemp()). One the
// run cannot make whole, as from a folder that was removed before the run
// started, is left to launch(), which says so.
function tempTooLong() {
  const variable = tempVariable();
  let temp;
  try {
    temp = path.resolve(os.tmpdir());
  } catch {
    return null;
  }
  const bytes = Buffer.byteLength(temp);
  const more = othersRename(temp) ? 17 : 0;
  if (bytes <= TEMP_MOST - more) return null;
  return Object.assign(new Error(`${variable} is a folder of ${bytes} bytes, and easyfontkit takes one of up to ${TEMP_MOST - more}, as the browser's profile it makes there takes paths of up to ${PROFILE_ROOM + more} bytes more and the system takes none longer than 4095; set ${variable} to a folder with a shorter path: ${cut(temp)}`), { exitCode: 1 });
}

// A path as a D-Bus address writes it: each byte but a letter, a digit and
// -_/.\* as %xx.
const busPath = (file) => Array.from(Buffer.from(file, "utf8"), (byte) => (/[-0-9A-Za-z_/.\\*]/.test(String.fromCharCode(byte)) ? String.fromCharCode(byte) : `%${byte.toString(16).padStart(2, "0")}`)).join("");

// A folder in the profile of stand-ins for those programs, which goes first
// on the browser's PATH, so that the system finds them before the real
// ones: each a link to itself, which the system cannot follow. Chrome starts
// such a program by its name through glibc's execvp, which ends its search
// of PATH at a name it cannot follow (ELOOP) and starts nothing, so no
// process is started at all, also from a temp folder mounted noexec, as the
// link is never followed to a file. Each was a link to the system's own true
// until 0.2.0: true did nothing, but it was started with the page's address
// on its command line, xdg-email's mailto: address with the site's text in
// it, which every user of the machine can read in /proc (the injection
// audit's EFK-P13 and P27). A shell looks on PATH by itself and goes past
// such a link to a program of that name later on PATH, so this holds only
// for programs started as Chrome starts them. Gives the folder. A link the
// temp folder's disk does not take, as a FAT or exFAT disk does not, is
// marked (noLinks).
function standIns(profile, made) {
  const dir = path.resolve(profile, "stand-ins");
  made[""].push("stand-ins");
  made["stand-ins"] = HANDLERS;
  fs.mkdirSync(dir);
  for (const name of HANDLERS) {
    const at = path.join(dir, name);
    try {
      fs.symlinkSync(name, at);
    } catch (err) {
      if (["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes(err.code)) err.noLinks = true;
      throw err;
    }
  }
  return dir;
}

// Whether an address is one the browser does not open as a page but hands
// to a program of the machine, as mailto:, news: or a scheme of an app: any
// with a scheme of its own that is no web address and none of the
// browser's own. The guard below keeps the addresses it cancels by the same
// two tests, written into it from these.
const SCHEMED = /^[a-z][a-z0-9+.-]*:/i;
const BROWSERS_OWN = /^(https?|about|data|blob|javascript|file|filesystem|chrome|chrome-error|chrome-extension|devtools|view-source):/i;
const handedOut = (url) => SCHEMED.test(String(url || "")) && !BROWSERS_OWN.test(String(url));

// The world each document of the tab gets before its own scripts run, and
// the guard it runs there: a move to an address that is not a web address,
// by a script, a refresh, a form or a link, that a document the browser
// loaded makes of itself, the page or a frame of it, or that the page makes
// of a frame of its own site that shows such a document, is cancelled before
// the browser acts on it, on every system, and the address is kept for the
// kit's notes. A frame of another site, which runs apart from the page, gets
// it as it is attached to (guardFrames). The page's own scripts cannot reach
// this world, so the page's rules and the text of its nodes are read there
// too (see scan.js). The guard never sees a frame's first address, a frame
// the page makes, or a frame of another site, that the page sends to such an
// address by its script, a frame at about:blank, or made with no address,
// that the page puts a script in, as its first document never gets the
// guard, the move of a frame with no origin of its own, as one at a data:
// address or a sandboxed one, that moves itself, as the browser fires no
// navigate event in such a document, or a redirect: those reach the browser,
// and no DevTools call cancels them. On Linux the browser's stand-ins take
// those (see launch). A document keeps the 50 least by their text of the
// addresses it cancelled that handedOut counts, each once, as they come:
// each is put in its place and the greatest past 50 let go, so the work
// stays bounded on a page that tries without end, and which are kept does
// not follow the order the page tried them in. That is the bound of the
// run's own list of the addresses a page tried (scan.js record), which keeps
// those handedOut counts and which Chrome 155 told of the addresses the guard
// cancelled, so an address the guard cancelled that the run's list keeps is
// among those the guard kept, and is not named as one that may have opened.
// An address of the browser's own that the guard cancels, as one at
// chrome-extension:, is not kept, as the run's list does not keep it. Kept,
// the 50 least of a page's 55 such addresses would take the place of a
// mailto: address it tries after them, which the run's list keeps, and the
// notes would name that address as one that may have opened with a browser
// in a snap or a Flatpak. In 0.1.6 the guard kept the first 20 addresses
// it cancelled, the browser's own too, and the notes named that mailto:
// address so in Chrome 155.
//
// Each is kept to TRIED_KEPT characters there, in the run's list and here
// alike, and the notes tell 300 of them, cut once a user name and a password
// in it are out (scan.js toldTried): cut at 300 where it was kept, as until
// 0.2.5, one could end before the @ that shows what they are.
const TRIED_KEPT = 8_192;
const GUARD_WORLD = "easyfontkit-guard";
const GUARD = `(() => {
  if (typeof navigation === "undefined") return;
  const tried = (globalThis.easyfontkitTried = []);
  const web = /^(https?|data|blob|about|javascript):$/i;
  const schemed = new RegExp(${JSON.stringify(SCHEMED.source)}, "i");
  const browsersOwn = new RegExp(${JSON.stringify(BROWSERS_OWN.source)}, "i");
  navigation.addEventListener("navigate", (event) => {
    let scheme = "";
    try {
      scheme = new URL(event.destination.url).protocol;
    } catch {}
    if (web.test(scheme) || !event.cancelable) return;
    event.preventDefault();
    const url = String(event.destination.url).slice(0, ${TRIED_KEPT});
    if (!schemed.test(url) || browsersOwn.test(url)) return;
    let at = tried.length;
    while (at > 0 && tried[at - 1] > url) at--;
    if (at >= 50 || (at > 0 && tried[at - 1] === url)) return;
    tried.splice(at, 0, url);
    if (tried.length > 50) tried.pop();
  });
})();`;

// The addresses the guard cancelled in the tab's page as it stands now and
// in its frames, read from their worlds: { url, how: "cancelled" } each,
// those of the frames of other sites read through their own sessions
// (cdp.frames). A page the tab has moved on from took its own with it. A
// frame that cannot be asked, as one between two documents, is passed over.
// It takes a few seconds at most, and stops at a call a session does not
// answer, as a page whose own script keeps its thread busy answers none.
async function triedSoFar(cdp) {
  const found = [];
  const until = Date.now() + Math.min(3_000, Math.max(1_000, timeLeft()));
  const left = () => Math.max(1, until - Date.now());
  let asked = 0;
  for (const session of [cdp, ...(cdp.frames || [])]) {
    if (Date.now() >= until) break;
    try {
      const { frameTree } = await session.send("Page.getFrameTree", {}, left());
      const frames = [];
      for (let next = [frameTree]; next.length && frames.length < 20; ) {
        const node = next.shift();
        frames.push(node.frame.id);
        next.push(...(node.childFrames || []));
      }
      for (const frameId of frames) {
        if (Date.now() >= until || asked++ >= 40) break;
        try {
          const { executionContextId } = await session.send("Page.createIsolatedWorld", { frameId, worldName: GUARD_WORLD }, left());
          const { result = {} } = await session.send("Runtime.evaluate", { expression: "(globalThis.easyfontkitTried || []).slice(0, 50)", contextId: executionContextId, returnByValue: true }, left());
          for (const url of Array.isArray(result.value) ? result.value : []) if (typeof url === "string") found.push({ url: url.slice(0, TRIED_KEPT), how: "cancelled" });
        } catch (err) {
          if (err.timedOut || err.closed) break;
          // A frame between two documents, gone, or one of another site's
          // that this session does not hold, asked through its own.
        }
      }
    } catch {
      // A session that does not answer, or has closed.
    }
  }
  return found;
}

// The frames of other sites a session's page or frame has, each of which
// runs apart from it, in a process of its own that the page's guard does not
// reach. The browser holds each before it runs anything
// (waitForDebuggerOnStart) and lets it go once it has the guard, which its
// own moves then meet as the page's do; its own frames of other sites are
// held in the same way. The watchers are told of each with its session, on
// which the browser tells what the frame does, its frames' requests too, as
// a redirect of one of them, which only that session tells of; the bodies
// of what it loads are not kept. Anything else held so, as a worker, is let
// go of at once. A frame whose calls fail is let go of too, as it would wait
// for good otherwise, and runs without the guard, as before.
function guardFrames(pipe, session, frames, watchers) {
  session.on("Target.attachedToTarget", ({ sessionId, targetInfo = {}, waitingForDebugger }) => {
    let frame;
    try {
      frame = pipe.session(sessionId);
    } catch {
      return;
    }
    const go = () => (waitingForDebugger ? frame.send("Runtime.runIfWaitingForDebugger", {}, 5_000).catch(() => {}) : Promise.resolve());
    if (targetInfo.type !== "iframe") return void go().then(() => frame.close());
    frames.add(frame);
    for (const watch of watchers) watch(frame);
    guardFrames(pipe, frame, frames, watchers);
    Promise.allSettled([
      frame.send("Page.enable", {}, 5_000),
      frame.send("Network.enable", { maxTotalBufferSize: 0, maxResourceBufferSize: 0 }, 5_000),
      frame.send("Page.addScriptToEvaluateOnNewDocument", { source: GUARD, worldName: GUARD_WORLD }, 5_000),
      frame.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, 5_000),
    ]).then(go);
  });
  session.on("Target.detachedFromTarget", ({ sessionId }) => {
    for (const frame of frames) {
      if (frame.id !== sessionId) continue;
      frames.delete(frame);
      frame.close();
    }
  });
}

// Chrome keeps the socket that hands a second start of a profile over to
// the first one in a folder of its own in the temp folder, linked from the
// profile as SingletonSocket. Chrome removes that folder when it quits; one
// that is killed cannot, so it is removed with the profile. Where others may
// give it another name there it is left, as something else can have its name by
// then. On Linux the browser makes none in the run's temp folder (tempOf()).
function singletonOf(profile) {
  if (othersRename(os.tmpdir())) return "";
  try {
    const socket = path.resolve(profile, fs.readlinkSync(path.join(profile, "SingletonSocket")));
    const folder = path.dirname(socket);
    if (path.basename(socket) === "SingletonSocket" && fs.realpathSync.native(path.dirname(folder)) === fs.realpathSync.native(os.tmpdir())) return folder;
  } catch {
    // Not made yet, or not on this system.
  }
  return "";
}

// Removes a folder, or a file, with all it holds, and returns whether it is
// gone. What is still used, or goes as the removal comes to it, as the files
// of a browser's helper that is ending, is tried again up to `retries` times,
// `delay` ms longer after each, and the folder is looked for after each try:
// Node 24's rmSync gives up without an error, and leaves the folder, once
// something in it is gone before it comes to it, and its own retries do not
// wait. `still` says before each try whether the name is that folder's yet:
// where it is not, there is nothing of the run's to remove by it.
const AGAIN = new Set(["EBUSY", "EMFILE", "ENFILE", "ENOENT", "ENOTEMPTY", "EPERM"]);
function removed(folder, retries, delay, still) {
  for (let tries = 1; ; tries++) {
    if (!still(folder)) return true;
    let code = "";
    try {
      fs.rmSync(folder, { recursive: true, force: true });
    } catch (err) {
      code = err.code;
    }
    try {
      fs.lstatSync(folder);
    } catch (err) {
      if (err.code === "ENOENT") return true;
    }
    if (tries > retries || (code && !AGAIN.has(code))) return false;
    pause(delay * tries);
  }
}

// A browser's profile, its socket folder and the temp folder of its own it
// was given (ownTemp()), once the browser has ended. The profile and that temp
// folder go only while their names are theirs (temp.js isMade()), the profile
// also where a helper that ended late made it anew (isOurs()). The run knows
// both until the `last` look for them.
function removeProfile({ profile, singleton, own, made }, retries, delay, last = true) {
  for (const [folder, names, still] of [
    [profile, made, isOurs],
    [singleton, {}, () => true],
    [own, {}, isMade],
  ]) {
    if (!folder) continue;
    if (!removed(folder, retries, delay, still)) removeTree(folder, still, names);
    if (last) forgetTemp(folder);
  }
}

// A folder removed with one file descriptor at a time: rmSync holds one for
// each level of it, which a process short of them, as one that could not
// start the browser for want of them, may not have, and a start that failed
// for want of them can hold the last one for a moment. A folder that cannot
// be listed at all loses by name what easyfontkit made there (`made`, the
// names it made in each folder, by the folder's path in the profile). What
// still cannot be removed is left for the system's temp clean-up, and so is
// all of it once something else has the folder's name (`still`).
function removeTree(folder, still, made = {}, at = "") {
  let names;
  try {
    names = fs.readdirSync(path.join(folder, at));
  } catch (err) {
    if (err.code === "ENOENT") return;
    names = made[at] || [];
  }
  for (const name of names) {
    const entry = path.join(at, name);
    let stat;
    try {
      stat = fs.lstatSync(path.join(folder, entry));
    } catch {
      continue;
    }
    try {
      if (stat.isDirectory()) removeTree(folder, still, made, entry);
      else if (still(folder)) fs.unlinkSync(path.join(folder, entry));
    } catch {
      // Left for the system's temp clean-up.
    }
  }
  try {
    if (still(folder)) fs.rmdirSync(path.join(folder, at));
  } catch {
    // Not empty, or gone.
  }
}

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// When a process started, on Linux, from /proc/<pid>/stat, so that a pid
// that has come round again on another process is not taken for it: null
// once it has ended (a zombie has ended too).
function startOf(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return fields[0] === "Z" || fields[0] === "X" ? null : fields[19];
  } catch {
    return null;
  }
}

// The process Chrome has open files for a helper in its sandbox, by its
// command line, which names its type alone and no profile.
const BROKER = /[\0 ]--type=broker[\0 ]*$/;

// The process group in what /proc/<pid>/stat says.
const groupIn = (stat) => stat.slice(stat.lastIndexOf(")") + 2).split(" ")[2];

// The processes that run on Linux, but this one: the parent of each, and,
// given a tag, those whose command line holds it. Among these are the
// brokers of helpers that have ended, in this process's own group, which a
// browser joins: such a one serves nobody. It ends by itself then, but not
// after Ctrl-\, which reaches it too: it waits 5 s for the answer of the
// crash handler, which has been killed. One whose helper runs, as another
// browser's, is left alone.
function processTable(tag = "") {
  const parentOf = new Map();
  const named = [];
  const brokers = [];
  const helpers = new Set();
  let names = [];
  let own = "";
  try {
    names = fs.readdirSync("/proc");
    if (tag) own = groupIn(fs.readFileSync("/proc/self/stat", "utf8"));
  } catch {
    return { parentOf, named };
  }
  for (const name of names) {
    const pid = Number(name);
    if (!/^\d+$/.test(name) || pid === process.pid) continue;
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      const [state, ppid] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      if (state === "Z" || state === "X") continue;
      parentOf.set(pid, Number(ppid));
      if (!tag) continue;
      const line = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8");
      if (line.includes(tag)) named.push(pid);
      else if (BROKER.test(line) && groupIn(stat) === own) brokers.push(pid);
      if (line.includes("--type=")) helpers.add(pid);
    } catch {
      // Gone already.
    }
  }
  named.push(...brokers.filter((pid) => !helpers.has(parentOf.get(pid))));
  return { parentOf, named };
}

// A browser's processes on Linux: the browser and those that descend from
// it, each with its start. Other systems give none.
function processesOf(child) {
  if (process.platform !== "linux" || !child.pid) return [];
  const { parentOf } = processTable();
  const found = new Set([child.pid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [pid, ppid] of parentOf) {
      if (!found.has(pid) && found.has(ppid)) {
        found.add(pid);
        grew = true;
      }
    }
  }
  return [...found].map((pid) => ({ pid, start: startOf(pid) })).filter(({ start }) => start !== null);
}

// The crash handler a browser's processes name, on Linux, which Chrome starts
// apart from them, in a session of its own: it is no child of theirs, and a
// stop sent to the run's process group does not reach it. Ctrl-\ reaches the
// browser's helpers, each of them asks it for a crash report, and it takes
// hold of each one to write it. A helper killed while it is held stays until
// the handler lets go of it, which it can fail to do for good. So it goes
// with them: the one named, only when it is a crash handler by the name /proc
// gives it (the first 15 characters of its program's name, chrome_crashpad
// or msedge_crashpad) and it started with them or after them. Chrome rewrites
// a helper's command line with spaces between its arguments. null when none
// is named.
function crashHandlerOf(processes) {
  if (process.platform !== "linux" || !processes.length) return null;
  const oldest = Math.min(...processes.map(({ start }) => Number(start)));
  for (const { pid } of processes) {
    let line = "";
    try {
      line = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8");
    } catch {
      continue;
    }
    const named = /(?:^|[\0 ])--crashpad-handler-pid=(\d+)(?=[\0 ]|$)/.exec(line);
    if (!named) continue;
    // 0 where Chrome runs without one.
    const handler = Number(named[1]);
    if (handler <= 1 || handler === process.pid) return null;
    try {
      if (!/crashpad/.test(fs.readFileSync(`/proc/${handler}/comm`, "utf8"))) return null;
    } catch {
      return null;
    }
    const start = startOf(handler);
    return start === null || Number(start) < oldest ? null : { pid: handler, start };
  }
  return null;
}

// A browser's processes and its crash handler, known from its launch or
// named by them now.
function withCrashHandler(browser, processes) {
  const handler = browser.crashHandler || crashHandlerOf(processes);
  return handler && !processes.some(({ pid }) => pid === handler.pid) ? [...processes, handler] : processes;
}

// Each of them that still runs, killed.
function killAll(processes) {
  for (const { pid, start } of processes) {
    if (startOf(pid) !== start) continue;
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Gone already.
    }
  }
}
const allGone = (processes) => processes.every(({ pid, start }) => startOf(pid) !== start);

// Each of a browser's processes that still runs, killed, and then each
// process whose command line names its profile, as Chrome's helpers and its
// crash handler do, or is a broker's that serves none of them any more (see
// processTable): they are found that way also once the browser has ended
// and they belong to no one, and one of them can start another a moment
// before it is killed, which would write into the profile after it was
// removed. Looked for again until a look finds none and all have ended, a
// second at most. Chrome's network service writes into the profile as it
// ends, so the profile can be removed for good only once they are all gone.
// Gives back every process it killed.
function endAll(processes, profile) {
  const ended = [...processes];
  killAll(ended);
  if (process.platform !== "linux") return ended;
  const tag = path.basename(profile);
  for (let waited = 0; waited < 1_000; waited += 20) {
    const late = processTable(tag)
      .named.map((pid) => ({ pid, start: startOf(pid) }))
      .filter(({ pid, start }) => start !== null && !ended.some((known) => known.pid === pid && known.start === start));
    if (!late.length && allGone(ended)) break;
    killAll(late);
    ended.push(...late);
    pause(20);
  }
  return ended;
}

// How long a wait before the page is read gets: the time the run has left,
// less a minute for reading the page, 30 s at least, and never more than
// the run has left. The browser gets that to start, and again to open its
// page, as the page's server gets it to answer: on a machine under heavy
// load the browser alone can take half a minute and more.
const beforeReading = () => Math.max(1_000, Math.min(Math.max(30_000, timeLeft() - 60_000), timeLeft()));

// A browser that did not start, or did not open its page, in the time it
// had: which browser, that no kit was made, and what to do. That time grows
// with the run's, so more of it can help, unless a limit of this process's
// leaves the browser few files or processes, which is said then.
function tooSlow(name, what, wait) {
  return new Error(`${name} did not ${what} in ${Math.round(wait / 1000)} s, so no kit was made. ${lowLimits() || "The machine may be busy; try again, or give it more time with --timeout."}`);
}

// A browser that stopped answering once it had started: a call that got no
// answer in its time (timedOut), or a pipe to it that failed or closed
// (closed), as when it has quit. A call cut short by the end of the run's
// time says that. A limit of this process's that leaves the browser few
// files or processes, as one that ran short of them can quit while it
// opens the page, is said in place of the busy machine. Any other error is
// given back as it is.
function stoppedAnswering(name, err) {
  if (!err || !(err.timedOut || err.closed)) return err;
  if (err.timedOut && err.outOfTime) return new Error(`${name} did not answer before the run's time ran out, so no kit was made. The machine may be busy; try again, or give it more time with --timeout.`);
  return new Error(`${name} stopped answering, so no kit was made. ${lowLimits() || "The machine may be busy; try again."}`);
}

// What the browser's environment says of the temp folder, for a browser
// that starts in its profile, never in the folder the run was started in
// (see launch): each variable that names one from that folder is made
// whole. `profile` is the browser's, a whole path, and `own` the temp folder
// ownTemp() made for it, or "", which comes before everything else.
//
// Chrome on Linux takes its temp folder from TMPDIR, and is given its profile
// for it, so that all it makes there goes with the profile: started with
// --disable-dev-shm-usage, as a launcher CHROME_PATH names can start it, it
// makes each piece of memory it shares there as a hidden file whose name it
// takes away a moment later, and one killed in that moment leaves it. Until
// 0.2.5 it got the run's temp folder where the profile's path was too long for
// the socket Chrome makes in its temp folder, which hands a second start of a
// profile over to the first one: a socket's path may not pass 107 bytes, the
// socket's own folder takes up to 32 more and /SingletonSocket 16, and Chrome
// does not start when it does not fit. There it gets its profile as ".", the
// folder it starts in, which leaves room however long the path is.
const fits = (folder) => Buffer.byteLength(folder) + 1 + 32 + 16 <= 107;
function tempOf(profile, own) {
  const named = TEMP_NAMES.filter((name) => process.env[name] && !path.isAbsolute(process.env[name]));
  const env = Object.fromEntries(named.map((name) => [name, path.resolve(process.env[name])]));
  if (own) return { ...env, TMPDIR: own };
  if (process.platform === "darwin" || process.platform === "win32") return env;
  return { ...env, TMPDIR: fits(profile) ? profile : "." };
}

// Whether a folder in `place` keeps the mode it is made with.
function keepsMode(place) {
  const folder = fs.mkdtempSync(path.join(place, "easyfontkit-chrome-"));
  const { mode } = fs.statSync(folder);
  fs.rmdirSync(folder);
  return (mode & 0o777) === 0o700;
}

// The browser's profile, a new folder in the run's temp folder. Where others
// may write in that one and its disk gives every folder the same mode, as Linux
// mounts an NTFS one, they may write in the profile too, where the programs the
// browser finds first are: it goes to /tmp or /var/tmp then, whichever keeps
// the mode it is made with.
function makeProfile(temp) {
  if (!othersRename(temp) || keepsMode(temp)) return makeTemp(temp, "easyfontkit-chrome-");
  for (const place of ["/tmp", "/var/tmp"]) {
    try {
      if (keepsMode(place)) return makeTemp(place, "easyfontkit-chrome-");
    } catch {
      // Not there, or not this user's to write in.
    }
  }
  throw new Error("its disk gives every folder the same mode, so others could write in the profile, and neither /tmp nor /var/tmp takes one");
}

// A temp folder of the run's own for a browser whose profile is on a disk
// that gives every folder the same mode, as Linux mounts an NTFS one, or ""
// where the profile has the mode it was made with, 700. Chrome makes the
// folder of its socket with that mode and ends as it starts where it does
// not have it, and the profile, the run's temp folder and "." are all on
// that disk (tempOf()). So the folder is made in /tmp or /var/tmp, whichever
// keeps the mode, and goes with the profile, with all the browser leaves in
// it. Where neither does, the browser is started as before, and its own
// words say why it ended.
function ownTemp(profile) {
  if (process.platform === "win32") return "";
  const open = (folder) => (fs.statSync(folder).mode & 0o777) !== 0o700;
  if (!open(profile)) return "";
  for (const place of ["/tmp", "/var/tmp"]) {
    try {
      const folder = makeTemp(place, "easyfontkit-chrome-");
      if (!open(folder)) return folder;
      if (isMade(folder)) fs.rmdirSync(folder);
      forgetTemp(folder);
    } catch {
      // Not there, or not this user's to write in.
    }
  }
  return "";
}

// Chrome writes the first bytes of a file a page starts to download before
// it refuses the download (below), in a hidden file in the user's Downloads
// folder, and removes it a moment later: a run stopped in that moment would
// leave it there. On Linux and the other systems that name that folder as
// xdg-user-dirs does, in user-dirs.dirs in the config folder
// (XDG_CONFIG_HOME, ~/.config by default), the browser is given a config
// folder in its profile, whose user-dirs.dirs names a Downloads folder in
// the profile, which goes with it. That folder links to every other entry
// of the user's own config folder, so the browser reads the user's font and
// other settings as before. The links are removed with the profile, and
// what they lead to stays. Gives what to add to the browser's environment,
// and keeps the names it makes in `made`, by the folder's path in the
// profile.
//
// The Preferences do not name that folder for it: with
// download.default_directory set to another folder, Chrome 155 still wrote
// those bytes in the one user-dirs.dirs names.
function downloadsIn(profile, made) {
  if (process.platform === "darwin" || process.platform === "win32") return {};
  const config = path.resolve(profile, "config");
  const downloads = path.resolve(profile, "Downloads");
  made[""].push("config", "Downloads");
  made.config = ["user-dirs.dirs"];
  fs.mkdirSync(config);
  fs.mkdirSync(downloads);
  const given = process.env.XDG_CONFIG_HOME;
  const own = path.resolve(given && path.isAbsolute(given) ? given : path.join(process.env.HOME || os.homedir(), ".config"));
  let names = [];
  try {
    names = fs.readdirSync(own);
  } catch {
    // None, or not to be read: there is nothing to keep.
  }
  for (const name of names) {
    if (name === "user-dirs.dirs") continue;
    made.config.push(name);
    try {
      fs.symlinkSync(path.join(own, name), path.join(config, name));
    } catch {
      // Left out.
    }
  }
  fs.writeFileSync(path.join(config, "user-dirs.dirs"), downloadLine(downloads) || NO_DOWNLOADS);
  return { XDG_CONFIG_HOME: config };
}

// The line of user-dirs.dirs that names a download folder: its path in
// quotes, with a backslash before a quote, a backslash, a $ or a backquote,
// as the file is read. The browser reads the file by lines, 511 bytes at
// most at a time, and has no form for a line feed in a path. A path that
// has one, or that makes the line longer, was cut there, and the browser
// wrote the first bytes of a download in the folder the part it kept names,
// outside the profile: null for such a path. The file then names a folder
// that no program can make (NO_DOWNLOADS), and the browser writes those
// bytes in its temp folder, which is its profile then (tempOf()), or one of
// the run's own (ownTemp()).
const LINE_MOST = 511;
function downloadLine(folder) {
  const line = `XDG_DOWNLOAD_DIR="${folder.replace(/["\\$`]/g, (c) => `\\${c}`)}"\n`;
  return folder.includes("\n") || Buffer.byteLength(line) > LINE_MOST ? null : line;
}
const NO_DOWNLOADS = 'XDG_DOWNLOAD_DIR="/dev/null/Downloads"\n';

// The browser's WebRTC sends UDP only through a proxy that carries UDP,
// which the kit's does not, so it sends none (Chrome 155). With Chrome's
// default, a page that made an RTCPeerConnection had it send STUN requests
// to any address and port the page named, this machine's own too, from
// sockets bound to no address. The switch the browser is started with keeps
// WebRTC's UDP to a proxy that carries UDP (see startBrowser), and so does
// the profile's Preferences
// (webrtc.ip_handling_policy), with no handling of its own for any site
// (webrtc.ip_handling_url, an empty list), as easybrandkit writes them: a
// Chrome policy that recommends WebRTC's handling for some sites alone
// comes before the switch for those sites, and a user's own setting, as
// the profile's Preferences are, comes before a recommended policy. A
// managed policy comes before both.
//
// The Preferences also turn off the help of a web service on Chrome's error
// pages (alternate_error_pages.enabled). With it on, Chrome 155 asked by
// itself: after a page's name was not found, Google's public resolver
// (8.8.8.8) and the machine's resolver for google.com; after a certificate
// error, for http://connectivitycheck.gstatic.com/generate_204; and for
// that address as well when an https page had not come 30 s after it was
// asked for, whether Chrome then ended the navigation with
// net::ERR_TIMED_OUT (a server that took the connection and never
// answered) or the navigation went on (a server that took the request and
// held its answer, and one that answered after 40 s, whose page then
// came). The error page still asks for the page again by itself (see
// CLOSED_UNDER).
//
// The browser's Local State, the file of the settings it keeps for all its
// profiles, turns DNS over HTTPS off (dns_over_https.mode): a second hold
// beside the feature left off for it (DnsOverHttpsUpgrade in FEATURES_OFF),
// as Chrome passes over a feature name it does not know without a word.
//
// The files are written in the throwaway profile before the browser starts,
// never in the profile of the user's own browser, and go with it. Keeps the
// names it makes in `made`, by the folder's path in the profile.
function preferencesIn(profile, made) {
  made[""].push("Default", "Local State");
  made.Default = ["Preferences"];
  fs.mkdirSync(path.resolve(profile, "Default"));
  fs.writeFileSync(path.resolve(profile, "Default", "Preferences"), JSON.stringify({ webrtc: { ip_handling_policy: "disable_non_proxied_udp", ip_handling_url: [] }, alternate_error_pages: { enabled: false } }));
  fs.writeFileSync(path.resolve(profile, "Local State"), JSON.stringify({ dns_over_https: { mode: "off" } }));
}

// The features the browser is started without, each with what the browser
// did with it. Chrome reads one value of --disable-features, the last one
// it is given, so all of them go in the one (see launch).
const FEATURES_OFF = [
  // An http address is asked for over http, as it is written. Chrome tries
  // one on port 80 of a name under a public suffix over https first, on port
  // 443, an address the run was not given: at a name that leads to this
  // machine or a private network the run's rule refuses it, and the kit's
  // notes would name it as one the page asked for. A site that wants https
  // sends its visitors there itself, and a name the browser takes only over
  // https (HSTS) is still asked for over https.
  "HttpsUpgrades",
  // Chrome 156 and 157 turn their HTTPS-First mode on by themselves, which
  // then shows its warning in place of a site that serves no https: a run on
  // a site that serves plain http only stopped with
  // net::ERR_BLOCKED_BY_CLIENT.
  "HttpsFirstBalancedModeAutoEnable",
  // A page that asked whether a screen to cast to was there had the browser
  // open sockets on every network of the machine to look for Cast and DIAL
  // devices.
  "MediaRouter",
  // WebRTC's names for the machine's own addresses: with them, a page that
  // made an RTCPeerConnection had the browser bind sockets on mDNS's port,
  // 5353, and join mDNS's group on every network of the machine, though its
  // WebRTC gathers no address of the machine's to name (see launch).
  "WebRtcHideLocalIpsWithMdns",
  // Chrome 158 makes its certificate verifier anew whenever a time from the
  // network reaches it, and with each new one closes the connections of all
  // its network contexts. Two such times reached the browser of a run in
  // its first second, the second as the page was opened. A request whose
  // connection was being made then ended with net::ERR_CONNECTION_CLOSED or
  // net::ERR_SOCKET_NOT_CONNECTED, one already sent with
  // net::ERR_CERT_VERIFIER_CHANGED, and with such an answer the navigation
  // is over: a run stopped now and then with "Could not open", and one that
  // ended well could have read the page without one of its files. With the
  // feature off, a time from the network makes no new verifier, and a
  // certificate is judged by the machine's clock, as it was before Chrome
  // had the feature.
  "CertVerificationNetworkTime",
  // The first of those two times was the answer to the browser's own
  // question to Google (http://clients2.google.com/time/1/current), which
  // it does not ask now. The second came all the same while this alone was
  // off (see --disable-background-networking in launch).
  "NetworkTimeServiceQuerying",
  // Beside the address of each host, the browser asked the DNS for the
  // host's HTTPS record. It asks for the host's addresses alone.
  "UseDnsHttpsSvcb",
  // The browser asked Google's autofill server about the forms of the page
  // it read (https://content-autofill.googleapis.com/v1/pages/...).
  "AutofillServerCommunication",
  // The browser asked Google about its AI Mode as it started
  // (https://www.google.com/async/folae).
  "AimEnabled",
  // The browser fetched a key for Safe Browsing's lookups as it started
  // (https://www.gstatic.com/ohttp_gateway/hpke_public_keys/v1/sbc_prod).
  "SafeBrowsingHashPrefixRealTimeLookups",
  // The browser opened a connection to https://www.google.com/ ahead of any
  // use of it.
  "PreconnectToSearch",
  // Ten seconds after it started, the browser asked Google's optimization
  // guide for its models
  // (https://optimizationguide-pa.googleapis.com/v1:GetModels) and
  // downloaded nine of them.
  "OptimizationHints",
  // Where the machine's resolver is a public resolver Chrome knows (seen
  // with Google's 8.8.8.8 and Cloudflare's 1.1.1.1 on Chrome 155; Docker
  // gives a container 8.8.8.8 when the host's resolver is a loopback
  // address, as its documentation says), the browser looked up the
  // provider's DNS over HTTPS server and asked it from five seconds after
  // its start; with 9.9.9.9 it asked nothing. The throwaway profile's Local
  // State turns DNS over HTTPS off as well (see preferencesIn).
  "DnsOverHttpsUpgrade",
  // When a site's certificate was one the browser trusts but named only the
  // host with www. before it, or only the host without it, the browser
  // asked that other host by itself (a HEAD request) and, when that host
  // answered with 200 within about three seconds, left the run's page for
  // the page there, so a run stopped with net::ERR_ABORTED. When it answered
  // with 404, or had not answered by then, the browser stayed on the run's
  // page, and the run stopped with net::ERR_CERT_COMMON_NAME_INVALID after
  // the HEAD (Chrome 155, names under .com; under .test it asked nothing).
  // With this off the run stops with net::ERR_CERT_COMMON_NAME_INVALID, and
  // that host is not asked.
  "SSLCommonNameMismatchHandling",
];

// --use-mock-keychain and --password-store=basic keep Chrome on macOS from
// asking for the login keychain, which it does for a fresh profile. The
// profile is a temp folder; the user's own home and browser are untouched.
// The browser asks for the page and for what the page loads, for the icon
// the page names, or of the page's own host for /favicon.ico where it names
// none, and, when a site's server leaves a certificate of its chain out, for
// that certificate at the address the site's certificate names, all of it
// through the kit's proxy, which holds each request to the run's rule. What
// Chrome asks of Google's servers by itself is turned off or ends inside the
// browser, each request by a switch below, by a feature left off
// (FEATURES_OFF) or by the throwaway profile's settings (preferencesIn),
// where it is said what the request was.
// Chrome's component updater is off, and sent to a port Chrome refuses to
// send to (net::ERR_UNSAFE_PORT) besides, so it downloads nothing during a
// run: a download it had begun when a run ends early, as on an error page,
// leaves an empty folder in the temp folder on every system, which removing
// the profile does not reach. Chrome on Linux has its crash handler keep
// its reports in the user's own browser's folder
// (~/.config/google-chrome/Crash Reports), where nothing removes them, and
// Ctrl-\ asks for one from each of the browser's processes:
// BREAKPAD_DUMP_LOCATION puts them in the profile, which goes when the run
// ends. The DevTools protocol goes over a pipe, file descriptors 3 and 4,
// and not over a port: any program on the machine that found a port could
// read the page the browser shows and drive it, as another user's job can on
// a server that runs several at a time.
//
// A browser that cannot be started stops the run before anything is made,
// with the path CHROME_PATH or the search for one gave: a path the browser
// is not at, or one that names no program this user may run, as a folder or
// a file on a noexec mount, is told before it is started, with what is
// wrong with it; one the system could not start at all, with the system's
// own reason; and one that ended before it answered, with what it printed
// and how it ended. The system can also be short of what it takes to start
// one, as file descriptors.
//
// rule is the run's rule for the addresses the browser may reach (see
// rule.js ruleFor), which the kit's proxy holds each of its requests to; a
// browser launched with none opens no web page. The proxy is started before
// anything of the browser is made, and stops with it.
async function launch(size, { rule = null } = {}) {
  const place = chromePlace();
  if (!place) throw new Error(NOTHING);
  if (place.what) throw new Error(cannotStart(place));
  const { name } = place;
  const variable = tempVariable();
  // The temp folder by its whole path: a relative TMPDIR names a folder in
  // the one easyfontkit was started in, and the browser starts in its
  // profile there, with the stand-ins' folder on its PATH, both by their
  // whole paths (see below). One in a folder that was removed before the run
  // started, as from another shell, names none.
  let temp;
  try {
    temp = path.resolve(os.tmpdir());
  } catch (err) {
    throw new Error(`${name} did not start: easyfontkit could not make the browser's profile in ${os.tmpdir()}, as ${startSaid(err.code).why}. Set ${variable} to the full path of a folder this user may write in, with room to spare.`);
  }
  // The folders of PATH are parted by its delimiter, so the folder of
  // stand-ins in a temp folder whose path has one in it could not come first
  // on the browser's PATH, and the browser would find the real programs.
  // Such a run starts nothing. The stand-ins' folder is looked at again as
  // it goes on PATH, so no other way to it can bring one in.
  const parted = (what, folder) => new Error(`${name} did not start: ${what}, ${folder}, has a ${path.delimiter} in it, which parts the folders of PATH, so the stand-ins that keep a site from starting a program of this machine could not come first on the browser's PATH. Set TMPDIR to a folder whose path has none.`);
  if (STAND_INS && temp.includes(path.delimiter)) throw parted("the temp folder's path", temp);
  let proxy;
  try {
    proxy = await startProxy(rule);
  } catch (err) {
    throw new Error(`${name} did not start: easyfontkit could not start the proxy the browser's requests go through, on 127.0.0.1${SHORT[err.code] ? `, as ${SHORT[err.code]}` : `: ${worded(err)}`}.`);
  }
  try {
    return { ...(await startBrowser(place, { ...size, temp, variable, parted, proxy })), rule };
  } catch (err) {
    proxy.close();
    throw err;
  }
}

// The browser of launch(), at place, started with a profile in the temp
// folder temp and with proxy as its proxy.
async function startBrowser(place, { width, height, temp, variable, parted, proxy }) {
  const { file: binary, name } = place;
  // A profile that cannot be made, as in a temp folder that is not there, may
  // not be written in or is full, or for want of file descriptors, stops the
  // run before the browser is started, and so do stand-ins the temp folder's
  // disk takes no links for.
  const unmade = (err) => {
    if (SHORT[err.code]) return new Error(`${name} did not start: easyfontkit could not make the browser's profile in ${temp}, as ${SHORT[err.code]}.`);
    if (err.noLinks) return new Error(`${name} did not start: the stand-ins that keep a site from starting a program of this machine are links, and the disk of the temp folder ${temp} takes none (${worded(err)}). Set ${variable} to a folder on a disk that takes links.`);
    return new Error(`${name} did not start: easyfontkit could not make the browser's profile in ${temp} (${worded(err)}). Set ${variable} to a folder this user may write in, with room to spare.`);
  };
  let profile;
  try {
    profile = makeProfile(temp);
  } catch (err) {
    throw unmade(err);
  }
  const started = { child: null, profile, singleton: "", own: "", crashHandler: null, made: { "": [] }, proxy };
  // A site can send the browser to mailto:, news: or snews:, which Chrome on
  // Linux hands on without asking: over the session bus to the desktop's
  // portal, which opens it with the user's own mail program, and with no
  // portal to ask, to a program of the machine it finds through PATH, as the
  // user who runs the kit, or on a server that runs the kit for others,
  // xdg-open as its user, with what the site wrote in the address. So the
  // browser gets a session bus where nothing listens, a socket in its
  // profile that is never made (unset, the bus is looked for in
  // XDG_RUNTIME_DIR, where the desktop's is), no display, as it draws on
  // none and a program it starts could open a window there: no DISPLAY, and
  // a Wayland display that is a socket in its profile that is never made
  // (unset, a Wayland program looks for the desktop's in XDG_RUNTIME_DIR
  // too), and the stand-ins first on its PATH. On macOS and Windows the
  // browser asks the system, and the guard each page gets (openPage) is what
  // holds there.
  //
  // On every system the browser starts in its profile, a folder of the run's
  // own, and never in the folder the run was started in, which can hold
  // files from anywhere, as a folder of downloads does: what the browser, a
  // library it loads or a program it starts reads by a name from no folder
  // in particular is read from the folder the browser starts in. Until
  // 0.2.1 that was the folder the run was started in. So each path it is
  // given is whole: its profile, its temp folder (tempOf()) and the folders
  // of its PATH, which are those the run's PATH gives as whole paths, in
  // their order, after the stand-ins: an empty entry, "." and every other
  // relative one are left out, and where PATH holds no whole folder they are
  // /usr/bin and /bin, or none on Windows (lib/program.js wholePath()).
  let config;
  let standing = "";
  try {
    started.own = ownTemp(profile);
    config = downloadsIn(profile, started.made);
    preferencesIn(profile, started.made);
    if (STAND_INS) {
      standing = standIns(profile, started.made);
      config.DBUS_SESSION_BUS_ADDRESS = `unix:path=${busPath(path.resolve(profile, "no-bus"))}`;
    }
  } catch (err) {
    removeProfile(started, 10, 100);
    throw unmade(err);
  }
  if (standing.includes(path.delimiter)) {
    removeProfile(started, 10, 100);
    throw parted("the path of the stand-ins' folder", standing);
  }
  const browserEnv = { ...wholePath({ ...process.env, ...tempOf(profile, started.own) }, { first: standing ? [standing] : [] }), ...config, BREAKPAD_DUMP_LOCATION: path.join(profile, "Crash Reports") };
  if (STAND_INS) {
    delete browserEnv.DISPLAY;
    delete browserEnv.WAYLAND_SOCKET;
    browserEnv.WAYLAND_DISPLAY = path.resolve(profile, "no-display");
  }
  let child;
  try {
    child = spawn(
      binary,
      [
        "--headless=new",
        "--remote-debugging-pipe",
        `--user-data-dir=${profile}`,
        `--window-size=${width},${height}`,
        "--hide-scrollbars",
        "--mute-audio",
        // Letters smoothed in shades of their own color alone, as in
        // easybrandkit and easyscreenshotkit: a desktop set to subpixel
        // smoothing gives them red and blue edges in every picture of a page.
        "--disable-lcd-text",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        "--disable-sync",
        // The component updater checks for nothing. Without this switch its
        // check went to the address the next one gives it, a port of this
        // machine that Chrome sends nothing to, and ended inside the
        // browser, so that address stays as a second layer.
        "--disable-component-update",
        "--component-updater=url-source=http://127.0.0.1:9/",
        "--use-mock-keychain",
        "--password-store=basic",
        // Chrome's switch against the requests that several of its parts
        // make in the background. Without it the browser asked Google for
        // its variations seed as it started
        // (https://clientservices.googleapis.com/chrome-variations/seed),
        // and the answer brought the second of the two times from the
        // network that closed a run's connections (see FEATURES_OFF).
        "--disable-background-networking",
        // No HTTP/3: with it, the browser tried the page's host over UDP on
        // port 443 beside its connection over TCP.
        "--disable-quic",
        // Chrome asks Google which accounts are signed in
        // (https://accounts.google.com/ListAccounts), and no switch was
        // found that stops the question: --allow-browser-signin=false did
        // not. So Google's accounts get port 9 of this machine for their
        // address, a port Chrome holds unsafe and sends nothing to, and the
        // request ends inside the browser with net::ERR_UNSAFE_PORT.
        "--gaia-url=http://127.0.0.1:9/",
        // About two seconds after it starts, Chrome 155 signs up for
        // Google's push messages: it checks in
        // (https://android.clients.google.com/checkin), registers three
        // times (https://android.clients.google.com/c2dm/register3) and
        // then holds a connection to mtalk.google.com on port 5228 open.
        // No switch or feature was found that stops it, so the check-in
        // gets port 9 of this machine for its address as well and ends
        // inside the browser with net::ERR_UNSAFE_PORT, and a browser that
        // has not checked in neither registers nor connects. The check-in
        // came 0.6 to 3.3 s after the start in the runs measured, near 3.2 s
        // when the page had not come by then, and again about 25 to 28 s,
        // 73 s and 179 s after the start in a browser kept that long, each
        // time ended so.
        "--gcm-checkin-url=http://127.0.0.1:9/",
        // Every request through the kit's proxy but those for one host (see
        // below), this machine's own addresses' too, which the browser
        // otherwise sends past a proxy (<-loopback> takes them off its list
        // of addresses that go past it). These switches come before every
        // proxy the environment or the desktop names, which the browser does
        // not use.
        //
        // One host goes past the proxy, the one Chrome's own reports go to
        // (REPORTS_HOST in rule.js). As it closes (seen on Chrome 155 and
        // 158), and five minutes after it started (seen on Chrome 158),
        // Chrome reports to Google that it was used
        // (https://update.googleapis.com/service/update2/json), and no
        // switch, feature or preference stops that. On Chrome 155 the report
        // as it closed came in some runs only: in none of 10 runs of one
        // series, in 6 of 16 of another. Past the proxy the browser looks the
        // name up itself, and its lookup fails every name (see below), so the
        // report ends inside the browser with net::ERR_NAME_NOT_RESOLVED and
        // nothing is sent. The same holds for whatever a page asks that host
        // for, and the run's rule takes no address on it.
        `--proxy-server=http://127.0.0.1:${proxy.port}`,
        `--proxy-bypass-list=<-loopback>;${REPORTS_HOST}`,
        // The browser looks no name up itself: the kit's proxy looks each up
        // with the run's own lookup (see rule.js), so every name fails in the
        // browser but 127.0.0.1, the proxy's own address. With its own
        // lookup, a page's WebRTC has it look up the names the page gives as
        // the remote addresses of a connection, past the proxy: a name under
        // .local by mDNS on each of this machine's networks, and any other
        // by the system's resolver. ^NOTFOUND is the word Chrome's rules fail
        // a name with. Chrome reads one value of this switch as well, the
        // last one it is given, so a program in the browser's place that
        // gives its own after these arguments has to carry this rule in it.
        "--host-resolver-rules=MAP * ^NOTFOUND, EXCLUDE 127.0.0.1",
        // Chrome reads one value of this switch, the last one it is given,
        // so every feature left off is in the one (see FEATURES_OFF).
        `--disable-features=${FEATURES_OFF.join(",")}`,
        // WebRTC sends UDP around a proxy, so it may send none that does not
        // go through one, and the kit's proxy takes none (see preferencesIn,
        // and udpPastProxy, which checks it before any page is opened). Its
        // TURN over TCP goes through the proxy, and so does a page's
        // WebTransport, which has no way through an HTTP proxy and opens no
        // connection.
        "--webrtc-ip-handling-policy=disable_non_proxied_udp",
        // Chrome refuses to start as root without it (a container, a CI box).
        ...(process.getuid && process.getuid() === 0 ? ["--no-sandbox"] : []),
        "about:blank",
      ],
      { cwd: profile, stdio: ["ignore", "pipe", "pipe", "pipe", "pipe"], env: browserEnv },
    );
  } catch (error) {
    // Node gives some errors at once, as for a path that changed since it
    // was looked at and now goes round a loop of links.
    removeProfile(started, 10, 100);
    throw new Error(couldNotStart(place, error));
  }
  started.child = child;
  open.add(started);
  let exited = false;
  let failure = null;
  let code = null;
  let signal = null;
  const ended = new Promise((resolve) => {
    child.on("exit", (status, stoppedBy) => {
      code = status;
      signal = stoppedBy;
      resolve();
    });
    child.on("error", (error) => {
      failure = failure || error;
      resolve();
    });
  }).then(() => (exited = true));
  // What the browser prints, the first 8 KB of its output and of its error
  // output: a browser that ends before it answers often says why there, as
  // the system's loader names a library it did not find, a script's shell
  // or env a program it could not start, and Chrome why its sandbox could
  // not start. The rest is read and let go, so the browser never waits to
  // write it.
  const printed = (stream) => {
    const kept = [];
    let bytes = 0;
    if (stream) {
      stream.on("data", (chunk) => {
        if (bytes < 8_192) kept.push(chunk.subarray(0, 8_192 - bytes));
        bytes += chunk.length;
      });
      stream.on("error", () => {});
    }
    return () => Buffer.concat(kept).toString("utf8");
  };
  const stdout = printed(child.stdout);
  const stderr = printed(child.stderr);
  // With no file descriptor left, Node makes no pipes, and says why a
  // moment later.
  if (!child.stdio || !child.stdio[3] || !child.stdio[4]) {
    await ended;
    open.delete(started);
    removeProfile(started, 10, 100);
    throw new Error(failure ? couldNotStart(place, failure) : `${name} did not start: easyfontkit could not make the pipes it drives the browser through.`);
  }
  const pipe = connect(child.stdio[3], child.stdio[4]);
  // Chrome is asked to quit first: killed outright, its helper processes go
  // on writing to the profile for a while. Those still there once it has
  // quit are killed, with its crash handler, and the profile is removed once
  // they are gone. A profile that still cannot be removed is left in the
  // temp folder; the kit is not lost over it.
  const close = async () => {
    // The browser's processes as they are now, with its crash handler; its
    // helpers, which name the profile, are found also once it has ended, as
    // one that could not start has.
    const processes = withCrashHandler(started, processesOf(child));
    if (!exited && !pipe.lost) {
      // One that does not take the request in three seconds is not
      // answering: it is killed below, at once.
      const asked = await pipe.send("Browser.close", {}, 3_000).then(
        () => true,
        (err) => !err.timedOut,
      );
      for (let i = 0; i < 50 && asked && !exited; i++) await sleep(100);
    }
    if (!exited) child.kill("SIGKILL");
    for (let i = 0; i < 20 && !exited; i++) await sleep(100);
    pipe.close();
    endAll(processes, profile);
    if (child.stdout) child.stdout.destroy();
    if (child.stderr) child.stderr.destroy();
    started.singleton = started.singleton || singletonOf(profile);
    // Off Linux endAll() sees no helpers, and one that ends late makes the
    // profile anew, as Chrome's crash reporter did on macOS 0.2 s after it
    // was removed: it is looked for there for half a second more, by a stop
    // that comes meanwhile too.
    const more = process.platform === "linux" ? 0 : 5;
    removeProfile(started, 10, 100, !more);
    proxy.close();
    for (let round = 1; round <= more; round++) {
      await sleep(100);
      removeProfile(started, 0, 0, round === more);
    }
    open.delete(started);
  };
  // A page cannot make the browser save a file: a download it starts, by a
  // link, a script or a frame that goes to an attachment, is refused, and the
  // page stays where it is. The first bytes Chrome writes before it refuses
  // it go into a folder in its profile on Linux (downloadsIn), and go with
  // the profile. The refusal is the first thing said on the pipe, to the
  // whole browser, and it holds until the browser has ended: Chrome forgets
  // it only when the connection that said it closes, and the pipe closes with
  // the browser. The browser has started once it answers, and it has the time
  // a browser has to start for that: one that does not answer in it ends the
  // run, as a slow one could go on to open the page with nothing said. The
  // time is told by the clock, as on a busy machine a wait takes longer than
  // it asks. A browser that answers that it does not take it is not used, as
  // a page could save files through it.
  //
  // Then, before any page is opened, the browser shows that everything it
  // asks for comes to the kit's proxy, in what is left of that time (see
  // throughProxy).
  const wait = beforeReading();
  const until = Date.now() + wait;
  const answer = (asked, refused) =>
    Promise.race([
      asked.then(
        (missed) => (missed ? { missed } : "started"),
        (err) => (err.timedOut ? "slow" : err.closed ? "quit" : { [refused]: err.message }),
      ),
      ended.then(() => "quit"),
    ]);
  let how = await answer(pipe.send("Browser.setDownloadBehavior", { behavior: "deny" }, wait).then(() => null), "refused");
  if (how === "started") how = await answer(throughProxy(pipe, proxy, () => Math.max(1_000, until - Date.now())), "unchecked");
  if (how !== "started") {
    // How it ended, and all it printed as it ended, a second at most: a
    // pipe can close a moment before the browser ends, and helpers it
    // started can hold its output open.
    let byItself = exited;
    if (how === "quit") {
      let timer;
      const closing = [child.stdout, child.stderr].filter((stream) => stream && !stream.closed).map((stream) => new Promise((resolve) => stream.once("close", resolve)));
      await Promise.race([Promise.all([ended, ...closing]), new Promise((resolve) => (timer = setTimeout(resolve, 1_000)))]);
      clearTimeout(timer);
      byItself = exited;
    }
    await close();
    // One that quit did not start; one still starting is slow.
    if (how === "quit") throw new Error(failure ? couldNotStart(place, failure) : endedEarly(place, { stderr: stderr(), stdout: stdout(), code, signal, closed: !byItself }));
    if (how === "slow") throw tooSlow(name, "start", wait);
    if (how.missed) throw new Error(missedProxy(how.missed, proxy));
    if (how.unchecked) throw new Error(`${name} refused easyfontkit's check that its requests go through easyfontkit's proxy (${how.unchecked}), so no kit was made: a page could have it reach an address easyfontkit does not open. Point CHROME_PATH at another browser.`);
    throw new Error(`${name} cannot be told to refuse the downloads a page starts (${how.refused}), so no kit was made: a site could save files on this machine through it. Point CHROME_PATH at another browser.`);
  }
  started.singleton = singletonOf(profile);
  // Known from the start: by the time the browser is stopped, its helpers
  // can have ended.
  const processes = processesOf(child);
  started.crashHandler = crashHandlerOf(processes);
  // sandboxed: a browser that runs in a sandbox of its own, as one
  // installed as a snap or a Flatpak does, also when a launcher by another
  // name started it, which may not take the stand-ins or the bus it was
  // started with.
  // proxy: the kit's proxy, with what it refused (see proxyNotes).
  // signIns: the user name and the password this browser is given for a site
  // (see signin.js).
  return { name, pipe, close, sandboxed: ownSandbox(binary, processes.map(({ pid }) => pid)), proxy, signIns: signIns() };
}

// The browser sends its requests through the kit's proxy, as it is started
// to (see startBrowser): asked before any page is opened, in a tab of its
// own, with four addresses the proxy answers itself, by a word of its own in
// their paths: a name under .invalid, which no DNS answers, and this
// machine's 127.0.0.1, localhost and [::1] on the proxy's own port. Each
// has to come to the proxy as a request for the whole address, as a
// browser sends a proxy. One that comes to the proxy's port as an address
// of its own came past the proxy, and one that does not come went
// elsewhere: a Chrome policy (ProxyMode, ProxySettings, ProxyBypassList) or
// a program that starts the browser with switches of its own can make it do
// that. Then, in the same tab, the browser's WebRTC is to send no UDP (see
// udpPastProxy). null when all of it holds, else the first that did not:
// its number and what the browser said of it, { udp }, or { deaf } for a
// check of the browser's WebRTC that could not be made. left gives the
// milliseconds a call has.
//
// An address the proxy did not see, whose ask the browser answered with one
// of CLOSED_UNDER, is asked once more in the same tab, at once: its
// connection was closed before the request reached the proxy, as Chrome
// closes its own connections, which Chrome 158 still did once as it
// started, at about the time of this check, on the hosted service's
// machine. Only a request the proxy saw passes. A request that came past
// the proxy is answered otherwise (seen on Chrome 155: the proxy's empty
// 400 as net::ERR_HTTP_RESPONSE_CODE_FAILURE, the rest as
// net::ERR_NAME_NOT_RESOLVED), so it is not asked again.
async function throughProxy(pipe, proxy, left) {
  const addresses = [`http://${OWN_NAME}/${proxy.token}/1`, `http://127.0.0.1:${proxy.port}/${proxy.token}/2`, `http://localhost:${proxy.port}/${proxy.token}/3`, `http://[::1]:${proxy.port}/${proxy.token}/4`];
  const { targetId } = await pipe.send("Target.createTarget", { url: "about:blank", background: true }, left());
  let cdp = null;
  try {
    const { sessionId } = await pipe.send("Target.attachToTarget", { targetId, flatten: true }, left());
    cdp = pipe.session(sessionId);
    // A browser whose connection to the proxy gets no answer, as behind a
    // firewall that drops it, waits for as long as the system tries, two
    // minutes and more on Linux: once it has asked for the first address,
    // a proxy that has taken no connection at all in 15 s is one it cannot
    // reach.
    let first;
    const askedFirst = new Promise((resolve) => (first = resolve));
    cdp.on("Network.requestWillBeSent", ({ request }) => request && request.url === addresses[0] && first());
    await cdp.send("Network.enable", { maxTotalBufferSize: 0, maxResourceBufferSize: 0 }, left());
    // One ask of the address numbered n: what the browser answers, or null
    // for a proxy that took no connection in its time.
    const ask = async (n, address) => {
      const navigating = cdp.send("Page.navigate", { url: address }, left());
      navigating.catch(() => {});
      let timer;
      const none = n > 1 ? new Promise(() => {}) : askedFirst.then(() => new Promise((resolve) => (timer = setTimeout(resolve, PROXY_CONNECT_WAIT)))).then(() => (proxy.accepted ? navigating : null));
      return Promise.race([navigating, none]).finally(() => clearTimeout(timer));
    };
    for (const [at, address] of addresses.entries()) {
      const n = at + 1;
      let told = await ask(n, address);
      if (told && !proxy.through.has(n) && CLOSED_UNDER.has(told.errorText)) told = await ask(n, address);
      if (!told) return { n, errorText: "", unanswered: PROXY_CONNECT_WAIT };
      if (!proxy.through.has(n)) return { n, errorText: told.errorText || "" };
    }
    return await udpPastProxy(cdp, left);
  } finally {
    if (cdp) cdp.close();
    pipe.send("Target.closeTarget", { targetId }, 5_000).catch(() => {});
  }
}

// How long the browser is given to make its first connection to the proxy,
// once it has asked for the first address of the kit's check.
const PROXY_CONNECT_WAIT = 15_000;

// How long a datagram the kit sends its own STUN port is waited for: one on
// this machine's loopback comes at once.
const OWN_DATAGRAM_WAIT = 2_000;

// Whether the browser's WebRTC sends UDP, which goes around a proxy: asked
// in the tab of throughProxy, with a STUN server of this machine that the
// kit listens for itself, until the browser has gathered its ways to reach
// a peer, and a moment after, or its first datagram comes. Started as the
// kit starts it, the browser sends none, and gathers in a fraction of a
// second; a Chrome policy (WebRtcIPHandling) or a program that starts it with
// switches of its own can turn that back, and then its first STUN packet
// comes at once. It has the time the start has: a check that gave up after
// 1.5 s passed such a browser where the machine held it still for longer. The
// check hears only what reaches that port, so a datagram
// of the kit's own is sent there first, from a socket of its own: one that
// does not come, as behind a firewall that drops UDP to 127.0.0.1, would
// leave it deaf to the browser's packets too. A managed Chrome policy that
// sets WebRTC's handling for some sites alone (WebRtcIPHandlingUrl) holds
// for a page of such a site, not for this page of the kit's own, so the
// check does not tell it: the README's Limits name it. { udp } for a browser
// that sends UDP, { deaf } for a check that could not be made, the error of
// a socket that could not listen or true, { odd }, the browser's words, for
// one it did not carry out, else null.
async function udpPastProxy(cdp, left) {
  const udp = dgram.createSocket("udp4");
  const mark = crypto.randomBytes(16);
  let packets = 0;
  let own = false;
  let came;
  const ownCame = new Promise((resolve) => (came = resolve));
  let sent;
  const past = new Promise((resolve) => (sent = resolve));
  udp.on("message", (message) => {
    if (message.equals(mark)) {
      own = true;
      came();
    } else {
      packets++;
      sent({});
    }
  });
  try {
    await new Promise((resolve, reject) => {
      udp.once("error", reject);
      udp.bind(0, "127.0.0.1", resolve);
    });
  } catch (err) {
    udp.close();
    return { deaf: err };
  }
  udp.on("error", () => {});
  try {
    if (!(await ownDatagram(udp.address().port, mark, ownCame, () => own, Math.min(OWN_DATAGRAM_WAIT, left())))) return { deaf: true };
    const expression = `(async () => {
      if (typeof RTCPeerConnection === "undefined") return "none";
      const peer = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:${udp.address().port}" }] });
      peer.createDataChannel("easyfontkit");
      await peer.setLocalDescription(await peer.createOffer());
      await new Promise((done) => {
        if (peer.iceGatheringState === "complete") return done();
        peer.onicegatheringstatechange = () => peer.iceGatheringState === "complete" && done();
      });
      peer.close();
      return "asked";
    })()`;
    const { result, exceptionDetails } = await Promise.race([cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, left()), past]);
    if (!packets) await sleep(50);
    if (packets) return { udp: true };
    if (result && (result.value === "none" || result.value === "asked")) return null;
    return { odd: String((exceptionDetails && ((exceptionDetails.exception || {}).description || exceptionDetails.text)) || "no answer").split("\n")[0].slice(0, 200) };
  } finally {
    udp.close();
  }
}

// Whether mark, sent to port on 127.0.0.1 from a socket of its own, came
// (came resolves then, and own() says so) within ms. A datagram that has
// come by the time ms runs out is read before that is decided: on a busy
// machine the timer and the datagram can be due at once, and the timer's
// turn comes first.
function ownDatagram(port, mark, came, own, ms) {
  const sender = dgram.createSocket("udp4");
  sender.on("error", () => {});
  let timer;
  const late = new Promise((resolve) => (timer = setTimeout(resolve, ms))).then(() => new Promise((resolve) => setImmediate(resolve)));
  const sent = new Promise((resolve) => sender.send(mark, port, "127.0.0.1", (err) => (err ? resolve() : null)));
  return Promise.race([came, late, sent]).then(() => {
    clearTimeout(timer);
    sender.close();
    return own();
  });
}

// The end of a run whose browser does not send a request of the kit's
// check through the kit's proxy, or whose WebRTC the kit could not check
// (see throughProxy).
function missedProxy({ n, errorText, udp, deaf, odd, unanswered }, proxy) {
  const helps = "Lift that policy, or point CHROME_PATH at the browser's own program or at another browser.";
  if (deaf === true) return "easyfontkit could not check that the browser's WebRTC sends no UDP past its proxy, as a datagram it sent to a port of its own on 127.0.0.1 did not come there, as a firewall of this machine that drops UDP to 127.0.0.1 makes it do, so no kit was made: a browser whose WebRTC sends UDP, as a Chrome policy (WebRtcIPHandling) or a program that starts it with switches of its own can make it do, could have a page send UDP to an address easyfontkit does not open. Let this machine's programs send UDP to 127.0.0.1.";
  if (deaf) return `No kit was made: easyfontkit could not check that the browser's WebRTC sends no UDP past its proxy, as it could not listen for UDP on 127.0.0.1: ${SHORT[deaf.code] ? `${SHORT[deaf.code]}.` : `${worded(deaf)}. Try again.`}`;
  if (odd) return `easyfontkit could not check that the browser's WebRTC sends no UDP past its proxy, as the browser did not carry the check out (${odd}), so no kit was made: a page could have such a browser send UDP to an address easyfontkit does not open. Point CHROME_PATH at the browser's own program or at another browser.`;
  if (udp) return `The browser's WebRTC sends UDP past easyfontkit's proxy, as a Chrome policy (WebRtcIPHandling) or a program that starts it with switches of its own makes it do, so no kit was made: a page could have it send UDP to an address easyfontkit does not open. ${helps}`;
  // One that gave up on its connection to the proxy, as a browser can on
  // one that gets no answer, before any reached the proxy, could not
  // connect to it either.
  if (errorText === "net::ERR_PROXY_CONNECTION_FAILED" || unanswered || (!proxy.accepted && (errorText === "net::ERR_TIMED_OUT" || errorText === "net::ERR_CONNECTION_TIMED_OUT"))) {
    const why = unanswered ? `its connection to 127.0.0.1:${proxy.port} got no answer in ${Math.round(unanswered / 1_000)} s` : errorText;
    return `The browser could not connect to the proxy its requests go through (${why}), so no kit was made. easyfontkit gives it a proxy of its own at 127.0.0.1:${proxy.port}: let the browser connect to 127.0.0.1, which a firewall of this machine can keep it from, and if a Chrome policy or a program that starts it gives it another proxy, lift that policy or point CHROME_PATH at the browser's own program.`;
  }
  // An address answered so is one the browser closed the connection of
  // itself at both asks (see throughProxy), which no browser built to go
  // past the proxy was seen to do. Not used all the same, as the proxy saw
  // nothing, but not told as a policy's doing.
  if (CLOSED_UNDER.has(errorText)) return `easyfontkit could not check that the browser sends its requests through easyfontkit's proxy: the browser closed the connection of the check's request twice before the proxy saw it (${errorText}), as Chrome does when it builds its certificate verifier anew or when an address of this machine changes, so no kit was made. Try again.`;
  const past = n === 1 ? "The browser does not send its requests through easyfontkit's proxy" : "The browser sends its requests for this machine's own addresses past easyfontkit's proxy";
  return `${past}, as a Chrome policy (ProxyMode, ProxySettings or ProxyBypassList) or a program that starts it with switches of its own makes it do, so no kit was made: a page could have it reach an address easyfontkit does not open. ${helps}`;
}

// Every browser still open, killed at once with its helpers and its crash
// handler, and its profile and socket folder removed, for a process that is
// being stopped and has no time to ask them to quit. It never throws.
function killBrowsers() {
  const browsers = [...open];
  open.clear();
  for (const browser of browsers) if (browser.proxy) browser.proxy.close();
  if (!browsers.length) return;
  for (const browser of browsers) {
    browser.singleton = browser.singleton || singletonOf(browser.profile);
    browser.processes = withCrashHandler(browser, processesOf(browser.child));
    try {
      browser.child.kill("SIGKILL");
    } catch {
      // Gone already.
    }
    killAll(browser.processes);
  }
  // Until they are gone, with any they started, a second at most each.
  for (const browser of browsers) browser.processes = endAll(browser.processes, browser.profile);
  // Once its processes are gone, nothing writes into a profile again. Where
  // they cannot be told, as on macOS and Windows, helpers can still write
  // into it for a moment as they end: it is removed until it stays gone,
  // half a second at most. Off Linux, where one made it anew once it had gone
  // (see close in startBrowser), it is looked for that long each time. What
  // is still left goes with the system's temp clean-up.
  for (let round = 0; round < 5; round++) {
    for (const browser of browsers) removeProfile(browser, 2, 20, false);
    if (browsers.every(({ processes }) => processes.length && allGone(processes))) break;
    pause(100);
    if (process.platform === "linux" && !browsers.some(({ profile }) => fs.existsSync(profile))) break;
  }
  for (const { profile, own } of browsers) [profile, own].forEach(forgetTemp);
}

// The browser answers what is asked of the browser itself in a few
// milliseconds, also on a busy machine. One that takes longer than this was
// held still, as a machine under heavy load can hold it.
const HELD_STILL = 2_000;

// What says the pipe to the browser has closed, as when the browser has
// quit.
const closedPipe = () => Object.assign(new Error("The browser connection closed."), { closed: true });

// The connection to a browser over the pipe it was started with: the
// browser reads what it is asked from one end (input) and writes its
// answers and events to the other (output), each message JSON ended by a
// NUL byte. The pipe carries what is said to the browser itself and, each
// in a session of its own, what is said to its tabs. Gives the browser's
// own session, whose session() gives a tab's. What says that the browser
// has stopped answering (timedOut), or that the pipe has closed (closed),
// holds for all of them once either has happened: every call waiting then
// fails with it, and every call after it fails at once.
function connect(input, output) {
  const pending = new Map();
  const listeners = new Map();
  let nextId = 0;
  let lost = null;
  const lose = (err) => {
    lost = lost || err;
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(lost);
    }
    pending.clear();
  };
  const write = (id, method, params, sessionId) => {
    if (!input.writable) return void lose(closedPipe());
    input.write(`${JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params })}\0`);
  };
  const receive = (text) => {
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (!msg) return;
    if (msg.method) {
      const own = listeners.get(msg.sessionId || "");
      for (const listener of (own && own.get(msg.method)) || []) listener(msg.params || {});
      return;
    }
    const waiter = pending.get(msg.id);
    if (!waiter) return;
    pending.delete(msg.id);
    clearTimeout(waiter.timer);
    if (msg.error) waiter.reject(new Error(msg.error.message || "DevTools protocol error"));
    else waiter.resolve(msg.result || {});
  };
  // A message can come in several pieces, and a piece can hold several.
  let pieces = [];
  output.on("data", (chunk) => {
    let start = 0;
    for (let end = chunk.indexOf(0); end !== -1; end = chunk.indexOf(0, start)) {
      pieces.push(chunk.subarray(start, end));
      start = end + 1;
      const text = Buffer.concat(pieces).toString("utf8");
      pieces = [];
      receive(text);
    }
    if (start < chunk.length) pieces.push(chunk.subarray(start));
  });
  output.on("close", () => lose(closedPipe()));
  output.on("error", () => lose(closedPipe()));
  input.on("error", () => lose(closedPipe()));
  // A call that gets no answer in the time given says so (timedOut).
  const call = (method, params, wait) =>
    new Promise((resolve, reject) => {
      if (lost) return void reject(lost);
      const id = ++nextId;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Object.assign(new Error(`${method} timed out`), { timedOut: true }));
      }, wait);
      pending.set(id, { resolve, reject, timer, sessionId: "" });
      write(id, method, params, "");
    });
  // Whether the browser itself still answers, asked on the pipe when a call
  // to a tab got no answer in its time, and how long its answer took: the
  // milliseconds, or null when it gave none. The browser answers
  // Browser.getVersion by itself, whatever the page or its server does, in
  // a few milliseconds also on a busy machine: any answer will do, an error
  // too. It has ten seconds for that, or what is left of the run's time when
  // that is less, a second at least, as a busy machine can hold it still for
  // a while. None in that time, or a pipe that closes, says it has stopped
  // answering. Calls that run out together share one question, and each is
  // told how long it took.
  let asking = null;
  const answers = () => {
    if (!asking) {
      const asked = Date.now();
      asking = call("Browser.getVersion", {}, Math.max(1_000, Math.min(10_000, timeLeft())))
        .then(
          () => Date.now() - asked,
          (err) => (err.timedOut || err.closed ? null : Date.now() - asked),
        )
        .finally(() => (asking = null));
    }
    return asking;
  };
  const session = (sessionId) => {
    const own = new Map();
    listeners.set(sessionId, own);
    let ended = false;
    let crashed = null;
    let onCrash;
    const crashing = new Promise((resolve) => (onCrash = resolve));
    return {
      id: sessionId,
      // A call that gets no answer in its time says so (timedOut), and
      // whether the end of the run's time cut that short (outOfTime). One on
      // a pipe that has closed fails at once (closed), where it would wait
      // out its time for an answer that cannot come, and so does one once
      // the browser has stopped answering. A call to the browser itself,
      // and a call of the browser's own (Browser.*), that gets no answer
      // says that by itself; for one to a tab, the browser is asked first,
      // so a page or a server that does not answer is not taken for the
      // browser, and the call's own answer is still taken while the browser
      // is asked. When the browser answers within two seconds, the call
      // fails, as one the page or its server did not answer. When it takes
      // longer, it was held still itself, and the call can have run out for
      // that alone: the browser still has the call and answers it once it
      // goes on, so the call gets its wait again, cut to what is left of the
      // run's time, and the run goes on with its answer. It is not sent
      // again: the browser would do it twice, and Chrome answers a page
      // opened a second time that way with net::ERR_ABORTED. Still
      // unanswered after its second wait, the call fails in the same way, or
      // as the browser's when the browser does not answer either.
      send(method, params = {}, timeoutMs = 30_000) {
        if (lost) return Promise.reject(lost);
        if (crashed) return Promise.reject(crashed);
        if (ended) return Promise.reject(closedPipe());
        return new Promise((resolve, reject) => {
          const id = ++nextId;
          const waiter = { resolve, reject, timer: null, sessionId };
          let waitedAgain = false;
          const wait = () => {
            const given = Math.max(1_000, Math.min(timeoutMs, timeLeft()));
            waiter.timer = setTimeout(async () => {
              if (!pending.has(id)) return;
              const err = Object.assign(new Error(`${method} timed out`), { timedOut: true, outOfTime: given < timeoutMs });
              const took = !sessionId || method.startsWith("Browser.") ? null : await answers();
              // Answered meanwhile, or failed with the rest.
              if (!pending.has(id)) return;
              if (took === null) return void lose(err);
              if (took > HELD_STILL && !waitedAgain) {
                waitedAgain = true;
                return void wait();
              }
              pending.delete(id);
              reject(err);
            }, given);
          };
          pending.set(id, waiter);
          wait();
          write(id, method, params, sessionId);
        });
      },
      on(method, listener) {
        own.set(method, [...(own.get(method) || []), listener]);
      },
      // A tab whose page crashed, as the system ends a page's process when
      // the machine, or a job held to a memory limit, runs out of memory:
      // its calls still waiting fail with err at once (crashed), and so does
      // every call after it, as none of them can be answered, where each
      // would wait out its time. crashing settles with err then.
      crash(err) {
        if (crashed || !sessionId) return;
        crashed = err;
        for (const [id, waiter] of pending) {
          if (waiter.sessionId !== sessionId) continue;
          pending.delete(id);
          clearTimeout(waiter.timer);
          waiter.reject(err);
        }
        onCrash(err);
      },
      get crashed() {
        return crashed;
      },
      crashing,
      // A tab's session is let go of, and its calls still waiting fail
      // (closed); the browser's own closes the pipe.
      close() {
        if (ended) return;
        ended = true;
        listeners.delete(sessionId);
        if (!sessionId) {
          lose(closedPipe());
          input.destroy();
          output.destroy();
          return;
        }
        for (const [id, waiter] of pending) {
          if (waiter.sessionId !== sessionId) continue;
          pending.delete(id);
          clearTimeout(waiter.timer);
          waiter.reject(closedPipe());
        }
        if (!lost) write(++nextId, "Target.detachFromTarget", { sessionId }, "");
      },
      // The browser stopped answering (timedOut), or the pipe closed
      // (closed), when either has happened; null until then.
      get lost() {
        return lost;
      },
    };
  };
  const browser = session("");
  // The session a tab was given when it was attached to.
  browser.session = (sessionId) => {
    if (!sessionId) throw new Error("The browser gave its tab no session.");
    return session(sessionId);
  };
  return browser;
}

// A new tab, set to a desktop screen of the given size, in the browser
// launch() gave, with a session of its own on the browser's pipe, opened in
// the time a browser has for that, and with the guard in each document it
// shows. Headless Chrome says "HeadlessChrome" in its user agent, and some
// sites answer that with a stripped page; the tab says "Chrome", as the
// same browser with a window would.
async function openPage({ pipe, name, proxy = null, rule = null, signIns: given = signIns() }, { width, height }) {
  const wait = beforeReading();
  const until = Date.now() + wait;
  const left = () => Math.max(1_000, until - Date.now());
  let cdp;
  try {
    const { targetId } = await pipe.send("Target.createTarget", { url: "about:blank" }, wait);
    const { sessionId } = await pipe.send("Target.attachToTarget", { targetId, flatten: true }, left());
    cdp = pipe.session(sessionId);
    // The proxy the tab's requests go through, which navigate tells the page
    // the kit reads, the run's rule it holds them to, and the browser's user
    // names and passwords, which navigate keeps and gives.
    cdp.proxy = proxy;
    cdp.rule = rule;
    cdp.signIns = given;
    await cdp.send("Page.enable", {}, left());
    // A page that crashes ends the run at once (crash), as no call to it
    // gets an answer. A browser that does not take the call goes on
    // without, as before.
    cdp.on("Inspector.targetCrashed", () => cdp.crash(Object.assign(new Error("The browser's page crashed."), { crashed: true })));
    await cdp.send("Inspector.enable", {}, left()).catch((err) => {
      if (err.timedOut || err.closed) throw err;
    });
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: GUARD, worldName: GUARD_WORLD }, left());
    // The frames of other sites, each with the guard: cdp.frames holds their
    // sessions, and cdp.onFrame(watch) tells watch of each, those attached
    // already and those to come. A browser that does not take the call goes
    // on without, as before.
    const frames = new Set();
    const watchers = [];
    cdp.frames = frames;
    cdp.onFrame = (watch) => {
      watchers.push(watch);
      for (const frame of frames) watch(frame);
    };
    guardFrames(pipe, cdp, frames, watchers);
    await cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, left()).catch((err) => {
      if (err.timedOut || err.closed) throw err;
    });
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }, left());
    const { userAgent = "" } = await pipe.send("Browser.getVersion", {}, left()).catch((err) => {
      if (err.timedOut) throw err;
      return {};
    });
    if (userAgent.includes("HeadlessChrome")) {
      await cdp.send("Emulation.setUserAgentOverride", { userAgent: userAgent.replace("HeadlessChrome", "Chrome") }, left());
    }
    return cdp;
  } catch (err) {
    if (cdp) cdp.close();
    throw err.timedOut ? tooSlow(name, "open a page", wait) : err;
  }
}

// What Chrome says of a connection that cannot be made, by the system's
// word for it, as it says it of one of its own: the kit's proxy makes the
// browser's connections (see proxy.js), and the browser tells one the
// proxy could not make only as an empty answer or a tunnel that failed.
const NET_WORDS = {
  ECONNREFUSED: "net::ERR_CONNECTION_REFUSED",
  ECONNRESET: "net::ERR_CONNECTION_RESET",
  ECONNABORTED: "net::ERR_CONNECTION_ABORTED",
  ETIMEDOUT: "net::ERR_CONNECTION_TIMED_OUT",
  EHOSTUNREACH: "net::ERR_ADDRESS_UNREACHABLE",
  ENETUNREACH: "net::ERR_ADDRESS_UNREACHABLE",
  EHOSTDOWN: "net::ERR_ADDRESS_UNREACHABLE",
  EADDRNOTAVAIL: "net::ERR_ADDRESS_INVALID",
  ENOTFOUND: "net::ERR_NAME_NOT_RESOLVED",
};
const PROXY_SAID = new Set(["net::ERR_EMPTY_RESPONSE", "net::ERR_TUNNEL_CONNECTION_FAILED"]);

// errorText, what Chrome said of the request for address, or Chrome's word
// for the connection the kit's proxy could not make for it since it had
// failed made ones, where Chrome said only that the proxy failed it. An
// answer that is not HTTP as the proxy reads one (an error of Node's parser,
// HPE_...), which the browser was told nothing of, is told as Chrome tells
// such an answer of its own.
function proxyFailure(proxy, address, errorText, made = 0) {
  if (!proxy || !PROXY_SAID.has(errorText)) return errorText;
  let key;
  try {
    key = keyOf(new URL(address));
  } catch {
    return errorText;
  }
  const one = proxy.failed.filter((failed) => failed.n > made && failed.key === key).pop();
  if (!one) return errorText;
  return NET_WORDS[one.code] || (/^HPE_/.test(one.code) ? "net::ERR_INVALID_HTTP_RESPONSE" : "net::ERR_CONNECTION_FAILED");
}

// The notes on the requests the kit's proxy refused while the kit read the
// page (proxy.refused, see proxy.js): each address once, the first three of
// them, and how many more there were, at least that many when the proxy did
// not keep them all (past). One refused because its name was not found is
// left out: the page's visitors do not reach it either. So are those made
// before the kit had opened a page, which are the browser's own.
function proxyNotes(refused = [], past = false) {
  const named = new Set();
  const list = refused.filter(({ what, why, page }) => page && why !== UNRESOLVED && !named.has(what) && named.add(what));
  const notes = list.slice(0, 3).map(({ page, what, why }) => `While easyfontkit read ${page}, the browser asked for ${what}, which ${why}: it was not reached.`);
  const more = Math.max(0, list.length - 3) + (past ? 1 : 0);
  if (more > 0) notes.push(`${past ? "At least " : ""}${more} more ${more === 1 ? "address the browser asked for was" : "addresses the browser asked for were"} not reached either.`);
  return notes;
}

// The answers of Page.navigate after which the address is asked for once
// more. With each of them the connection the page was asked for over was
// closed before the page came, and the browser can be the one that closed
// it: Chrome closes its connections as it makes its certificate verifier
// anew, which it still does once as it starts (see FEATURES_OFF), and as an
// address of the machine changes, which a container that starts beside the
// run does. With such an answer the navigation the run asked for is over,
// whatever Chrome tried by itself before it answered: more handshakes after
// a closed one (a server that closed every handshake got six to eight
// connections before the answer when the page was asked for at once, and
// two when a redirect led to it, on Chrome 155), or the request once more
// on a new connection when the closed one had been made ahead of the
// request. Its error page asks again by itself about a second after the
// error and five seconds after that (seen on Chrome 155), and a run does
// not stay on that page: it asks again at once or ends. A change that comes
// in two steps, as the two ends of a new interface pair are announced one
// after the other, can end the second try too, and the run then stops, as
// 0.1.6 stopped at the first such answer. A connection the site closed in its
// handshake gets the first on Linux, on Windows the fifth, and on macOS the
// sixth, a word that stays the site's own elsewhere.
const CLOSED_UNDER = new Set(["net::ERR_CONNECTION_CLOSED", "net::ERR_SOCKET_NOT_CONNECTED", "net::ERR_CERT_VERIFIER_CHANGED", "net::ERR_NETWORK_CHANGED", "net::ERR_CONNECTION_ABORTED", ...(process.platform === "darwin" ? ["net::ERR_CONNECTION_RESET"] : [])]);

// Asks the tab for the address and gives the error the browser answers
// with, none when the page came. The server gets the run's time to answer,
// less a minute for reading the page: 30 s at least, and never more than
// the run has left. An error says how many seconds a server that did not
// answer had (noAnswer), as the one that did not can be one a redirect led
// to.
async function ask(cdp, url) {
  const answer = beforeReading();
  try {
    return (await cdp.send("Page.navigate", { url }, answer)).errorText;
  } catch (err) {
    if (!err.timedOut) throw err;
    const seconds = Math.round(answer / 1000);
    throw Object.assign(new Error(`Could not open ${url}: no answer in ${seconds} s. The site may be down or slow; try again later, or give it more time with --timeout.`), { noAnswer: seconds });
  }
}

// Has the tab ask the kit for the user name and the password of a site that
// asks for them, as Chrome does once Fetch.enable was given
// handleAuthRequests, and gives it those of the address it opens (signin.js).
// Chrome asks so only for what Fetch holds: the documents, the page's and its
// frames', and all that is asked of the site itself, as a page can be open to
// all while its style sheets, fonts and data are not. Each is then held before
// it is asked for and gets let on at once. The frames of other sites have
// sessions of their own, which are not told to ask. An answer that Chrome does
// not take, as for a request that is gone, is passed over.
async function answerSignIns(cdp) {
  if (cdp.answersSignIns) return;
  cdp.answersSignIns = true;
  const reply = (method, params) => cdp.send(method, params).catch(() => {});
  cdp.on("Fetch.requestPaused", ({ requestId }) => reply("Fetch.continueRequest", { requestId }));
  cdp.on("Fetch.authRequired", (question) => reply("Fetch.continueWithAuth", { requestId: question.requestId, authChallengeResponse: cdp.signIns.answer(question) }));
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*", resourceType: "Document", requestStage: "Request" }, ...cdp.signIns.patterns], handleAuthRequests: true });
}

// Opens the address and waits for its load event, at most 30 s: a page that
// never finishes loading (a stuck tracking script) is read as it stands.
// The wait's timer is cleared once the page has loaded, or it would keep
// the process alive for the rest of the 30 s after the kit is done. Returns
// the address the tab ended on, after any redirects, or the one asked when
// the tab has moved on to one that is not a web address, like about:blank.
//
// An address whose connection was closed under it (CLOSED_UNDER) is asked
// for once more, with its own time to answer, and the run says nothing of
// the first try: the page that comes is read as if it had come at once. A
// second failure is the run's, as a first one of any other kind is.
//
// An address with a user name and a password in it is opened, and told, without
// them, and the browser is given the two when the site asks. A browser that was
// given none is not told to ask.
async function navigate(cdp, address) {
  const url = cdp.signIns.openAs(address);
  if (cdp.proxy) cdp.proxy.reading = url;
  if (cdp.signIns.any) await answerSignIns(cdp);
  let loaded = new Promise((resolve) => cdp.on("Page.loadEventFired", resolve));
  let errorText = await ask(cdp, url);
  if (CLOSED_UNDER.has(errorText)) {
    // The first try left Chrome's error page in the tab, and that page's
    // own commit (a Page.frameNavigated with unreachableUrl) and its own
    // load event can come after the second Page.navigate was sent, where
    // the first try's wait would take the load event for the page's. So
    // the second try waits for a load event that comes after the tab took
    // a page that is not an error page.
    let committed = false;
    loaded = new Promise((resolve) => {
      cdp.on("Page.frameNavigated", ({ frame }) => {
        if (frame && !frame.parentId && !frame.unreachableUrl) committed = true;
      });
      cdp.on("Page.loadEventFired", () => committed && resolve());
    });
    errorText = await ask(cdp, url);
  }
  if (errorText) throw Object.assign(new Error(`Could not open ${url}: ${errorText}`), { errorText });
  let timer;
  const late = new Promise((resolve) => (timer = setTimeout(resolve, Math.max(1_000, Math.min(30_000, timeLeft() - 60_000)))));
  await Promise.race([loaded, late, cdp.crashing || late]);
  clearTimeout(timer);
  if (cdp.crashed) throw cdp.crashed;
  const now = await currentAddress(cdp);
  return /^https?:/i.test(now) ? now : url;
}

// The address the tab shows now, from its history: with the #fragment, and
// after any redirect, script or meta refresh that moved it on. Empty when
// the browser does not say.
async function currentAddress(cdp) {
  try {
    const { currentIndex, entries } = await cdp.send("Page.getNavigationHistory");
    return (entries[currentIndex] || {}).url || "";
  } catch {
    return "";
  }
}

module.exports = { findChrome, launch, killBrowsers, connect, openPage, stoppedAnswering, navigate, currentAddress, triedSoFar, handedOut, startSaid, tempTooLong, removed, proxyFailure, proxyNotes, downloadLine, GUARD_WORLD, TRIED_KEPT, STAND_INS, HANDLERS, CLOSED_UNDER, TEMP_MOST };
