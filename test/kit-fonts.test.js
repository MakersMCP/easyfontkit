"use strict";

// The kit end to end in a real headless browser (skipped when none is
// installed), against pages served from this process: a page's fonts, their
// files and licenses, what reaches fonts.css, web fonts the browser did not
// get, refused or drew with a fallback, a page that replaces the functions
// the kit reads it with, and what the browser asks the network for, as a site
// on plain http, a page asked for once more, WebRTC and its own requests;
// plus the address and folder rules, the folder's lock and the moves of a new
// kit, a run stopped by a signal, the package's versions and manifests, and
// the CLI's own answers, which need no browser.

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const dgram = require("node:dgram");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const test = require("node:test");
const { Worker } = require("node:worker_threads");
const { makeFontKit, normalizeUrl, prepareDir, earlierKit, saveKit, plainPath, makeFolderIn, writeFileIn } = require("../skills/easyfontkit/scripts/lib/kit");
const { findChrome, launch, openPage, navigate } = require("../skills/easyfontkit/scripts/lib/chrome");
const { setTimeLimit } = require("../skills/easyfontkit/scripts/lib/time");
const { fixture, interAs, shText } = require("./helpers");
const { mdLine } = require("../skills/easyfontkit/scripts/lib/text");
const { ruleFor } = require("../skills/easyfontkit/scripts/lib/rule");
const { OWN_NAME } = require("../skills/easyfontkit/scripts/lib/proxy");
const { CLI, serve, run, snapshot, earlierKitIn, sleep, onTheWeb, webEnv } = require("./kit-helpers");

const noBrowser = !findChrome() && "no Chrome, Chromium, Edge or Brave installed";
const noSignals = process.platform === "win32" && "no POSIX signals or shell scripts on Windows";

// GitHub's runners come with a browser (see test.yml), and every test of the
// kit-*.test.js files that starts one is skipped where none is found, so a
// runner that had none would skip them all and still pass. The three that
// also need Linux (noDownloads, in kit-guard.test.js) run on GitHub's Ubuntu
// runners whenever a browser is found. The test of the desktop's portal, in
// kit-guard.test.js, also needs dbus-daemon and a Python with Gio, which
// test.yml does not install, and is skipped where either is missing: this
// test does not check that. A job that runs without a browser on purpose, as
// test.yml's in a container, says so in EASYFONTKIT_TESTS_WITHOUT_BROWSER. The
// browser's version is said here, as a test that fails on what Chrome does is
// read against it.
const without = process.env.EASYFONTKIT_TESTS_WITHOUT_BROWSER;
test("on GitHub's runners a browser is found, so no test that starts one is skipped there for want of one", { skip: process.env.GITHUB_ACTIONS !== "true" ? "not on a GitHub runner" : without ? `the job runs without a browser: ${without}` : false }, (t) => {
  const found = findChrome();
  assert.ok(found, "no Chrome, Chromium, Edge or Brave was found on this runner, so the tests that start a browser were skipped");
  t.diagnostic(`the tests' browser is ${found}, ${String(spawnSync(found, ["--version"], { encoding: "utf8", timeout: 30_000 }).stdout).trim()}`);
});

const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

// A new kit, written into its part folder as makeFontKit writes it.
function newKitIn(part, names = []) {
  writeFileIn(path.join(part, "fonts.json"), JSON.stringify({ version: 1, generator: "easyfontkit test", families: [{ files: names.map((name) => ({ file: `files/${name}`, bytes: 3, sha256: sha256("new") })) }] }));
  writeFileIn(path.join(part, "FONTS.md"), "new\n");
  writeFileIn(path.join(part, "fonts.css"), "new\n");
  makeFolderIn(path.join(part, "files"));
  for (const name of names) writeFileIn(path.join(part, "files", name), "new");
}

// What a run says of a folder that is not the one it looked at any more.
const CAME = "another folder came in its place while the run worked";
const RUNS_IN = "the folder easyfontkit runs in was moved or removed, or another came in its place, while the run worked";
const AGAIN = "Run it again, or pick another folder with --out.";

// A path a run gives node:fs by the names on it: on Linux it goes through a
// folder the run holds open, as /proc/self/fd/21/fonts.json.
const byNames = (at) => String(at).replace(/^\/proc\/self\/fd\/\d+/, (folder) => fs.readlinkSync(folder));

// Loaded before the CLI: a browser and a page that stand in for real ones, and
// a read of the page that takes the step given and gives a page of body text in
// Arial.
const readOf = (step) => {
  const lib = path.resolve(__dirname, "../skills/easyfontkit/scripts/lib");
  return `const chrome = require(${JSON.stringify(path.join(lib, "chrome.js"))});
const scan = require(${JSON.stringify(path.join(lib, "scan.js"))});
chrome.launch = async () => ({ name: "chrome", sandboxed: false, proxy: { refused: [] }, close: async () => {} });
chrome.openPage = async () => ({ crashing: null, crashed: null, lost: null, close() {} });
scan.scanPage = async () => {
  ${step}
  const face = { familyName: "Liberation Sans", postScriptName: "", custom: false, glyphs: 40, italicGlyphs: 0, weights: { 400: 40 }, stacks: { "Arial, sans-serif": 40 }, nodes: [] };
  return { pageUrl: "http://127.0.0.1:9/", first: "", answer: { status: 200, url: "http://127.0.0.1:9/" }, failed: null, left: "", stalled: null, title: "", challenge: "", roles: { body: [face] }, cut: [], files: [], skipped: [], refusedRead: [], unread: [], rules: [], faces: [], loaded: [], asked: [], labels: new Map(), tried: [] };
};
`;
};

// Whether a process has ended. One whose parent went before it is a zombie
// until the system's first process asks how it ended, and the first process of
// a container may never ask: as node or tail there, it left the browser of a
// run that was stopped as one that still ran.
const gone = (pid) => {
  try {
    process.kill(pid, 0);
  } catch {
    return true;
  }
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    return /^[ZX]/.test(stat.slice(stat.lastIndexOf(")") + 2));
  } catch {
    // Gone since on Linux; macOS has no /proc.
    return process.platform === "linux";
  }
};

// A heading font that sells itself, an open body font declared under
// another CSS name, a second heading font whose file hides its names, and
// code in the visitor's own monospace font.
const ACME = interAs({
  names: {
    0: "Copyright 2026 Acme Type. All rights reserved.",
    1: "Acme Display",
    2: "Regular",
    4: "Acme Display",
    6: "AcmeDisplay-Regular",
    8: "Acme Type",
    13: "Webfont sold by Acme Type, for use of the licensee only.",
    14: "https://acme.example/license",
  },
  fsType: 0x0004,
});
const SECRET = interAs({ names: { 1: ".\u007f", 2: "\u007f", 6: "\u007f", 8: "Secret Foundry", 14: "https://secret.example/eula" } });
const PAGE = {
  "/": {
    type: "text/html",
    body: `<!doctype html><html><head><title>Acme</title>
      <link rel="stylesheet" href="/css/site.css">
      <style>
        h1 { font-family: "Acme Display", sans-serif; font-weight: 700; }
        h2 { font-family: "Secret Grotesk", sans-serif; font-weight: 400; }
        p, button { font-family: "Body Sans", "Helvetica Neue", Arial, sans-serif; }
        pre, code { font-family: ui-monospace, "SF Mono", monospace; }
      </style></head>
      <body>
        <h1>Tools for teams that ship faster than ever before</h1>
        <h2>Plan and launch</h2>
        <p>Acme keeps the plan, the code and the launch in one place, so a team of five can work like a team of fifty.</p>
        <p>Every part of the work stays where the team can see it, from the first sketch to the release notes.</p>
        <button>Start free</button>
        <pre><code>npx acme init --team five</code></pre>
      </body></html>`,
  },
  "/css/site.css": {
    type: "text/css",
    body: `@font-face { font-family: "Acme Display"; src: url("../fonts/acme-display.ttf") format("truetype"); font-weight: 700; }
      @font-face { font-family: "Body Sans"; src: url("../fonts/inter.woff2") format("woff2"); font-weight: 400; unicode-range: U+0000-00FF; }
      @font-face { font-family: "Secret Grotesk"; src: url("/fonts/secret.ttf") format("truetype"); font-weight: 400; }`,
  },
  "/fonts/acme-display.ttf": { type: "font/ttf", body: ACME },
  "/fonts/inter.woff2": { type: "font/woff2", body: fixture("inter-latin-400.woff2") },
  "/fonts/secret.ttf": { type: "font/ttf", body: SECRET },
};

test("addresses: bare domains get https, anything else is refused", () => {
  assert.equal(normalizeUrl("acme.com"), "https://acme.com/");
  assert.equal(normalizeUrl("http://acme.com/docs"), "http://acme.com/docs");
  assert.throws(() => normalizeUrl("ftp://acme.com"), /Not a web address/);
  assert.throws(() => normalizeUrl(""), /Give a website address/);
});

test("never writes into a folder that holds someone else's files, and reads an earlier kit without changing it", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-dir-"));
  try {
    assert.equal(earlierKit(path.join(dir, "missing")), null);
    assert.equal(earlierKit(dir), null);
    fs.writeFileSync(path.join(dir, "notes.txt"), "mine");
    assert.throws(() => earlierKit(dir), /not empty and holds no earlier font kit/);
    await assert.rejects(saveKit(dir, () => assert.fail("nothing is written")), /not empty and holds no earlier font kit/);
    assert.deepEqual(fs.readdirSync(dir), ["notes.txt"]);
    // An earlier kit's font files, by name only and only as files: a folder
    // under a name it lists is not the kit's.
    fs.rmSync(path.join(dir, "notes.txt"));
    fs.mkdirSync(path.join(dir, "files", "keep"), { recursive: true });
    fs.writeFileSync(path.join(dir, "files", "keep", "mine.txt"), "mine");
    fs.writeFileSync(path.join(dir, "files", "acme-400.woff2"), "wOF2 old");
    fs.writeFileSync(path.join(dir, "FONTS.md"), "old");
    const old = { version: 1, generator: "easyfontkit 0.1.0", families: [{ files: [{ file: "../../escape.woff2", bytes: 8 }, { file: "files/acme-400.woff2", bytes: 8 }, { file: "files/keep", bytes: 8 }, { file: "files/gone.woff2", bytes: 8 }] }] };
    fs.writeFileSync(path.join(dir, "fonts.json"), JSON.stringify(old));
    const before = snapshot(dir);
    assert.deepEqual(earlierKit(dir), { files: ["acme-400.woff2"] });
    assert.deepEqual(snapshot(dir), before);
    // Something other than a file where the new kit puts one, or other than
    // a folder where it puts its files, is refused before the page is read.
    for (const [name, make] of [["fonts.css", (at) => fs.mkdirSync(at)], ["files", (at) => fs.writeFileSync(at, "mine")]]) {
      const kept = path.join(dir, `${name}.kept`);
      if (fs.existsSync(path.join(dir, name))) fs.renameSync(path.join(dir, name), kept);
      make(path.join(dir, name));
      assert.throws(() => earlierKit(dir), { message: `No kit can be saved in ${dir}: ${path.join(dir, name)} is not a ${name === "files" ? "folder" : "file"}. Move it away, or pick another folder with --out.` });
      fs.rmSync(path.join(dir, name), { recursive: true });
      if (fs.existsSync(kept)) fs.renameSync(kept, path.join(dir, name));
    }
    // The lock, the marker of a waiter taking a stale lock over and the
    // part folders of runs do not count.
    const empty = path.join(dir, "empty");
    fs.mkdirSync(path.join(empty, ".easyfontkit-part-1-0000000a"), { recursive: true });
    fs.writeFileSync(path.join(empty, ".easyfontkit-lock"), "1");
    fs.writeFileSync(path.join(empty, ".easyfontkit-lock.stale"), "");
    assert.equal(earlierKit(empty), null);
    // A folder that holds no kit is refused for that, also when something
    // stands in it under the name of a kit file: moving that away would not
    // make it a kit.
    const site = path.join(dir, "site");
    fs.mkdirSync(path.join(site, "FONTS.md"), { recursive: true });
    fs.writeFileSync(path.join(site, "index.html"), "mine");
    const none = { message: `${site} is not empty and holds no earlier font kit. Pick another folder with --out.` };
    assert.throws(() => earlierKit(site), none);
    fs.rmdirSync(path.join(site, "FONTS.md"));
    fs.writeFileSync(path.join(site, "files"), "mine");
    assert.throws(() => earlierKit(site), none);
    if (process.platform !== "win32") {
      fs.rmSync(path.join(site, "files"));
      fs.symlinkSync(empty, path.join(site, "files"));
      assert.throws(() => earlierKit(site), none);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a run that fails leaves the earlier kit exactly as it was, and a first run that fails makes no folder", async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-keep-"));
  const env = { ...process.env, CHROME_PATH: path.join(parent, "no-chrome") };
  try {
    const dir = path.join(parent, "kit");
    earlierKitIn(dir);
    const before = snapshot(dir);
    const failed = spawnSync(process.execPath, [CLI, "acme.example", "--out", dir], { encoding: "utf8", env });
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /No Chrome, Chromium, Edge or Brave found/);
    assert.deepEqual(snapshot(dir), before);
    const deep = path.join(parent, "new", "deep", "kit");
    assert.equal(spawnSync(process.execPath, [CLI, "acme.example", "--out", deep], { env }).status, 1);
    assert.deepEqual(fs.readdirSync(parent).sort(), ["kit"]);
    // A save that fails removes the folders made for it, too.
    await assert.rejects(saveKit(deep, () => assert.fail("no kit")), /no kit/);
    assert.deepEqual(fs.readdirSync(parent).sort(), ["kit"]);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("the files an earlier kit's fonts.json lists are its own only while they are the ones it recorded: a file it did not make, one changed since, a link, a folder or a path out of files/ stays, whatever the list says", async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-list-"));
  try {
    const dir = path.join(parent, "kit");
    const outside = path.join(parent, "outside.woff2");
    fs.writeFileSync(outside, "wOF2 outside");
    // A kit as this version writes it, with each file's size and sha256.
    await saveKit(dir, (part) => newKitIn(part, ["made-400.woff2", "changed-400.woff2", "cut-400.woff2"]));
    const files = path.join(dir, "files");
    fs.writeFileSync(path.join(files, "changed-400.woff2"), "own");
    fs.writeFileSync(path.join(files, "cut-400.woff2"), "ne");
    // The list as someone else may have written it, over files of the
    // user's: by a path that goes round, by a path elsewhere, by a sha256 or
    // a size that is not the file's, by none, and by those of a kit of 0.2.1
    // or older, which recorded no sha256: one of a font written after it, as
    // a font of the same size the user put in the place of the kit's, stays.
    fs.writeFileSync(path.join(files, "notes.txt"), "mine");
    fs.writeFileSync(path.join(files, "passwd"), "mine");
    fs.writeFileSync(path.join(files, "letter.txt"), "a letter of mine");
    fs.writeFileSync(path.join(files, "old-400.woff2"), "wOF2 as an older kit left it");
    fs.writeFileSync(path.join(files, "mine-400.woff2"), "wOF2 a font of mine");
    fs.mkdirSync(path.join(files, "folder"));
    if (process.platform !== "win32") fs.symlinkSync(outside, path.join(files, "link.woff2"));
    const list = JSON.parse(fs.readFileSync(path.join(dir, "fonts.json"), "utf8"));
    const right = { bytes: 4, sha256: sha256("mine") };
    list.families[0].files.push(
      { file: "files/../../../files/notes.txt", ...right },
      { file: "files/./notes.txt", ...right },
      { file: "/etc/passwd", ...right },
      { file: "files\\passwd", ...right },
      { file: "files/letter.txt", bytes: 16 },
      { file: "files/letter.txt", bytes: 16, sha256: sha256("another letter") },
      { file: "files/old-400.woff2", bytes: 28 },
      { file: "files/later-400.woff2", bytes: 28 },
      { file: "files/mine-400.woff2", bytes: 20 },
      { file: "files/mine-400.woff2" },
      { file: "files/folder", bytes: 4096 },
      { file: "files/link.woff2", bytes: 12, sha256: sha256("wOF2 outside") },
      { file: ["files/notes.txt"], ...right },
      null,
    );
    fs.writeFileSync(path.join(dir, "fonts.json"), JSON.stringify(list));
    fs.writeFileSync(path.join(files, "later-400.woff2"), "wOF2 a font of my own, later");
    assert.equal(fs.statSync(path.join(files, "later-400.woff2")).size, 28);
    const later = fs.statSync(path.join(dir, "fonts.json")).mtimeMs / 1_000 + 1;
    fs.utimesSync(path.join(files, "later-400.woff2"), later, later);
    assert.deepEqual(earlierKit(dir).files.sort(), ["made-400.woff2", "old-400.woff2"]);
    const stay = () => snapshot(files, { folderTimes: false }).filter((line) => !/^(?:made|old|new)-400\.woff2 /.test(line));
    const before = stay();
    let kept;
    await saveKit(dir, (part, own) => {
      kept = own;
      newKitIn(part, ["new-400.woff2"]);
    });
    assert.deepEqual(stay(), before);
    assert.deepEqual(kept.sort(), ["changed-400.woff2", "cut-400.woff2", "folder", "later-400.woff2", "letter.txt", ...(process.platform === "win32" ? [] : ["link.woff2"]), "mine-400.woff2", "notes.txt", "passwd"]);
    assert.deepEqual(fs.readdirSync(files).sort(), [...kept, "new-400.woff2"].sort());
    assert.equal(fs.readFileSync(outside, "utf8"), "wOF2 outside");
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a fonts.json that belongs to another user than the files it lists, as one written anew in a shared folder does, takes none of them", { skip: !process.getuid && "no owners to compare on Windows" }, () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-owner-"));
  const { openSync, fstatSync } = fs;
  try {
    earlierKitIn(parent);
    assert.deepEqual(earlierKit(parent).files, ["acme-400.woff2"]);
    const open = new Set();
    fs.openSync = (file, ...rest) => {
      const fd = openSync(file, ...rest);
      if (String(file) === path.join(parent, "fonts.json")) open.add(fd);
      else open.delete(fd);
      return fd;
    };
    fs.fstatSync = (fd, ...rest) => {
      const stat = fstatSync(fd, ...rest);
      return open.has(fd) ? Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, { uid: stat.uid + 1 }) : stat;
    };
    assert.deepEqual(earlierKit(parent).files, []);
  } finally {
    Object.assign(fs, { openSync, fstatSync });
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a folder under the name of a run's part folder goes once that run has ended only when a run made it: one without the mark a run writes in it, or with another's, stays with what it holds", async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-marks-"));
  try {
    const dir = path.join(parent, "kit");
    earlierKitIn(dir);
    const ended = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout;
    const part = (n) => `.easyfontkit-part-${ended}-0000000${n}`;
    const made = part(1);
    // The user's own folder, moved to such a name; a copy of a run's folder
    // under a name of its own; a mark that is a folder; and a mark that is a
    // link to a file that holds the name.
    const stay = [part(2), part(3), part(4), ...(process.platform === "win32" ? [] : [part(5)])];
    for (const name of [made, ...stay]) {
      fs.mkdirSync(path.join(dir, name));
      fs.writeFileSync(path.join(dir, name, "letter.txt"), "mine");
    }
    fs.writeFileSync(path.join(dir, made, "part.txt"), made);
    fs.writeFileSync(path.join(dir, part(3), "part.txt"), made);
    fs.mkdirSync(path.join(dir, part(4), "part.txt"));
    if (process.platform !== "win32") {
      fs.writeFileSync(path.join(parent, "name"), part(5));
      fs.symlinkSync(path.join(parent, "name"), path.join(dir, part(5), "part.txt"));
    }
    let marked;
    await saveKit(dir, (own) => {
      marked = [fs.readFileSync(path.join(own, "part.txt"), "utf8"), path.basename(own)];
      newKitIn(own);
    });
    assert.equal(marked[0], marked[1], "a run marks its part folder with its name");
    assert.deepEqual(fs.readdirSync(dir).sort(), [...stay, "FONTS.md", "files", "fonts.css", "fonts.json"].sort());
    for (const name of stay) assert.equal(fs.readFileSync(path.join(dir, name, "letter.txt"), "utf8"), "mine");
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a named pipe or a link under the name of an earlier kit's fonts.json, of the folder's lock or of a run's list of moves is not read, so a run waits for no program to write in it and takes nothing from another file", { skip: process.platform === "win32" && "no named pipes in a folder on Windows" }, () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-pipes-"));
  // A save into a folder, in a process of its own, as a read of the pipe
  // would hold this one.
  const lib = path.resolve(__dirname, "../skills/easyfontkit/scripts/lib/kit.js");
  const script = `
const fs = require("node:fs");
const path = require("node:path");
const { saveKit } = require(${JSON.stringify(lib)});
const during = process.argv[2];
saveKit(process.argv[1], (part, own) => {
  if (during) {
    fs.rmSync(path.join(process.argv[1], ".easyfontkit-lock"));
    require("node:child_process").execFileSync("mkfifo", [path.join(process.argv[1], ".easyfontkit-lock")]);
  }
  for (const name of ["fonts.json", "FONTS.md", "fonts.css"]) fs.writeFileSync(path.join(part, name), "new");
}).then(() => console.log("saved"), (err) => console.log(err.message));
`;
  const save = (dir, during = "") => {
    const { status, signal, stdout, stderr } = spawnSync(process.execPath, ["-e", script, dir, during], { encoding: "utf8", timeout: 30_000, killSignal: "SIGKILL" });
    return { status, signal, said: `${stdout}${stderr}`.trim() };
  };
  const pipe = (file) => assert.equal(spawnSync("mkfifo", [file]).status, 0);
  const folder = (name) => {
    const dir = path.join(parent, name);
    earlierKitIn(dir);
    return dir;
  };
  try {
    const kit = folder("kit");
    fs.rmSync(path.join(kit, "fonts.json"));
    pipe(path.join(kit, "fonts.json"));
    const none = { status: 0, signal: null, said: `${kit} is not empty and holds no earlier font kit. Pick another folder with --out.` };
    assert.deepEqual(save(kit), none);
    // A link to another kit's fonts.json, which lists a file this folder
    // has too.
    fs.rmSync(path.join(kit, "fonts.json"));
    fs.symlinkSync(path.join(folder("other"), "fonts.json"), path.join(kit, "fonts.json"));
    assert.deepEqual(save(kit), none);
    assert.deepEqual(fs.readdirSync(path.join(kit, "files")).sort(), ["acme-400.woff2", "notes.txt"]);
    // The lock, as one a run killed long ago left, and as the run's own
    // while it writes.
    const locked = folder("locked");
    pipe(path.join(locked, ".easyfontkit-lock"));
    fs.utimesSync(path.join(locked, ".easyfontkit-lock"), new Date(1e12), new Date(1e12));
    assert.deepEqual(save(locked), { status: 0, signal: null, said: "saved" });
    assert.deepEqual(save(folder("swapped"), "during"), { status: 0, signal: null, said: "saved" });
    // A link to a file that holds the number of a process that ended is no
    // lock of that run's: it is told by its own age, as the pipe is.
    const linked = folder("linked");
    fs.writeFileSync(path.join(parent, "pid"), "999999999");
    fs.symlinkSync(path.join(parent, "pid"), path.join(linked, ".easyfontkit-lock"));
    fs.lutimesSync(path.join(linked, ".easyfontkit-lock"), new Date(1e12), new Date(1e12));
    assert.deepEqual(save(linked), { status: 0, signal: null, said: "saved" });
    assert.equal(fs.readFileSync(path.join(parent, "pid"), "utf8"), "999999999");
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a folder the kit cannot be saved in is refused before the browser starts", { skip: (process.platform === "win32" && "no modes on Windows") || (process.getuid && process.getuid() === 0 && "root may write anywhere") }, () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-check-"));
  // No browser: a check that came after it would say so instead.
  const env = { ...process.env, CHROME_PATH: path.join(parent, "no-chrome") };
  const cli = (out) => spawnSync(process.execPath, [CLI, "acme.example", "--out", out], { encoding: "utf8", env });
  try {
    const locked = path.join(parent, "locked");
    fs.mkdirSync(locked);
    fs.chmodSync(locked, 0o555);
    // A folder this user may not enter, found on the way up to --out.
    const noenter = path.join(parent, "noenter");
    fs.mkdirSync(noenter);
    fs.chmodSync(noenter, 0o600);
    const file = path.join(parent, "notes.txt");
    fs.writeFileSync(file, "mine");
    const kit = path.join(parent, "kit");
    earlierKitIn(kit);
    fs.rmSync(path.join(kit, "FONTS.md"));
    fs.mkdirSync(path.join(kit, "FONTS.md"));
    // The same folder where a kit file goes, in a folder that holds no kit.
    const site = path.join(parent, "site");
    fs.mkdirSync(path.join(site, "FONTS.md"), { recursive: true });
    fs.writeFileSync(path.join(site, "index.html"), "mine");
    const before = snapshot(parent);
    const refused = {
      [path.join(locked, "kit")]: `This user may not write in ${locked}, so ${path.join(locked, "kit")} cannot be made there. Pick another folder with --out.`,
      [locked]: `This user may not write in ${locked}. Pick another folder with --out.`,
      [path.join(noenter, "kit")]: `This user may not write in ${noenter}, so ${path.join(noenter, "kit")} cannot be made there. Pick another folder with --out.`,
      [file]: `${file} is not a folder. Pick another folder with --out.`,
      [path.join(file, "kit")]: `${file} is not a folder, so ${path.join(file, "kit")} cannot be made there. Pick another folder with --out.`,
      [kit]: `No kit can be saved in ${kit}: ${path.join(kit, "FONTS.md")} is not a file. Move it away, or pick another folder with --out.`,
      [site]: `${site} is not empty and holds no earlier font kit. Pick another folder with --out.`,
    };
    for (const [out, message] of Object.entries(refused)) {
      const run = cli(out);
      assert.equal(run.status, 1, out);
      assert.equal(run.stderr, `easyfontkit: ${message}\n`);
    }
    assert.deepEqual(snapshot(parent), before);
  } finally {
    fs.chmodSync(path.join(parent, "locked"), 0o755);
    fs.chmodSync(path.join(parent, "noenter"), 0o755);
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("an --out that is a broken link, one that leads to a name its disk does not take among them, or a link loop is refused before the page is read", { skip: process.platform === "win32" && "no symlinks of this kind on Windows" }, () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-link-"));
  const env = { ...process.env, CHROME_PATH: path.join(parent, "no-chrome") };
  const cli = (out) => spawnSync(process.execPath, [CLI, "acme.example", "--out", out], { encoding: "utf8", env });
  try {
    // A link to a folder that is not there.
    const broken = path.join(parent, "broken");
    fs.symlinkSync(path.join(parent, "nowhere", "kit"), broken);
    const run1 = cli(broken);
    assert.equal(run1.status, 1);
    assert.equal(run1.stderr, `easyfontkit: ${broken} is a link to a folder that is not there. Pick another folder with --out.\n`);
    // And on the way to --out.
    const below = cli(path.join(broken, "kit"));
    assert.equal(below.status, 1);
    assert.equal(below.stderr, `easyfontkit: ${broken} is a link to a folder that is not there, so ${path.join(broken, "kit")} cannot be made there. Pick another folder with --out.\n`);
    // A link to a folder whose name, 99 letters of 3 bytes, this disk does
    // not take, as one made on an NTFS disk that is not in place now: the
    // system answers for the name, not for the folder, and the run went on
    // to words of Node's or of a path too long.
    const far = path.join(parent, "far");
    fs.symlinkSync(path.join(parent, "\u65e5".repeat(99)), far);
    assert.equal(cli(far).stderr, `easyfontkit: ${far} is a link to a folder that is not there. Pick another folder with --out.\n`);
    assert.equal(cli(path.join(far, "kit")).stderr, `easyfontkit: ${far} is a link to a folder that is not there, so ${path.join(far, "kit")} cannot be made there. Pick another folder with --out.\n`);
    // A loop of links on the way to --out.
    fs.symlinkSync(path.join(parent, "b"), path.join(parent, "a"));
    fs.symlinkSync(path.join(parent, "a"), path.join(parent, "b"));
    const run2 = cli(path.join(parent, "a", "kit"));
    assert.equal(run2.status, 1);
    assert.equal(run2.stderr, `easyfontkit: ${path.join(parent, "a", "kit")} is not a folder this run can use. Pick another folder with --out.\n`);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("an --out with a .. in it is read as its text says, so the folder a run looks at is the one it saves in: a name before the .. that is no folder's, or that no disk takes, is left out with it, and a link before it is not followed", { skip: process.platform === "win32" && "no symlinks of this kind on Windows" }, () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-up-"));
  const env = { ...process.env, CHROME_PATH: path.join(parent, "no-chrome") };
  const cli = (out) => spawnSync(process.execPath, [CLI, "acme.example", "--out", out], { cwd: parent, encoding: "utf8", env }).stderr;
  try {
    // Until 0.2.1 the first stopped with Node's ENAMETOOLONG, and the last
    // was looked at beside where the link leads and saved beside the link.
    for (const out of [`${"\u65e5".repeat(86)}/../kit`, "gone/../kit"]) assert.match(cli(out), /^easyfontkit: No Chrome, Chromium, Edge or Brave found: CHROME_PATH is /, out);
    fs.mkdirSync(path.join(parent, "elsewhere", "there"), { recursive: true });
    fs.symlinkSync(path.join("elsewhere", "there"), path.join(parent, "link"));
    fs.mkdirSync(path.join(parent, "site"));
    fs.writeFileSync(path.join(parent, "site", "index.html"), "mine");
    assert.equal(cli("link/../site"), "easyfontkit: site is not empty and holds no earlier font kit. Pick another folder with --out.\n");
    assert.deepEqual(fs.readdirSync(parent).sort(), ["elsewhere", "link", "site"], "nothing was made");
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a kit goes to no folder through a link that leads out of the folder the run was started in, as a project from someone else can bring one: an --out that is a link, one below it and the folder by default are refused before the page is read, and one put there while it was read before anything is saved", { skip: process.platform === "win32" && "no symlinks of this kind on Windows" }, async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-led-"));
  const [project, elsewhere] = ["project", "elsewhere"].map((name) => path.join(parent, name));
  const cli = (...args) => spawnSync(process.execPath, [CLI, "acme.example", ...args], { cwd: project, encoding: "utf8", env: { ...process.env, CHROME_PATH: path.join(parent, "no-chrome") } });
  const refused = (folder, why) => `easyfontkit: No kit can be saved in ${folder}: ${why}.\n`;
  const own = "it is a link, and easyfontkit writes to no folder that is one: give the folder it leads to as --out";
  const leaves = "out, on its way, is a link that leads out of the folder easyfontkit runs in: give the folder by its real path as --out";
  try {
    fs.mkdirSync(path.join(project, "fonts"), { recursive: true });
    fs.mkdirSync(path.join(elsewhere, "kit"), { recursive: true });
    fs.symlinkSync("../elsewhere", path.join(project, "out"));
    fs.symlinkSync("../elsewhere", path.join(project, "easyfontkit-acme.example"));
    fs.symlinkSync("fonts", path.join(project, "inside"));
    for (const [args, folder, why] of [[["--out", "out"], "out", own], [["--out", "out/kit"], "out/kit", leaves], [["--out", "out/new/kit"], "out/new/kit", leaves], [["--out", "inside"], "inside", own], [[], "easyfontkit-acme.example", own]]) {
      const r = cli(...args);
      assert.deepEqual([r.status, r.stderr], [1, refused(folder, why)], folder);
    }
    // A link that stays in the project, on the way, is gone through.
    assert.match(cli("--out", "inside/kit").stderr, /^easyfontkit: No Chrome, Chromium, Edge or Brave found: /);
    // Put there while the page was read: before the folder is made, and
    // while the run waits for another that saves there.
    const save = `const fs = require("node:fs");
      const { mkdirSync } = fs;
      fs.mkdirSync = (...args) => (console.log("made", args[0]), mkdirSync(...args));
      require(${JSON.stringify(require.resolve("../skills/easyfontkit/scripts/lib/kit"))}).saveKit("out/new", () => console.log("written")).catch((err) => console.log(err.message));`;
    assert.equal(spawnSync(process.execPath, ["-e", save], { cwd: project, encoding: "utf8" }).stdout, `No kit can be saved in out/new: ${leaves}.\n`);
    // The lock of a run killed beyond the link stays too, as the run looks at
    // the way again before each time it asks for its turn.
    const late = path.join(parent, "late");
    fs.mkdirSync(late);
    fs.writeFileSync(path.join(late, ".easyfontkit-lock"), String(process.ppid));
    const killed = String(spawnSync(process.execPath, ["-e", ""]).pid);
    fs.writeFileSync(path.join(elsewhere, ".easyfontkit-lock"), killed);
    const saved = saveKit(late, () => assert.fail("written"));
    await new Promise((done) => setTimeout(done, 300));
    fs.renameSync(late, path.join(parent, "was"));
    fs.symlinkSync(elsewhere, late);
    await assert.rejects(saved, { message: `No kit can be saved in ${late}: ${own}.` });
    assert.equal(fs.readFileSync(path.join(elsewhere, ".easyfontkit-lock"), "utf8"), killed);
    assert.deepEqual([fs.readdirSync(elsewhere).sort(), fs.readdirSync(path.join(elsewhere, "kit")), fs.readdirSync(path.join(project, "fonts"))], [[".easyfontkit-lock", "kit"], [], []]);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// Node.js gives the first folder mkdir made with \\?\ in front on Windows.
test("a first run that fails removes only the folders it made, even with a .. in the path, also where mkdir gives the first of them with \\\\?\\ in front", async (t) => {
  const { mkdirSync } = fs;
  assert.deepEqual(
    ["\\\\?\\C:\\a\\b", "\\\\?\\UNC\\files\\work\\a", "\\\\files\\work\\a", "C:\\a", "/a/b"].map(plainPath),
    ["C:\\a\\b", "\\\\files\\work\\a", "\\\\files\\work\\a", "C:\\a", "/a/b"],
  );
  for (const given of [(first) => first, (first) => first?.replace(/^(?!\\\\\?\\)/, "\\\\?\\")]) {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-made-"));
    try {
      // A folder that was already there, named on the far side of the .., and a
      // file of the user's beside it.
      fs.mkdirSync(path.join(parent, "keep"));
      fs.writeFileSync(path.join(parent, "notes.txt"), "mine");
      // --out as the user might give it, with a .. that resolves back through
      // a folder this run makes.
      const out = `${path.join(parent, "gone")}${path.sep}..${path.sep}keep${path.sep}kit`;
      const { mock } = t.mock.method(fs, "mkdirSync", (...asked) => given(mkdirSync(...asked)));
      await assert.rejects(saveKit(out, () => assert.fail("no kit")), /no kit/);
      mock.restore();
      assert.equal(fs.existsSync(path.join(parent, "keep")), true, "a folder that was already there is left");
      assert.deepEqual(fs.readdirSync(path.join(parent, "keep")), [], "and left empty, as it was");
      assert.equal(fs.existsSync(path.join(parent, "gone")), false, "the folder the run made is removed");
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  }
});

test("a disk with no room for the new kit is reported plainly, and the earlier kit is left as it was", async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-full-"));
  try {
    const full = () => {
      const err = new Error("ENOSPC: no space left on device, write");
      err.code = "ENOSPC";
      throw err;
    };
    const dir = path.join(parent, "kit");
    earlierKitIn(dir);
    const before = snapshot(dir);
    await assert.rejects(saveKit(dir, () => full()), {
      message: `There is no room on the disk to write the new kit beside the earlier one in ${dir}, so no kit was made. The earlier kit there is as it was.`,
    });
    assert.deepEqual(snapshot(dir), before);
    // A first run with no earlier kit says it plainly too, and makes no folder.
    const fresh = path.join(parent, "fresh", "kit");
    await assert.rejects(saveKit(fresh, () => full()), {
      message: `There is no room on the disk to write the new kit in ${fresh}, so no kit was made.`,
    });
    assert.equal(fs.existsSync(path.join(parent, "fresh")), false);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("the message for a kit that could not be put in place says nothing was saved when the folder had no kit", async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-first-"));
  try {
    const dir = path.join(parent, "kit");
    // A first run: something comes where a new file goes while the page is
    // read, so the kit cannot be put in place. There was no earlier kit.
    await assert.rejects(
      saveKit(dir, (part, own) => {
        assert.deepEqual(own, []);
        newKitIn(part, ["inter-400.woff2"]);
        fs.writeFileSync(path.join(dir, "FONTS.md"), "in the way");
      }),
      { message: `The new kit could not be put in place in ${dir} (FONTS.md is in the way), so nothing was saved there.` },
    );
    assert.equal(fs.existsSync(path.join(dir, "fonts.json")), false, "no kit was saved");
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("the new kit goes in only whole: a step that fails puts the earlier kit back", async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-swap-"));
  try {
    const dir = path.join(parent, "kit");
    earlierKitIn(dir);
    // A file moved aside and back keeps its time; the folder it was in
    // shows the moves in its own.
    const before = snapshot(dir, { folderTimes: false });
    let inTheWay;
    await assert.rejects(
      () =>
        saveKit(dir, (part, own) => {
          assert.deepEqual(own, ["notes.txt"]);
          newKitIn(part, ["inter-400.woff2", "inter-700.woff2"]);
          // Someone's folder came where a new file goes while the page was read.
          fs.mkdirSync(path.join(dir, "files", "inter-700.woff2"));
          inTheWay = snapshot(dir, { folderTimes: false }).filter((line) => !line.startsWith(".easyfontkit-"));
        }),
      (err) => err.message === `The new kit could not be put in place in ${dir} (${path.join("files", "inter-700.woff2")} is in the way), so the earlier kit there is as it was.`,
    );
    assert.deepEqual(snapshot(dir, { folderTimes: false }), inTheWay);
    fs.rmdirSync(path.join(dir, "files", "inter-700.woff2"));
    assert.deepEqual(snapshot(dir, { folderTimes: false }), before);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// Two runs saving into one folder, each in a thread of its own that goes by
// another pid, as two processes would. The second goes by that of a process
// that runs (pid), as a lock whose process has ended is taken over. Once both
// have written their kit, or one of them waits for the other's lock, their
// lstat and rename calls take turns as schedule says: 0 for the first run, 1
// for the second. A run that waits for the lock, or is done, lets the other
// go on.
const SAVER = `
const { workerData, parentPort } = require("node:worker_threads");
const fs = require("node:fs");
const path = require("node:path");
const { kitjs, dir, tag, id, pid, shared, schedule, names } = workerData;
// shared: [0] calls made, [1 + id] run id is done, [3] runs that wrote
// their kit, [4 + id] run id waits for the lock.
const other = 1 - id;
const free = () => Atomics.load(shared, 1 + other) || Atomics.load(shared, 4 + other);
const turn = (call) => {
  for (;;) {
    const at = Atomics.load(shared, 0);
    if (at >= schedule.length || schedule[at] === id || free()) break;
    Atomics.wait(shared, 0, at, 5);
  }
  try {
    return call();
  } finally {
    Atomics.add(shared, 0, 1);
    Atomics.notify(shared, 0);
  }
};
if (id === 1) Object.defineProperty(process, "pid", { value: pid });
const { lstatSync, renameSync, openSync } = fs;
fs.openSync = (file, ...rest) => {
  // Opened to take it, not to read whose it is.
  if (!String(file).endsWith(".easyfontkit-lock") || rest[0] !== "wx") return openSync(file, ...rest);
  try {
    const fd = openSync(file, ...rest);
    Atomics.store(shared, 4 + id, 0);
    return fd;
  } catch (err) {
    if (err.code === "EEXIST") Atomics.store(shared, 4 + id, 1);
    Atomics.notify(shared, 0);
    throw err;
  }
};
const { saveKit, makeFolderIn } = require(kitjs);
(async () => {
  let result = "ok";
  try {
    await saveKit(dir, (part) => {
      const sha256 = require("node:crypto").createHash("sha256").update(tag).digest("hex");
      fs.writeFileSync(path.join(part, "fonts.json"), JSON.stringify({ version: 1, generator: "easyfontkit " + tag, families: [{ files: names.map((name) => ({ file: "files/" + name, bytes: tag.length, sha256 })) }] }));
      fs.writeFileSync(path.join(part, "FONTS.md"), tag);
      fs.writeFileSync(path.join(part, "fonts.css"), tag);
      makeFolderIn(path.join(part, "files"));
      for (const name of names) fs.writeFileSync(path.join(part, "files", name), tag);
      Atomics.add(shared, 3, 1);
      while (Atomics.load(shared, 3) < 2 && !free()) Atomics.wait(shared, 3, Atomics.load(shared, 3), 5);
      fs.lstatSync = (...args) => turn(() => lstatSync(...args));
      fs.renameSync = (...args) => turn(() => renameSync(...args));
    });
  } catch (err) {
    result = err.message;
  }
  fs.lstatSync = lstatSync;
  fs.renameSync = renameSync;
  Atomics.store(shared, 1 + id, 1);
  Atomics.notify(shared, 0);
  parentPort.postMessage(result);
})();
`;

test("two runs that save into one folder at the same moment take turns: both end well, and the folder holds the second one's kit whole", async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-turns-"));
  const names = ["inter-400.woff2", "inter-700.woff2", "acme-400.woff2"];
  // Every few offsets of the two in lockstep, and some at random.
  const schedules = [];
  for (let offset = 0; offset <= 40; offset += 4) schedules.push(Array.from({ length: 300 }, (_, i) => (i < offset ? 0 : (i - offset) % 2)));
  for (let seed = 1; seed <= 6; seed++) {
    let x = seed * 2654435761;
    schedules.push(Array.from({ length: 300 }, () => ((x = (x * 1103515245 + 12345) & 0x7fffffff) >> 16) & 1));
  }
  const going = spawn(process.execPath, ["-e", "setTimeout(() => {}, 600_000)"], { stdio: "ignore" });
  const save = (dir, tag, id, shared, schedule) =>
    new Promise((resolve) => {
      const worker = new Worker(SAVER, { eval: true, workerData: { kitjs: require.resolve("../skills/easyfontkit/scripts/lib/kit"), dir, tag, id, pid: going.pid, shared, schedule, names } });
      worker.on("message", resolve);
      worker.on("error", (err) => resolve(`crashed: ${err.message}`));
    });
  try {
    for (const [n, order] of schedules.entries()) {
      const dir = path.join(parent, `kit${n}`);
      earlierKitIn(dir);
      const shared = new Int32Array(new SharedArrayBuffer(32));
      const schedule = new Int32Array(new SharedArrayBuffer(4 * order.length));
      schedule.set(order);
      assert.deepEqual(await Promise.all([save(dir, "A", 0, shared, schedule), save(dir, "B", 1, shared, schedule)]), ["ok", "ok"], `schedule ${n}`);
      // The one that went second holds the folder; the earlier kit and the
      // first one's kit are gone with their part folders.
      const last = fs.readFileSync(path.join(dir, "FONTS.md"), "utf8");
      assert.deepEqual(fs.readdirSync(dir).sort(), ["FONTS.md", "files", "fonts.css", "fonts.json"], `schedule ${n}`);
      assert.deepEqual(fs.readdirSync(path.join(dir, "files")).sort(), [...names, "notes.txt"].sort(), `schedule ${n}`);
      for (const name of ["fonts.css", ...names.map((name) => `files/${name}`)]) assert.equal(fs.readFileSync(path.join(dir, name), "utf8"), last, `schedule ${n}: ${name}`);
      assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "fonts.json"), "utf8")).generator, `easyfontkit ${last}`);
      assert.equal(fs.readFileSync(path.join(dir, "files", "notes.txt"), "utf8"), "mine");
    }
  } finally {
    going.kill();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a run still saving into the folder is waited for, and a lock a killed run left is taken over", async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-lock-"));
  try {
    const dir = path.join(parent, "kit");
    earlierKitIn(dir);
    const lockFile = path.join(dir, ".easyfontkit-lock");
    // Another process holds the lock for 400 ms.
    const holder = spawn(process.execPath, ["-e", `const fs = require("fs"); fs.writeFileSync(${JSON.stringify(lockFile)}, String(process.pid), { flag: "wx" }); console.log("locked"); setTimeout(() => fs.rmSync(${JSON.stringify(lockFile)}), 400);`], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise((resolve) => holder.stdout.once("data", resolve));
    const started = Date.now();
    await saveKit(dir, (part) => newKitIn(part, ["inter-400.woff2"]));
    assert.ok(Date.now() - started >= 250, `saved after ${Date.now() - started} ms, while the other run held the lock`);
    assert.equal(fs.readFileSync(path.join(dir, "FONTS.md"), "utf8"), "new\n");
    // A lock whose process has ended.
    const ended = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout;
    fs.writeFileSync(lockFile, ended);
    await saveKit(dir, (part) => newKitIn(part, ["inter-700.woff2"]));
    assert.deepEqual(fs.readdirSync(dir).sort(), ["FONTS.md", "files", "fonts.css", "fonts.json"]);
    assert.deepEqual(fs.readdirSync(path.join(dir, "files")).sort(), ["inter-700.woff2", "notes.txt"]);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a run that waits for another run's lock makes the folder again when that run fails and removes it, and the folder is then its own", async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-gone-"));
  // The other run, still going.
  const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30_000)"], { stdio: "ignore" });
  const mkdirSync = fs.mkdirSync;
  try {
    for (const [fails, madeBy] of [
      [false, "the other run"],
      [true, "the other run"],
      [false, "this run"],
      [true, "this run"],
    ]) {
      // The other run made the new folder and holds its lock while this run
      // waits for it. Or this run made it, and the other run, whose mkdir of
      // the same path came at the same moment, takes the lock at once and
      // counts the folder as its own.
      const dir = path.join(parent, "new", "kit");
      const lockIn = () => fs.writeFileSync(path.join(dir, ".easyfontkit-lock"), String(other.pid));
      if (madeBy === "the other run") {
        fs.mkdirSync(dir, { recursive: true });
        lockIn();
      } else {
        fs.mkdirSync = (target, ...rest) => {
          const made = mkdirSync(target, ...rest);
          if (path.resolve(String(target)) === dir) {
            fs.mkdirSync = mkdirSync;
            lockIn();
          }
          return made;
        };
      }
      const saving = saveKit(dir, (part) => {
        if (fails) throw new Error("no kit");
        newKitIn(part, ["inter-400.woff2"]);
      });
      fs.mkdirSync = mkdirSync;
      await sleep(200);
      // Its save fails: it lets go of the lock and removes the folders it made.
      fs.rmSync(path.join(dir, ".easyfontkit-lock"));
      fs.rmdirSync(dir);
      fs.rmdirSync(path.join(parent, "new"));
      if (!fails) {
        await saving;
        assert.deepEqual(fs.readdirSync(dir).sort(), ["FONTS.md", "files", "fonts.css", "fonts.json"], madeBy);
        assert.deepEqual(fs.readdirSync(path.join(dir, "files")), ["inter-400.woff2"]);
        fs.rmSync(path.join(parent, "new"), { recursive: true });
      } else {
        // This run made them again, so its own failure removes them.
        await assert.rejects(saving, /no kit/, madeBy);
        assert.deepEqual(fs.readdirSync(parent), [], madeBy);
      }
    }
  } finally {
    fs.mkdirSync = mkdirSync;
    other.kill();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a run that fails removes the folders it made and none that has come in their place, as through a link put on the way while it waited for another run's lock", { skip: process.platform === "win32" && "no symlinks of this kind on Windows" }, async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-made-"));
  const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30_000)"], { stdio: "ignore" });
  const { mkdirSync } = fs;
  try {
    for (const [name, swap] of [
      ["a link", (at) => fs.symlinkSync("elsewhere", at)],
      ["another folder", (at) => fs.cpSync(path.join(parent, "elsewhere"), at, { recursive: true })],
    ]) {
      fs.mkdirSync(path.join(parent, "elsewhere", "kit"), { recursive: true });
      // The other run takes the lock as this one has made its folder.
      const dir = path.join(parent, "new", "kit");
      fs.mkdirSync = (target, ...rest) => {
        const made = mkdirSync(target, ...rest);
        if (path.resolve(String(target)) === dir) {
          fs.mkdirSync = mkdirSync;
          fs.writeFileSync(path.join(dir, ".easyfontkit-lock"), String(other.pid));
        }
        return made;
      };
      const saving = saveKit(dir, () => {
        throw new Error("no kit");
      });
      fs.mkdirSync = mkdirSync;
      await sleep(200);
      fs.renameSync(path.join(parent, "new"), path.join(parent, "was"));
      swap(path.join(parent, "new"));
      await assert.rejects(saving, undefined, name);
      assert.deepEqual([fs.readdirSync(path.join(parent, "elsewhere")), fs.readdirSync(path.join(parent, "new"))], [["kit"], ["kit"]], name);
      for (const each of ["elsewhere", "new", "was"]) fs.rmSync(path.join(parent, each), { recursive: true });
    }
  } finally {
    fs.mkdirSync = mkdirSync;
    other.kill();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a run stopped while it waits for another run's lock leaves the folder as it was and ends by the signal", { skip: noBrowser || noSignals }, async () => {
  const { server, origin } = await serve({ "/": { body: `<!doctype html><html><head><title>Fast</title></head><body><h1>Fast</h1><p>Loads at once.</p></body></html>` } });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-wait-"));
  const dir = path.join(parent, "kit");
  let child;
  let holder;
  try {
    earlierKitIn(dir);
    // Another process holds the folder's lock for as long as the test goes
    // on, as it ends only when it is killed or its stdin closes. One that let
    // go after a set time, as 30 s, left a lock whose process had ended to a
    // run slow to read the page, as on a busy machine, which took it over at
    // once and saved its kit.
    const lockFile = path.join(dir, ".easyfontkit-lock");
    holder = spawn(process.execPath, ["-e", `const fs = require("fs"); fs.writeFileSync(${JSON.stringify(lockFile)}, String(process.pid), { flag: "wx" }); console.log("held"); process.stdin.resume();`], { stdio: ["pipe", "pipe", "inherit"] });
    await new Promise((resolve) => holder.stdout.once("data", resolve));
    const before = snapshot(dir);
    // In a process group of its own, as makersmcp runs a kit. The run reads
    // the page, says it reads the font files and goes on to the lock with no
    // pause in between, so a stop sent once that line has come is handled
    // while it waits, which it does for 10 s: the stop is sent at once.
    child = spawn(process.execPath, [CLI, origin, "--out", dir], { detached: true, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    const ended = new Promise((resolve) => child.on("close", (code, signal) => resolve({ code, signal })));
    const waiting = new Promise((resolve) => child.stderr.on("data", (chunk) => /Reading the font files/.test((stderr += chunk)) && resolve()));
    await Promise.race([waiting, ended]);
    assert.match(stderr, /Reading the font files/, stderr);
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch (err) {
      // Nothing of its group is left: how the run ended is said below.
      if (err.code !== "ESRCH") throw err;
    }
    const { code, signal } = await ended;
    assert.equal(signal, "SIGTERM", `the run ended ${signal ? `by ${signal}` : `with ${code}`} before the stop reached it: ${stderr}`);
    assert.ok(stderr.endsWith(`\neasyfontkit: stopped by SIGTERM, so no kit was made. The earlier kit in ${dir} is as it was.\n`), stderr);
    assert.deepEqual(snapshot(dir), before);
  } finally {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // Nothing of its group is left.
    }
    if (holder) holder.kill("SIGKILL");
    server.close();
    fs.rmSync(parent, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("a run killed outright while it moves its kit in leaves the earlier kit for the next run to put back", { skip: noSignals }, async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-killed-"));
  try {
    // Killed with SIGKILL right after its KILL_AT-th rename.
    const killer = path.join(parent, "killer.js");
    fs.writeFileSync(killer, `const fs = require("fs"); const rename = fs.renameSync; let n = 0; fs.renameSync = (...args) => { rename(...args); if (++n === Number(process.env.KILL_AT)) process.kill(process.pid, "SIGKILL"); };`);
    const saver = path.join(parent, "saver.js");
    fs.writeFileSync(
      saver,
      `const fs = require("fs"); const path = require("path");
       const { saveKit, makeFolderIn } = require(${JSON.stringify(require.resolve("../skills/easyfontkit/scripts/lib/kit"))});
       saveKit(process.argv[2], (part) => {
         fs.writeFileSync(path.join(part, "fonts.json"), JSON.stringify({ version: 1, generator: "easyfontkit killed", families: [{ files: [{ file: "files/inter-400.woff2" }, { file: "files/acme-400.woff2" }] }] }));
         fs.writeFileSync(path.join(part, "FONTS.md"), "killed"); fs.writeFileSync(path.join(part, "fonts.css"), "killed");
         makeFolderIn(path.join(part, "files")); for (const name of ["inter-400.woff2", "acme-400.woff2"]) fs.writeFileSync(path.join(part, "files", name), "killed");
       }).catch((err) => { process.stderr.write(String((err && err.message) || err)); process.exit(1); });`,
    );
    for (const first of [false, true]) {
      let k = 1;
      for (; ; k++) {
        const dir = path.join(parent, `${first ? "first" : "again"}-${k}`);
        if (!first) earlierKitIn(dir);
        const before = snapshot(dir, { folderTimes: false });
        const killed = spawnSync(process.execPath, ["--require", killer, saver, dir], { env: { ...process.env, KILL_AT: String(k) } });
        if (killed.signal !== "SIGKILL") {
          assert.equal(killed.status, 0, String(killed.stderr));
          break;
        }
        // The next run puts back what the killed one had moved before its
        // own kit is written: here that fails, so the folder is the earlier
        // kit exactly, or empty when there was none.
        await assert.rejects(saveKit(dir, () => assert.fail("no kit")), /no kit/, `killed after rename ${k}`);
        assert.deepEqual(snapshot(dir, { folderTimes: false }), before || [], `killed after rename ${k}`);
        // And one that ends well leaves its own kit whole.
        await saveKit(dir, (part) => newKitIn(part, ["inter-400.woff2"]));
        assert.deepEqual(fs.readdirSync(dir).sort(), ["FONTS.md", "files", "fonts.css", "fonts.json"], `killed after rename ${k}`);
        assert.deepEqual(fs.readdirSync(path.join(dir, "files")).sort(), first ? ["inter-400.woff2"] : ["inter-400.woff2", "notes.txt"]);
      }
      // The list of moves, every move, and the run that was not killed.
      assert.ok(k >= (first ? 6 : 11), `only ${k - 1} renames`);
    }
    // A file put by hand where the killed run's FONTS.md went is never moved
    // away: the earlier kit's FONTS.md stays aside, and the run says where.
    const dir = path.join(parent, "edited");
    const shown = () => (fs.existsSync(path.join(dir, "FONTS.md")) ? fs.readFileSync(path.join(dir, "FONTS.md"), "utf8") : "");
    for (let k = 1; shown() !== "killed"; k++) {
      fs.rmSync(dir, { recursive: true, force: true });
      earlierKitIn(dir);
      assert.equal(spawnSync(process.execPath, ["--require", killer, saver, dir], { env: { ...process.env, KILL_AT: String(k) } }).signal, "SIGKILL");
    }
    fs.writeFileSync(path.join(dir, "FONTS.md"), "edited");
    const part = fs.readdirSync(dir).find((name) => name.startsWith(".easyfontkit-part-"));
    await assert.rejects(saveKit(dir, () => assert.fail("no kit")), {
      message: `A run killed while it put its kit in ${dir} left the earlier kit there half moved, and it could not be put back together (FONTS.md is taken), so no kit was made. The earlier kit's files that could not go back are in ${path.join(dir, part, "earlier")}; move them back by hand, or pick another folder with --out.`,
    });
    assert.equal(fs.readFileSync(path.join(dir, "FONTS.md"), "utf8"), "edited");
    assert.equal(fs.readFileSync(path.join(dir, part, "earlier", "FONTS.md"), "utf8"), "# Fonts of acme.example\n");
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a planted list of moves, or a files that is a link, cannot send a run outside its folder", async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-plant-"));
  try {
    const outside = path.join(parent, "outside");
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "keep.txt"), "mine");
    // A list of moves that points outside the folder, or at any name other
    // than the ones a run writes, is not the kit's own: it is refused, and
    // nothing it names is moved or removed.
    const dir = path.join(parent, "kit");
    const own = ".easyfontkit-part-999999999-deadbeef";
    fs.mkdirSync(path.join(dir, own, "payload"), { recursive: true });
    fs.writeFileSync(path.join(dir, own, "payload", "x.txt"), "planted");
    fs.writeFileSync(path.join(dir, own, "moves.json"), JSON.stringify([["../escaped", `${own}/payload`, { names: ["x.txt"] }]]));
    await assert.rejects(saveKit(dir, () => assert.fail("no kit")), /could not be put back together/);
    assert.equal(fs.existsSync(path.join(parent, "escaped")), false, "nothing was moved out of the folder");
    assert.deepEqual(fs.readdirSync(outside).sort(), ["keep.txt"]);
    // A files that is a link is refused before the folder is read, so the
    // kit never follows it to delete or write the files it points at.
    const linked = path.join(parent, "linked");
    fs.mkdirSync(linked);
    fs.writeFileSync(path.join(linked, "fonts.json"), JSON.stringify({ version: 1, generator: "easyfontkit 0.1.1", families: [{ files: [{ file: "files/keep.txt" }] }] }));
    fs.writeFileSync(path.join(linked, "FONTS.md"), "old");
    fs.writeFileSync(path.join(linked, "fonts.css"), "old");
    fs.symlinkSync(outside, path.join(linked, "files"));
    const message = `No kit can be saved in ${linked}: ${path.join(linked, "files")} is a link, not a folder. Move it away, or pick another folder with --out.`;
    assert.throws(() => earlierKit(linked), { message });
    await assert.rejects(saveKit(linked, () => assert.fail("no kit")), { message });
    assert.deepEqual(fs.readdirSync(outside).sort(), ["keep.txt"]);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// A files folder as a run's list of moves knows it: each file in it by its
// name, size and time.
const folderId = (dir) => ({
  files: fs.readdirSync(dir).sort().map((name) => {
    const { size, mtimeMs } = fs.lstatSync(path.join(dir, name));
    return { name, size, mtimeMs };
  }),
});

// A run killed in the middle of its moves, or a list that came with a project
// taken from someone else, whose files are this user's own: the list names the
// files folder as the new kit's, to go back into the part folder, which then
// goes.
test("a leftover list of moves takes no files folder back that holds a font changed since, or that it knows by its names alone", async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-changed-"));
  try {
    const own = ".easyfontkit-part-999999999-deadbeef";
    const ids = { whole: folderId, names: (files) => ({ names: fs.readdirSync(files).sort() }) };
    for (const [name, idOf] of Object.entries(ids)) {
      const dir = path.join(parent, name);
      const font = path.join(dir, "files", "acme-400.woff2");
      earlierKitIn(dir);
      fs.mkdirSync(path.join(dir, own));
      fs.writeFileSync(path.join(dir, own, "part.txt"), own);
      fs.writeFileSync(path.join(dir, own, "moves.json"), JSON.stringify([[`${own}/files`, "files", idOf(path.join(dir, "files"))]]));
      const { size, mtimeMs } = fs.statSync(font);
      fs.writeFileSync(font, "m".repeat(size));
      fs.utimesSync(font, mtimeMs / 1_000 + 1, mtimeMs / 1_000 + 1);
      const before = snapshot(path.join(dir, "files"), { folderTimes: false });
      await saveKit(dir, (part) => newKitIn(part, ["inter-400.woff2"]));
      assert.deepEqual(fs.readdirSync(dir).sort(), ["FONTS.md", "files", "fonts.css", "fonts.json"], name);
      assert.deepEqual(snapshot(path.join(dir, "files"), { folderTimes: false }).filter((line) => !line.startsWith("inter-400.woff2 ")), before, name);
    }
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// A run killed right after it made its part folder left it empty, with no
// mark, and one killed while it removed it could leave it without its mark
// and with files in it: neither was ever removed.
test("no kill leaves a part folder for good: it goes with its mark last, and one that is empty goes too", { skip: noSignals }, async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-empty-"));
  const { rmSync } = fs;
  try {
    const dir = path.join(parent, "kit");
    earlierKitIn(dir);
    const kit = require.resolve("../skills/easyfontkit/scripts/lib/kit");
    // Killed as it made the folder, and as it made the mark, before the mark
    // held anything.
    const stop = 'process.kill(process.pid, "SIGKILL");';
    const killed = [
      `const { mkdirSync } = fs; fs.mkdirSync = (dir, ...rest) => { mkdirSync(dir, ...rest); if (/part-/.test(dir)) ${stop} };`,
      `const { writeFileSync } = fs; fs.writeFileSync = (file, ...rest) => { if (!/part[.]txt$/.test(file)) return writeFileSync(file, ...rest); fs.openSync(file, "wx"); ${stop} };`,
    ].map((step) => {
      const script = `const fs = require("fs"); ${step} require(${JSON.stringify(kit)}).saveKit(${JSON.stringify(dir)}, () => {});`;
      assert.equal(spawnSync(process.execPath, ["-e", script]).signal, "SIGKILL");
      const [left] = fs.readdirSync(dir).filter((name) => name.startsWith(".easyfontkit-part-"));
      const holds = fs.readdirSync(path.join(dir, left)).map((name) => [name, fs.statSync(path.join(dir, left, name)).size]);
      fs.renameSync(path.join(dir, left), path.join(parent, left));
      return { left, holds };
    });
    assert.deepEqual(killed.map(({ holds }) => holds), [[], [["part.txt", 0]]]);
    for (const { left } of killed) fs.renameSync(path.join(parent, left), path.join(dir, left));
    const without = [];
    fs.rmSync = (file, ...rest) => {
      const [, part, inside] = /^(.*\.easyfontkit-part-[^/]+)(\/.*)?$/.exec(byNames(file)) || [];
      if (part && fs.existsSync(part)) {
        const names = fs.readdirSync(part);
        if (inside ? !names.includes("part.txt") : names.join() !== "part.txt") without.push(`${inside || "/"} of ${names.join()}`);
      }
      return rmSync(file, ...rest);
    };
    await saveKit(dir, (part) => newKitIn(part, ["inter-400.woff2"]));
    await assert.rejects(saveKit(dir, (part) => {
      newKitIn(part, ["inter-400.woff2"]);
      throw new Error("no kit");
    }), /no kit/);
    assert.deepEqual(without, []);
    assert.deepEqual(fs.readdirSync(dir).sort(), ["FONTS.md", "files", "fonts.css", "fonts.json"]);
  } finally {
    Object.assign(fs, { rmSync });
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a leftover list of moves is followed only when it and its part folder are this user's own", { skip: !process.getuid && "no owners to compare on Windows" }, async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-owner-"));
  const { lstatSync, openSync, fstatSync } = fs;
  const other = (stat) => Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, { uid: stat.uid + 1 });
  try {
    // A list that names only a move a run makes, put there by someone else
    // who may write in the kit's folder: it would move the user's files
    // folder into its part folder, which is then removed.
    const own = ".easyfontkit-part-999999999-deadbeef";
    for (const planted of [own, `${own}/moves.json`]) {
      const dir = path.join(parent, planted.endsWith(".json") ? "list" : "part");
      earlierKitIn(dir);
      fs.mkdirSync(path.join(dir, own));
      fs.writeFileSync(path.join(dir, own, "moves.json"), JSON.stringify([[`${own}/files`, "files", folderId(path.join(dir, "files"))]]));
      const before = snapshot(dir);
      let open = -1;
      const isPlanted = (file) => byNames(file) === path.join(dir, planted);
      fs.lstatSync = (file, ...rest) => (isPlanted(file) ? other(lstatSync(file, ...rest)) : lstatSync(file, ...rest));
      fs.openSync = (file, ...rest) => {
        const fd = openSync(file, ...rest);
        if (isPlanted(file)) open = fd;
        return fd;
      };
      fs.fstatSync = (fd, ...rest) => (fd === open ? other(fstatSync(fd, ...rest)) : fstatSync(fd, ...rest));
      try {
        await assert.rejects(saveKit(dir, () => assert.fail("no kit")), /could not be put back together \(its list of moves cannot be followed\)/, planted);
      } finally {
        Object.assign(fs, { lstatSync, openSync, fstatSync });
      }
      assert.deepEqual(snapshot(dir), before, planted);
    }
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a leftover list of moves is never followed through a link, in its part folder or at the kit's files", { skip: process.platform === "win32" && "no symlinks of this kind on Windows" }, async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-links-"));
  const own = ".easyfontkit-part-999999999-deadbeef";
  const id = (file) => {
    const stat = fs.lstatSync(file);
    return { size: stat.size, mtimeMs: stat.mtimeMs };
  };
  const put = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  // Each list passes as one a run writes, and would move a file in or out
  // of the folder outside if its link were followed.
  const setups = {
    "the part": (dir, outside) => {
      put(path.join(outside, "earlier", "fonts.json"), "outside");
      fs.symlinkSync(outside, path.join(dir, own));
      return [["fonts.json", `${own}/earlier/fonts.json`, id(path.join(outside, "earlier", "fonts.json"))]];
    },
    "the part's earlier": (dir, outside) => {
      put(path.join(outside, "fonts.json"), "outside");
      fs.mkdirSync(path.join(dir, own), { recursive: true });
      fs.symlinkSync(outside, path.join(dir, own, "earlier"));
      return [["fonts.json", `${own}/earlier/fonts.json`, id(path.join(outside, "fonts.json"))]];
    },
    "the part's earlier/files": (dir, outside) => {
      put(path.join(outside, "mine.woff2"), "outside");
      fs.mkdirSync(path.join(dir, own, "earlier"), { recursive: true });
      fs.symlinkSync(outside, path.join(dir, own, "earlier", "files"));
      return [["files/mine.woff2", `${own}/earlier/files/mine.woff2`, id(path.join(outside, "mine.woff2"))]];
    },
    "the part's files": (dir, outside) => {
      put(path.join(dir, "files", "planted.sh"), "planted");
      fs.mkdirSync(path.join(dir, own), { recursive: true });
      fs.symlinkSync(outside, path.join(dir, own, "files"));
      return [[`${own}/files/planted.sh`, "files/planted.sh", id(path.join(dir, "files", "planted.sh"))]];
    },
    "the kit's files": (dir, outside) => {
      put(path.join(dir, own, "earlier", "files", "planted.sh"), "planted");
      fs.symlinkSync(outside, path.join(dir, "files"));
      return [["files/planted.sh", `${own}/earlier/files/planted.sh`, id(path.join(dir, own, "earlier", "files", "planted.sh"))]];
    },
  };
  try {
    for (const [n, [name, plant]] of Object.entries(setups).entries()) {
      const dir = path.join(parent, `kit${n}`);
      const outside = path.join(parent, `outside${n}`);
      fs.mkdirSync(dir);
      put(path.join(outside, "keep.txt"), "mine");
      const moves = plant(dir, outside);
      if (!fs.existsSync(path.join(dir, "files"))) fs.mkdirSync(path.join(dir, "files"));
      fs.writeFileSync(path.join(dir, own, "moves.json"), JSON.stringify(moves));
      const before = snapshot(outside);
      if (name === "the kit's files") {
        // Refused before the page is read, also next to a list of moves.
        assert.throws(() => earlierKit(dir), /files is a link, not a folder/);
      }
      await assert.rejects(saveKit(dir, () => assert.fail("no kit")), /could not be put back together \(its list of moves cannot be followed\)/, name);
      assert.deepEqual(snapshot(outside), before, name);
    }
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a lock: a run lets go only of its own, a stale one is taken over by one waiter at a time, and a marker a killed waiter left is cleared", async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-own-"));
  try {
    const dir = path.join(parent, "kit");
    earlierKitIn(dir);
    const lockFile = path.join(dir, ".easyfontkit-lock");
    const marker = `${lockFile}.stale`;
    // Taken over by another run while this one saved: that run's lock stays.
    await saveKit(dir, (part) => {
      newKitIn(part, ["inter-400.woff2"]);
      fs.writeFileSync(lockFile, "999999999");
    });
    assert.equal(fs.readFileSync(lockFile, "utf8"), "999999999");
    // A stale lock, a killed run's, while another waiter holds the marker:
    // this one waits for it.
    const ended = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout;
    fs.writeFileSync(lockFile, ended);
    fs.writeFileSync(marker, "");
    const saving = saveKit(dir, (part) => newKitIn(part, ["inter-700.woff2"]));
    await sleep(400);
    assert.equal(fs.readFileSync(lockFile, "utf8"), ended, "the stale lock is left to the waiter with the marker");
    fs.rmSync(marker);
    await saving;
    assert.equal(fs.existsSync(lockFile), false);
    assert.deepEqual(fs.readdirSync(path.join(dir, "files")).sort(), ["inter-700.woff2", "notes.txt"]);
    // A marker older than any wait was left by a waiter killed outright.
    fs.writeFileSync(lockFile, ended);
    fs.writeFileSync(marker, "");
    const old = (Date.now() - 60_000) / 1000;
    fs.utimesSync(marker, old, old);
    const started = Date.now();
    await saveKit(dir, (part) => newKitIn(part, ["inter-900.woff2"]));
    assert.ok(Date.now() - started < 3_000, `saved after ${Date.now() - started} ms`);
    assert.deepEqual(fs.readdirSync(dir).sort(), ["FONTS.md", "files", "fonts.css", "fonts.json"]);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a run being stopped gives up the wait for another run's lock at once and leaves the folder as it was", () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-stopping-"));
  try {
    const dir = path.join(parent, "kit");
    earlierKitIn(dir);
    // Held by this living process.
    fs.writeFileSync(path.join(dir, ".easyfontkit-lock"), String(process.pid));
    const before = snapshot(dir);
    const script = `const { saveKit, stopRuns } = require(${JSON.stringify(require.resolve("../skills/easyfontkit/scripts/lib/kit"))});
      stopRuns();
      const started = Date.now();
      saveKit(${JSON.stringify(dir)}, () => { throw new Error("written"); }).then(
        () => console.log(JSON.stringify({ message: "saved" })),
        (err) => console.log(JSON.stringify({ message: err.message, ms: Date.now() - started })),
      );`;
    const child = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", timeout: 30_000 });
    const { message, ms } = JSON.parse(child.stdout);
    assert.equal(message, "stopped while waiting for another run to finish saving");
    assert.ok(ms < 2_000, `gave up after ${ms} ms`);
    assert.deepEqual(snapshot(dir), before);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a lock and a part folder that name this process's own pid were left by an earlier process with that pid, as in a fresh container, and go at once", async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-ownpid-"));
  try {
    const dir = path.join(parent, "kit");
    earlierKitIn(dir);
    const left = `.easyfontkit-part-${process.pid}-0000000a`;
    for (const lock of [true, false]) {
      if (lock) fs.writeFileSync(path.join(dir, ".easyfontkit-lock"), String(process.pid));
      fs.mkdirSync(path.join(dir, left));
      fs.writeFileSync(path.join(dir, left, "part.txt"), left);
      fs.writeFileSync(path.join(dir, left, "fonts.json"), "{}");
      const started = Date.now();
      await saveKit(dir, (part) => newKitIn(part, ["inter-400.woff2"]));
      assert.ok(Date.now() - started < 3_000, `saved after ${Date.now() - started} ms`);
      assert.deepEqual(fs.readdirSync(dir).sort(), ["FONTS.md", "files", "fonts.css", "fonts.json"]);
    }
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// A process that has ended and that nobody took up, so its number still
// answers, as in many a container: what the shell turns into never asks for
// the child it started. The shell itself does, before its next words, so the
// child is ended once the shell has turned. Beside it one that runs.
async function untaken(t) {
  const keeper = spawn("/bin/sh", ["-c", "sleep 60 & echo $!; exec sleep 60"], { stdio: ["ignore", "pipe", "ignore"] });
  t.after(() => keeper.kill("SIGKILL"));
  const pid = Number(await new Promise((resolve) => keeper.stdout.once("data", resolve)));
  const told = (of, file) => fs.readFileSync(`/proc/${of}/${file}`, "latin1");
  const until = async (what, holds) => {
    for (const began = Date.now(); !holds(); await new Promise((resolve) => setTimeout(resolve, 5))) assert.ok(Date.now() - began < 40_000, what);
  };
  await until("the shell turns into the other program", () => told(keeper.pid, "cmdline").startsWith("sleep"));
  process.kill(pid, "SIGKILL");
  await until("the child ends", () => /\) Z/.test(told(pid, "stat")));
  process.kill(pid, 0);
  return { ended: pid, runs: keeper.pid };
}

test("a lock and a part folder of a run that was killed go at once where no process takes it up, though its number still answers", { skip: process.platform !== "linux" && "reads /proc", timeout: 60_000 }, async (t) => {
  const { ended } = await untaken(t);
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-untaken-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const dir = path.join(parent, "kit");
  earlierKitIn(dir);
  const left = path.join(dir, `.easyfontkit-part-${ended}-0000000a`);
  fs.writeFileSync(path.join(dir, ".easyfontkit-lock"), String(ended));
  fs.mkdirSync(left);
  fs.writeFileSync(path.join(left, "part.txt"), path.basename(left));
  fs.writeFileSync(path.join(left, "fonts.json"), "{}");
  const started = Date.now();
  await saveKit(dir, (part) => newKitIn(part, ["inter-400.woff2"]));
  assert.ok(Date.now() - started < 3_000, `saved after ${Date.now() - started} ms`);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["FONTS.md", "files", "fonts.css", "fonts.json"]);
});

test("a lock is waited for while another user's run holds it or its run has only just made it, and taken over once it is older than any save", async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-held-"));
  const kill = process.kill;
  const going = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { stdio: "ignore" });
  try {
    const dir = path.join(parent, "kit");
    earlierKitIn(dir);
    const lockFile = path.join(dir, ".easyfontkit-lock");
    // Held for 400 ms, then let go: the run waits for it.
    const held = async (text) => {
      fs.writeFileSync(lockFile, text);
      const started = Date.now();
      const saving = saveKit(dir, (part) => newKitIn(part, ["inter-400.woff2"]));
      await sleep(400);
      assert.equal(fs.readFileSync(lockFile, "utf8"), text, `the lock holding "${text}" is waited for`);
      fs.rmSync(lockFile);
      await saving;
      assert.ok(Date.now() - started >= 400);
    };
    // Another user's process, which this user may not signal.
    const other = 4_000_001;
    process.kill = function (pid, signal) {
      if (pid === other && signal === 0) throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
      return kill.apply(process, arguments);
    };
    await held(String(other));
    process.kill = kill;
    // Made a moment ago, before its run wrote its pid in it.
    await held("");
    // Taken over at once: one with no pid left for more than a few seconds,
    // and one whose process lives on but is older than any save takes, as a
    // pid that came round again on another process.
    for (const [text, ago] of [["", 10_000], [String(going.pid), 180_000]]) {
      fs.writeFileSync(lockFile, text);
      const then = (Date.now() - ago) / 1000;
      fs.utimesSync(lockFile, then, then);
      const started = Date.now();
      await saveKit(dir, (part) => newKitIn(part, ["inter-700.woff2"]));
      assert.ok(Date.now() - started < 3_000, `saved after ${Date.now() - started} ms past a lock holding "${text}"`);
      assert.equal(fs.existsSync(lockFile), false);
    }
  } finally {
    process.kill = kill;
    going.kill();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("an --out with a name longer than any disk takes is refused before any work, and one whose whole path is longer than the system takes, from a folder deep enough, as well, each with a plain message", () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-long-"));
  try {
    const env = { ...process.env, CHROME_PATH: path.join(parent, "no-chrome") };
    const out = path.join(parent, "x".repeat(300), "kit");
    const run = spawnSync(process.execPath, [CLI, "acme.example", "--out", out], { encoding: "utf8", env });
    assert.equal(run.status, 1);
    assert.equal(run.stderr, `easyfontkit: --out holds a name of 300 characters, ${"x".repeat(100)}..., longer than the 255 a disk takes in one name. Pick another folder with --out.\n`);
    assert.deepEqual(fs.readdirSync(parent), []);
    // Names a disk takes, from a folder whose own path, with them, is longer
    // than the system takes in a path: the run is refused before any work.
    // No other system takes a path as long as that folder's.
    if (process.platform !== "linux") return;
    let deep = path.join(parent, "deep");
    while (Buffer.byteLength(deep) + 201 < 3990) deep = path.join(deep, "y".repeat(200));
    deep = path.join(deep, "y".repeat(3990 - Buffer.byteLength(deep) - 1));
    fs.mkdirSync(deep, { recursive: true });
    const far = path.join("z".repeat(200), "kit");
    assert.ok(Buffer.byteLength(path.join(deep, far)) > 4096);
    const there = spawnSync(process.execPath, [CLI, "acme.example", "--out", far], { cwd: deep, encoding: "utf8", env });
    assert.equal(there.status, 1, there.stderr);
    assert.equal(there.stderr, `easyfontkit: The folder --out gives, ${"z".repeat(100)}..., is ${Buffer.byteLength(path.join(deep, far))} bytes once the folder easyfontkit runs in is put before it, and easyfontkit takes a folder's path of up to 3787, as it makes paths of up to 308 bytes more inside it and the system takes none longer than 4095. Pick a folder with a shorter path with --out.\n`);
    assert.deepEqual(fs.readdirSync(deep), []);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// A folder's path of exactly `size` bytes under `root`, in names of 200
// letters and a last one to make up the count, its folders made but the
// last unless `last` is set.
function sized(root, size, last = false) {
  let at = root;
  while (Buffer.byteLength(at) + 202 < size) at = path.join(at, "d".repeat(200));
  at = path.join(at, "z".repeat(size - Buffer.byteLength(at) - 1));
  fs.mkdirSync(last ? at : path.dirname(at), { recursive: true });
  return at;
}

test("at the bounds easyfontkit takes, a kit is saved whole: into an --out of 3787 bytes, over an earlier kit whose font file has a name of 255 bytes, which goes aside into the part folder as the new one comes in, with a font file of a long name of the kit's own, and with a TMPDIR of 4042 bytes, or of 4025 where others may give what is there another name, where the browser's profile is made and goes; nothing is left beside the kit or in the temp folder", { skip: noBrowser || (process.platform !== "linux" && "no other system takes paths this long"), timeout: 240_000 }, async () => {
  // A font whose own family and style names are long, so its file in the kit
  // gets a long name of the kit's own making.
  const long = interAs({ names: { 1: "Extraordinarily Wide Display Grotesque Family Name Written Out At A Great Length", 2: "Condensed Hairline Backslanted Compressed Outline Shadow", 4: "Extraordinarily Wide Display", 6: "ExtraordinarilyWide-Display" } });
  const { server, origin } = await serve({
    "/": { body: '<!doctype html><html><head><title>Bounds</title><style>@font-face { font-family: "Long Face"; src: url("/long.ttf") format("truetype"); } body { font-family: "Long Face"; }</style></head><body><h1>Headings</h1><p>Body text.</p><button>Go</button></body></html>' },
    "/long.ttf": { type: "font/ttf", body: long },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-bounds-"));
  try {
    const out = sized(path.join(parent, "o"), 3787);
    const earlier = `${"e".repeat(251)}.ttf`;
    fs.mkdirSync(path.join(out, "files"), { recursive: true });
    fs.writeFileSync(path.join(out, "FONTS.md"), "# Fonts of acme.example\n");
    fs.writeFileSync(path.join(out, "fonts.css"), ":root {}\n");
    fs.writeFileSync(path.join(out, "files", earlier), fixture("inter-latin-400.woff2"));
    // fonts.json last, as every version wrote it.
    fs.writeFileSync(path.join(out, "fonts.json"), JSON.stringify({ version: 1, generator: "easyfontkit 0.1.1", url: "https://acme.example/", families: [{ files: [{ file: `files/${earlier}`, bytes: fixture("inter-latin-400.woff2").length }] }] }));
    for (const [size, mode] of [[4042, 0o755], [4025, 0o777]]) {
      const temp = sized(path.join(parent, "t"), size, true);
      fs.chmodSync(temp, mode);
      const result = await run([`${origin}/`, "--out", out, "--json"], { ...process.env, TMPDIR: temp });
      assert.equal(result.status, 0, result.stderr);
      const kit = JSON.parse(result.stdout);
      const [file] = kit.families.flatMap((family) => family.files).map((each) => each.file);
      // The family's name in its first 80 letters, the weight and the style's
      // words in their first 40.
      assert.equal(file, "files/extraordinarily-wide-display-grotesque-family-name-written-out-at-a-great-length-400-condensed-backslanted-compressed-outline.ttf");
      assert.ok(fs.readFileSync(path.join(out, file)).equals(long), "saved byte for byte");
      assert.deepEqual(fs.readdirSync(out).sort(), ["FONTS.md", "files", "fonts.css", "fonts.json"]);
      assert.deepEqual(fs.readdirSync(path.join(out, "files")), [path.basename(file)], "the earlier kit's file went");
      assert.deepEqual(fs.readdirSync(temp), [], "nothing left in the temp folder");
    }
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("an earlier kit whose fonts.json another run is moving in as it is read is not refused", () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-reread-"));
  const { openSync } = fs;
  try {
    const dir = path.join(parent, "kit");
    earlierKitIn(dir);
    // The first read finds no fonts.json, as between a run's last move and
    // the removal of its list of moves; the second finds it in place.
    let misses = 1;
    fs.openSync = (file, ...rest) => {
      if (String(file) === path.join(dir, "fonts.json") && misses-- > 0) throw Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" });
      return openSync(file, ...rest);
    };
    assert.deepEqual(earlierKit(dir), { files: ["acme-400.woff2"] });
    assert.equal(misses, -1, "fonts.json was read twice");
  } finally {
    fs.openSync = openSync;
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a disk that runs out at the lock or while the folders are made leaves nothing behind and says so", async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-nospace-"));
  const { writeSync, mkdirSync } = fs;
  const full = () => Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
  try {
    // The lock is made, but its pid cannot be written.
    fs.writeSync = () => {
      fs.writeSync = writeSync;
      throw full();
    };
    const fresh = path.join(parent, "fresh", "kit");
    await assert.rejects(saveKit(fresh, () => assert.fail("no kit")), { message: `There is no room on the disk to write the new kit in ${fresh}, so no kit was made.` });
    assert.equal(fs.existsSync(path.join(parent, "fresh")), false);
    const dir = path.join(parent, "kit");
    earlierKitIn(dir);
    const before = snapshot(dir);
    fs.writeSync = () => {
      fs.writeSync = writeSync;
      throw full();
    };
    await assert.rejects(saveKit(dir, () => assert.fail("no kit")), {
      message: `There is no room on the disk to write the new kit beside the earlier one in ${dir}, so no kit was made. The earlier kit there is as it was.`,
    });
    assert.deepEqual(snapshot(dir), before);
    // mkdir makes the first folder of a new path, then runs out.
    const deep = path.join(parent, "deep", "er", "kit");
    fs.mkdirSync = (...args) => {
      fs.mkdirSync = mkdirSync;
      mkdirSync(path.join(parent, "deep"));
      throw full();
    };
    await assert.rejects(saveKit(deep, () => assert.fail("no kit")), { message: `There is no room on the disk to write the new kit in ${deep}, so no kit was made.` });
    assert.deepEqual(fs.readdirSync(parent).sort(), ["kit"]);
  } finally {
    Object.assign(fs, { writeSync, mkdirSync });
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("where a path leads is asked of the system alone: Node.js's own fs.realpathSync goes back over a link at a .. in another link's text, and can go on without end", () => {
  const scripts = path.join(__dirname, "..", "skills", "easyfontkit", "scripts");
  const files = fs.readdirSync(scripts, { recursive: true }).filter((name) => name.endsWith(".js"));
  assert.ok(files.length > 10, String(files.length));
  for (const name of files) assert.doesNotMatch(fs.readFileSync(path.join(scripts, name), "utf8"), /\bfs\.realpath(?:Sync)?\(/, name);
});

test("prepareDir does what it did in 0.1.1: it makes a missing folder and clears an earlier kit's own files, while the user's stay, and refuses what makeFontKit refuses", () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-prepare-"));
  try {
    // An earlier kit, with a file of the user's in its files folder.
    const dir = path.join(parent, "kit");
    earlierKitIn(dir);
    prepareDir(dir);
    assert.deepEqual(fs.readdirSync(dir), ["files"]);
    assert.deepEqual(fs.readdirSync(path.join(dir, "files")), ["notes.txt"]);
    // Without one, the files folder goes too, and code that writes its kit
    // as it did with 0.1.1 can make it again.
    fs.rmSync(dir, { recursive: true });
    earlierKitIn(dir);
    fs.rmSync(path.join(dir, "files", "notes.txt"));
    prepareDir(dir);
    assert.deepEqual(fs.readdirSync(dir), []);
    fs.mkdirSync(path.join(dir, "files"));
    const fresh = path.join(parent, "new", "kit");
    prepareDir(fresh);
    assert.deepEqual(fs.readdirSync(fresh), []);
    // A folder of someone else's is refused, and left as it was.
    fs.writeFileSync(path.join(fresh, "notes.txt"), "mine");
    assert.throws(() => prepareDir(fresh), /not empty and holds no earlier font kit/);
    assert.deepEqual(fs.readdirSync(fresh), ["notes.txt"]);
    // A `..` goes up by the text, as in the look before, and not from where a
    // link leads.
    if (process.platform !== "win32") {
      fs.mkdirSync(path.join(parent, "away", "deep"), { recursive: true });
      fs.symlinkSync(path.join("away", "deep"), path.join(parent, "media"));
      prepareDir(`${parent}/media/../beside`);
      assert.deepEqual([fs.existsSync(path.join(parent, "beside")), fs.readdirSync(path.join(parent, "away"))], [true, ["deep"]]);
      // So does the look at what is there: the user's files in the folder that
      // is written to count, and none beyond the link.
      fs.mkdirSync(path.join(parent, "away", "beside"));
      fs.writeFileSync(path.join(parent, "away", "beside", "notes.txt"), "mine");
      prepareDir(`${parent}/media/../beside`);
      fs.renameSync(path.join(parent, "away", "beside", "notes.txt"), path.join(parent, "beside", "FONTS.md"));
      assert.throws(() => prepareDir(`${parent}/media/../beside`), /media\/\.\.\/beside is not empty and holds no earlier font kit/);
      assert.deepEqual(fs.readdirSync(path.join(parent, "beside")), ["FONTS.md"]);
    }
    // So is a folder a run killed outright left half replaced: its earlier
    // fonts.json is aside, in that run's part folder.
    const cut = path.join(parent, "cut");
    earlierKitIn(cut);
    const own = ".easyfontkit-part-12345-0000000c";
    fs.mkdirSync(path.join(cut, own, "earlier"), { recursive: true });
    fs.renameSync(path.join(cut, "fonts.json"), path.join(cut, own, "earlier", "fonts.json"));
    fs.writeFileSync(path.join(cut, own, "moves.json"), "[]");
    const before = snapshot(cut);
    for (const at of [cut, ...(process.platform === "win32" ? [] : [`${parent}/media/../cut`])]) {
      assert.throws(() => prepareDir(at), { message: `A run killed while it put its kit in ${at} left the earlier kit there half moved. The next easyfontkit run that saves a kit there puts it back together first; or pick another folder with --out.` });
    }
    assert.deepEqual(snapshot(cut), before);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("prepareDir clears the earlier kit of the folder it looked at and of no other, and makes none in another: one that comes to its name, or to its files folder's, as it works keeps its files", { skip: process.platform === "win32" && "Windows moves no folder that is held open" }, (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-prepare-other-"));
  const [dir, other, away] = ["kit", "other", "away"].map((name) => path.join(parent, name));
  const { accessSync, mkdirSync, rmSync } = fs;
  t.after(() => {
    Object.assign(fs, { accessSync, mkdirSync, rmSync });
    fs.rmSync(parent, { recursive: true, force: true });
  });
  // The files folder's name on Linux alone: elsewhere what is in it is removed
  // by that name (lib/kit.js hold()).
  for (const [from, to] of [[dir, other], ...(process.platform === "linux" ? [[path.join(dir, "files"), path.join(other, "files")]] : [])]) {
    for (const folder of [dir, other]) earlierKitIn(folder);
    const was = [dir, other].map((folder) => snapshot(folder, { folderTimes: false }));
    const swap = () => {
      Object.assign(fs, { mkdirSync, rmSync });
      fs.renameSync(from, away);
      fs.renameSync(to, from);
    };
    // The folder's name goes as the folder is made sure of, the files folder's
    // as the first file in it is removed.
    if (from === dir) {
      fs.mkdirSync = (...args) => {
        const made = mkdirSync(...args);
        swap();
        return made;
      };
    } else {
      fs.rmSync = (...args) => {
        swap();
        return rmSync(...args);
      };
    }
    if (from === dir) assert.throws(() => prepareDir(dir), { message: `No kit can be saved in ${dir}: ${CAME}. ${AGAIN}` });
    else prepareDir(dir);
    fs.renameSync(from, to);
    fs.renameSync(away, from);
    const [mine, others] = [dir, other].map((folder) => snapshot(folder, { folderTimes: false }));
    assert.deepEqual(others, was[1], "the other folder is as it was");
    assert.deepEqual(mine, from === dir ? was[0] : was[0].filter((line) => /^files\/(?:notes|\s)/.test(line)));
    for (const folder of [dir, other]) fs.rmSync(folder, { recursive: true });
  }
  // The folder a new one is to be made in, right after it was looked at.
  for (const folder of [dir, other]) fs.mkdirSync(folder);
  fs.accessSync = (...args) => {
    accessSync(...args);
    fs.accessSync = accessSync;
    fs.renameSync(dir, away);
    fs.renameSync(other, dir);
  };
  assert.throws(() => prepareDir(path.join(dir, "new")), { message: `No kit can be saved in ${path.join(dir, "new")}: another folder came in the place of ${dir} while the run worked. ${AGAIN}` });
  assert.deepEqual([fs.readdirSync(dir), fs.readdirSync(away)], [[], []], "no folder is made");
});

test("a leftover list of moves is put back even when its run's pid is in use again", async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-reuse-"));
  // A living process whose pid the killed run's part folder names.
  const going = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { stdio: "ignore" });
  try {
    const dir = path.join(parent, "kit");
    earlierKitIn(dir);
    const before = snapshot(dir, { folderTimes: false });
    // A kit half moved in, then killed right after its first move: the
    // earlier fonts.json went aside. The part names a pid that now belongs
    // to another, living process.
    const own = `.easyfontkit-part-${going.pid}-deadbeef`;
    fs.mkdirSync(path.join(dir, own, "earlier"), { recursive: true });
    fs.renameSync(path.join(dir, "fonts.json"), path.join(dir, own, "earlier", "fonts.json"));
    const st = fs.lstatSync(path.join(dir, own, "earlier", "fonts.json"));
    fs.writeFileSync(path.join(dir, own, "moves.json"), JSON.stringify([["fonts.json", `${own}/earlier/fonts.json`, { size: st.size, mtimeMs: st.mtimeMs }]]));
    assert.equal(gone(going.pid), false, "the pid is in use");
    // The next run puts the earlier kit back first, whatever the pid says;
    // here its own write fails, so the folder is the earlier kit exactly.
    await assert.rejects(saveKit(dir, () => assert.fail("no kit")), /no kit/);
    assert.deepEqual(snapshot(dir, { folderTimes: false }), before, "the earlier kit is whole again");
  } finally {
    going.kill();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a run that ends well leaves its kit, the user's files, and the part folders of runs still going", async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-tidy-"));
  const going = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { stdio: "ignore" });
  try {
    const dir = path.join(parent, "kit");
    earlierKitIn(dir);
    // The part folders of a run killed outright and of one still going.
    const ended = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout;
    const dead = `.easyfontkit-part-${ended}-0000000a`;
    const live = `.easyfontkit-part-${going.pid}-0000000b`;
    for (const name of [dead, live]) {
      fs.mkdirSync(path.join(dir, name));
      fs.writeFileSync(path.join(dir, name, "part.txt"), name);
    }
    fs.writeFileSync(path.join(dir, dead, "fonts.json"), "{}");
    // A file of the user's under the name a new font file would take.
    fs.writeFileSync(path.join(dir, "files", "Inter-400.woff2"), "mine");
    await saveKit(dir, (part, own) => {
      assert.deepEqual(own.sort(), ["Inter-400.woff2", "notes.txt"]);
      newKitIn(part, ["inter-400-2.woff2"]);
    });
    assert.deepEqual(fs.readdirSync(dir).sort(), [live, "FONTS.md", "files", "fonts.css", "fonts.json"].sort());
    assert.deepEqual(fs.readdirSync(path.join(dir, "files")).sort(), ["Inter-400.woff2", "inter-400-2.woff2", "notes.txt"]);
    assert.equal(fs.readFileSync(path.join(dir, "FONTS.md"), "utf8"), "new\n");
    assert.equal(fs.readFileSync(path.join(dir, "files", "Inter-400.woff2"), "utf8"), "mine");
  } finally {
    going.kill();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a run's part folder, and what is in it, goes though its first removals say that it is still used, as while another program reads a file there", async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-used-"));
  const { rmSync } = fs;
  t.after(() => {
    fs.rmSync = rmSync;
    fs.rmSync(parent, { recursive: true, force: true });
  });
  const dir = path.join(parent, "kit");
  const asked = new Map();
  fs.rmSync = (way, ...rest) => {
    const at = byNames(way);
    if (!/[\\/]\.easyfontkit-part-\d+-[0-9a-f]{8}([\\/][^\\/]+)?$/.test(at)) return rmSync(way, ...rest);
    asked.set(at, (asked.get(at) || 0) + 1);
    if (asked.get(at) < 3) throw Object.assign(new Error("ENOTEMPTY"), { code: "ENOTEMPTY" });
    return rmSync(way, ...rest);
  };
  await saveKit(dir, (part) => newKitIn(part, ["inter-400.woff2"]));
  assert.deepEqual(fs.readdirSync(dir).sort(), ["FONTS.md", "files", "fonts.css", "fonts.json"]);
  assert.ok(asked.size > 1 && [...asked.values()].every((times) => times === 3), JSON.stringify([...asked]));
});

// Where others may write in the kit's folder, or in the one it stands in, as
// in one a team shares, another folder, or a link to one, can come to have the
// name of a run's part folder while the run goes on, or of a folder in it, of
// the kit's files folder or of the kit's folder itself. Up to 0.2.3 a run went
// on by the name: it moved the files it found there into the kit, or removed
// them. Here each run is made again and again, with another folder at the name
// right before its first step there, then before its second, and so on to its
// last: on Linux after the look at the folder that comes before each step, as
// a run goes to the folder it holds open there, and once more by its name, as
// elsewhere, where the change comes before that look. The other folder comes
// as a link to it, with a file under every name a run uses, so a step that
// writes finds one in its way, or with nothing but a letter, so one that adds
// a file shows, or as the folder itself: all of them at each step, both ways,
// for the part folder of the first kind of run, and in turns, step by step,
// for the rest. Where the run holds its folders open, the other one also has
// the name for two reads alone, as a small file is looked at and then opened,
// for all steps but two or four, or right at each step, after the look at it
// and until the next: such a run ends well.
test("a folder that comes to have the name of one a run works in, and a folder a link there leads to, keep every file as it was, whenever in the run that is: what the run says of the kit is true, and once its own folder has its name again the next run puts all right", { skip: process.platform === "win32" && "a link to a folder takes a right of its own on Windows" }, async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-taken-"));
  const reads = ["openSync", "lstatSync", "readdirSync"];
  const steps = ["mkdirSync", "writeFileSync", "renameSync", "rmSync", "rmdirSync"];
  const own = Object.fromEntries([...reads, ...steps].map((name) => [name, fs[name]]));
  const { wait } = Atomics;
  t.after(() => {
    Object.assign(fs, own);
    Atomics.wait = wait;
    fs.rmSync(parent, { recursive: true, force: true });
  });
  // What cannot be removed is tried again after a pause, which nothing here
  // needs.
  Atomics.wait = () => "timed-out";
  const names = ["acme-400.woff2", "inter-400.woff2"];
  const put = (dir, files) => {
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), text);
    }
  };
  // What a run killed outright left: after its second move, and as it wrote
  // its kit.
  const killed = ".easyfontkit-part-999999999-deadbeef";
  const halfMoved = (dir) => {
    const moves = ["fonts.json", "FONTS.md"].map((name) => {
      const { size, mtimeMs } = fs.lstatSync(path.join(dir, name));
      return [name, `${killed}/earlier/${name}`, { size, mtimeMs }];
    });
    put(path.join(dir, killed), { "part.txt": killed, "moves.json": JSON.stringify(moves), "fonts.css": "killed", "files/inter-400.woff2": "killed" });
    fs.mkdirSync(path.join(dir, killed, "earlier", "files"), { recursive: true });
    for (const [from, to] of moves) fs.renameSync(path.join(dir, from), path.join(dir, to));
  };
  const halfWritten = (dir) => put(path.join(dir, killed), { "part.txt": killed, "fonts.json": "killed", "files/inter-400.woff2": "killed" });
  // No font file by the name of one of the user's, as a kit's are named.
  let made = names;
  const whole = (part, theirs = []) => newKitIn(part, (made = names.filter((name) => !theirs.includes(name))));
  const withoutFiles = (part) => {
    writeFileIn(path.join(part, "fonts.json"), JSON.stringify({ version: 1, generator: "easyfontkit test", families: [] }));
    for (const name of ["FONTS.md", "fonts.css"]) writeFileIn(path.join(part, name), "new\n");
  };
  const fails = (part) => {
    whole(part);
    throw new Error("no kit");
  };
  // Each run with the folders whose names are taken, from its part folder:
  // from one step on, for two reads alone, for all steps but a few, or at
  // each step.
  const runs = {
    "a kit over an earlier one": { on: ["", "earlier", "earlier/files", "files", "../files", ".."], once: ["..", "../files"], each: ["", "earlier", "earlier/files", "files", "../files", ".."], turns: 6 },
    "a first kit": { first: true, on: ["", "../files"], each: ["", ".."] },
    "a kit without font files": { write: withoutFiles, files: [], on: [".."], other: 3 },
    "a kit whose writing fails": { write: fails, on: ["", "files"] },
    "a kit whose last move fails": { stuck: true, on: ["", "earlier"] },
    "a first kit whose last move fails": { first: true, stuck: true, on: ["../files"], turns: 3 },
    "a kit after a run killed as it moved its own in": { left: halfMoved, on: ["", "earlier", "files"], but: [""], away: 2 },
    "a kit after a run killed as it wrote its own": { left: halfWritten, on: ["", "earlier", "files"], but: [""], away: 4 },
  };
  const few = (n, step, turn) => n >= step && n < step + 2 + 2 * turn;
  const taken = { on: (n, step) => n >= step, once: few, but: (...args) => !few(...args), each: (n) => n > 0 };
  const every = Object.fromEntries(["letter.txt", "part.txt", "moves.json", "moves.json.tmp", ...["", "earlier/"].flatMap((at) => ["fonts.json", "FONTS.md", "fonts.css", ...names, ...names.map((name) => `files/${name}`)].map((name) => at + name))].map((name) => [name, `the user's own ${name}`]));
  // A kit that lists a file of the user's.
  every["fonts.json"] = JSON.stringify({ version: 1, generator: "easyfontkit test", families: [{ files: [{ file: "files/notes.txt", bytes: 4, sha256: sha256("mine") }] }] });
  const letter = { "letter.txt": "mine" };
  const kinds = [{ kind: "a link", link: true, holds: every }, { kind: "a link to a folder with a letter", link: true, holds: letter }, { kind: "a folder", holds: every }, { kind: "a link to a folder with an empty one", link: true, holds: letter }, { kind: "a folder with a letter", holds: letter }];
  for (const [i, one] of kinds.entries()) {
    one.other = path.join(parent, `other${i}`);
    put(one.other, one.holds);
    if (i === 3) fs.mkdirSync(path.join(one.other, "files"));
    one.was = snapshot(one.other);
  }
  const linux = process.platform === "linux";
  const truth = /something else took the place of the folder \S+ meanwhile, and nothing was moved or removed through it|^No kit can be saved in \S+: (?:it is a link, and easyfontkit writes to no folder that is one: give the folder it leads to as --out|another folder came in its place while the run worked)\.|^EEXIST: file already exists, mkdir '\S+'$|\((?:files is in the way|ENOT(?:DIR|EMPTY): [^)]+)\), so |\(EIO\), so (?:the earlier kit there is as it was|nothing was saved there)\.$|\(its list of moves cannot be followed\), so no kit was made\.|is not empty and holds no earlier font kit\.|files is a link, not a folder\.|^no kit$/;
  const isDir = (at) => Boolean(fs.lstatSync(at, { throwIfNoEntry: false })?.isDirectory());
  // The kit in a folder, without the part folders of runs.
  const kitIn = (dir) => (snapshot(dir, { folderTimes: false }) || []).filter((line) => !line.startsWith(".easyfontkit-part-"));
  // But for the folders on the way to a kit, which links.js holds open to the end
  // of the process: a trial's own folder, the kit's where it was there, or the
  // one a link there leads to.
  const led = (fd) => {
    try {
      return fs.readlinkSync(`/proc/self/fd/${fd}`).replace(/ \(deleted\)$/, "");
    } catch {
      return "";
    }
  };
  const openNow = (onWay = []) => (linux ? fs.readdirSync("/proc/self/fd").filter((fd) => !onWay.includes(led(fd))).length : 0);
  const before = openNow();
  let n = 0;
  const trials = Object.entries(runs).flatMap(([what, run]) =>
    Object.keys(taken).flatMap((when) => (when === "on" || linux ? run[when] || [] : []).flatMap((inner) => Array.from({ length: { once: 1, but: 2, each: 2 }[when] || (inner && !run.first ? 1 : run.turns || 2) }, (_, turn) => ({ what, run, when, inner, turn })))),
  );
  for (const { what, run, when, inner, turn } of trials) {
    // What a killed run left can also have changed before the run.
    for (let step = run.left && when === "on" ? 0 : 1; ; step++) {
      const open = linux && (when !== "on" || (step + turn) % 2 === 0);
      // A link there is no part folder of a run's from the first look on, so
      // for all steps but a few it is a folder. A folder in what a killed run
      // left is known by its name alone, so there it is a link.
      const { kind, link, holds, other, was } = kinds[{ once: 0, but: run.away, each: turn }[when] ?? run.other ?? (step + turn) % (run.left && inner ? 2 : 3)];
      // The files folder of a first kit goes in whole, and another can have
      // its name right after.
      const late = !open || (run.first && inner === "../files");
      const at = path.join(parent, String(++n));
      const [dir, aside] = ["kit", "aside"].map((name) => path.join(at, name));
      if (!run.first) earlierKitIn(dir);
      const earlier = kitIn(dir);
      if (run.left) run.left(dir);
      let part = run.left ? path.join(dir, killed) : "";
      const place = () => path.join(inner.startsWith("..") ? path.join(dir, "part") : part, inner);
      // For the reads of the kit's folder, from when the run holds it.
      let begun = Boolean(run.left);
      let done = 0;
      let theirs = false;
      // The other folder comes to the name, or the run's own has it again.
      const change = (to) => {
        if (to === theirs) return;
        theirs = to;
        const folder = place();
        if (to && fs.existsSync(folder)) own.renameSync(folder, aside);
        if (link && to) fs.symlinkSync(other, folder);
        else if (link) fs.existsSync(folder) && fs.unlinkSync(folder);
        else own.renameSync(...(to ? [other, folder] : [folder, other]));
        if (!to && fs.existsSync(aside)) own.renameSync(aside, folder);
      };
      const come = (args) => {
        const places = [part, place(), aside].filter(Boolean);
        // A name not there yet, or a folder that is held by this very step.
        if (when === "each" && (!fs.existsSync(place()) || (args[1] & fs.constants.O_DIRECTORY && byNames(args[0]) === place()))) return;
        if (!begun || !args.slice(0, 2).some((arg) => places.some((at) => byNames(arg).startsWith(at))) || !isDir(path.dirname(place()))) return;
        done++;
        change(taken[when](done, step, turn));
      };
      for (const name of { on: steps, once: reads, but: [...reads, ...steps], each: [...steps, "openSync", "readdirSync"] }[when]) {
        fs[name] = (...args) => {
          // A look at a folder by its number is no step.
          const look = name === "lstatSync" && args[1]?.bigint;
          const after = late && !(part && holds === every && ["mkdirSync", "writeFileSync"].includes(name));
          begun ||= when === "once" && args[0] === dir && Boolean(args[1] & fs.constants.O_DIRECTORY);
          if (!look && !after) come(args);
          if (run.stuck && name === "renameSync" && byNames(args[0]) === path.join(part, "fonts.json")) throw Object.assign(new Error("EIO"), { code: "EIO" });
          try {
            return own[name](...args);
          } finally {
            if (!part && name === "mkdirSync" && path.basename(args[0]).startsWith(".easyfontkit-part-")) part = byNames(args[0]);
            begun ||= Boolean(part);
            if (after) come(args);
            // The step alone, up to the look that comes next.
            else if (when !== "on") change(when === "but");
          }
        };
      }
      // By its name, as where no descriptor is left or there is no /proc.
      if (!open && step % 4 < 2) {
        fs.openSync = (at, flags, ...rest) => {
          if (flags & fs.constants.O_DIRECTORY) throw Object.assign(new Error("EMFILE"), { code: "EMFILE" });
          return own.openSync(at, flags, ...rest);
        };
      } else if (!open) {
        fs.lstatSync = (at, ...rest) => {
          if (String(at).startsWith("/proc/")) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
          return own.lstatSync(at, ...rest);
        };
      }
      if (taken[when](0, step, turn)) change(true);
      const said = await saveKit(dir, run.write || whole).then(() => "", (err) => err.message);
      Object.assign(fs, own);
      if (done < step) {
        change(false);
        assert.ok(step > 3, `${what}: only ${step - 1} steps`);
        break;
      }
      const folder = place();
      const told = `${what}, ${open ? "held open" : "by its name"}, ${kind} at the name of ${inner || "the part folder"} ${{ on: "from", once: "for two from", but: `but for ${2 + 2 * turn} from`, each: "at each step, not only" }[when]} step ${step}: ${said || "it ended well"}`;
      if (theirs) assert.deepEqual(snapshot(link ? other : folder), was, told);
      // The folder has its name again, where there still is a place for it.
      if (isDir(path.dirname(folder))) change(false);
      assert.deepEqual(snapshot(theirs && !link ? folder : other), was, told);
      // A name that was not there for the read alone is in the way later.
      if (said && !(when === "once" && /\(\S+ is in the way\), so the earlier kit there is as it was\.$/.test(said))) assert.match(said, truth, told);
      if (when === "each") assert.equal(said, "", told);
      // Its files go, though a folder goes by its own name and so stays here.
      if (when === "each" && !inner) assert.deepEqual(snapshot(dir).filter((line) => /^\.easyfontkit-part-[^/]+\/\S/.test(line)), [], told);
      assert.doesNotMatch(said, run.first ? /\/proc\/|earlier kit/ : /\/proc\//, told);
      // The process of the run is gone, and its lock with it.
      fs.rmSync(path.join(dir, ".easyfontkit-lock"), { force: true });
      if (/could not be moved back|in the folder that had that name/.test(said)) await assert.rejects(saveKit(dir, () => assert.fail("no kit")), /no kit/, told);
      if (said && step && when !== "but") assert.deepEqual(kitIn(dir), earlier, told);
      if (!said) assert.deepEqual([fs.readFileSync(path.join(dir, "FONTS.md"), "utf8"), earlierKit(dir).files.sort()], ["new\n", run.files || made], told);
      if (said || fs.readdirSync(dir).length > 4) {
        await saveKit(dir, whole);
        assert.deepEqual(earlierKit(dir).files.sort(), names, told);
      }
      if (!run.first) assert.equal(fs.readFileSync(path.join(dir, "files", "notes.txt"), "utf8"), "mine", told);
      // A part folder stays only with something in it that no run made: a
      // folder, or its own that held something as soon as it was made.
      if (!inner || (link && inner !== "earlier/files")) assert.deepEqual(fs.readdirSync(dir).sort(), ["FONTS.md", "files", "fonts.css", "fonts.json"], told);
      fs.rmSync(at, { recursive: true, force: true });
      if (when === "each") break;
    }
  }
  const onWay = [parent, ...kinds.map(({ other }) => other), ...Array.from({ length: n }, (_, i) => path.join(parent, String(i + 1))).flatMap((at) => [at, path.join(at, "kit")])];
  assert.equal(openNow(onWay), before, "a run leaves no folder open");
});

// The pause before a step is tried again is long enough for another folder to
// come to the name.
test("a removal or a move tried again after a pause looks first whether its folders are still the run's, so what a link that came to the part folder's name meanwhile leads to is left as it was", { skip: process.platform === "win32" && "a link to a folder takes a right of its own on Windows" }, async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-again-"));
  const { rmSync, renameSync } = fs;
  const { wait } = Atomics;
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  const back = () => {
    Object.assign(fs, { rmSync, renameSync });
    Atomics.wait = wait;
    Object.defineProperty(process, "platform", platform);
  };
  t.after(() => {
    back();
    fs.rmSync(parent, { recursive: true, force: true });
  });
  const names = ["inter-400.woff2"];
  const used = (code) => Object.assign(new Error(code), { code });
  // The first try of each fails, as while another program reads the file: on
  // Windows for a move.
  const steps = {
    "the removal of the list of moves": { rmSync: (at) => path.basename(at) === "moves.json" },
    "the removal of an earlier kit's file": { rmSync: (at) => /earlier.files.acme-400/.test(byNames(at)) },
    "a move into the part folder": { renameSync: (from) => path.basename(from) === "fonts.json" && !byNames(from).includes("-part-") },
    "a move out of it": { renameSync: (from) => path.basename(from) === "FONTS.md" && byNames(from).includes("-part-") },
  };
  for (const [what, step] of Object.entries(steps)) {
    const at = fs.mkdtempSync(path.join(parent, "at-"));
    const [dir, other, aside] = ["kit", "other", "aside"].map((name) => path.join(at, name));
    earlierKitIn(dir);
    const before = snapshot(dir, { folderTimes: false });
    for (const name of ["moves.json", "FONTS.md", "earlier/fonts.json", "earlier/files/acme-400.woff2"]) {
      fs.mkdirSync(path.dirname(path.join(other, name)), { recursive: true });
      fs.writeFileSync(path.join(other, name), "mine");
    }
    const others = snapshot(other);
    let part = "";
    let paused = 0;
    const said = await saveKit(dir, (own) => {
      part = own;
      newKitIn(part, names);
      for (const [name, which] of Object.entries(step)) {
        const { [name]: real } = fs;
        fs[name] = (...args) => {
          if (!paused && which(args[0])) throw used(name === "rmSync" ? "EBUSY" : "EPERM");
          return real(...args);
        };
      }
      Atomics.wait = () => {
        if (paused++) return "timed-out";
        renameSync(part, aside);
        fs.symlinkSync(other, part);
        return "timed-out";
      };
      if (step.renameSync) Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    }).then(() => "", (err) => err.message);
    back();
    assert.ok(paused, `${what} was not tried again`);
    assert.deepEqual(snapshot(other), others, `${what}: ${said}`);
    assert.match(said, step.rmSync ? /^$/ : /something else took the place of the folder \S+ meanwhile, and nothing was moved or removed through it/, what);
    // The next run finds the folder under its name again.
    fs.unlinkSync(part);
    fs.renameSync(aside, part);
    if (said) {
      await assert.rejects(saveKit(dir, () => assert.fail("no kit")), /no kit/);
      assert.deepEqual(snapshot(dir, { folderTimes: false }), before, what);
    }
    await saveKit(dir, (own) => newKitIn(own, names));
    assert.deepEqual(fs.readdirSync(dir).sort(), ["FONTS.md", "files", "fonts.css", "fonts.json"], what);
  }
});

test("a file a run writes in its part folder never takes the place of one that is there, nor goes through a link there to another file", { skip: process.platform === "win32" && "a link takes a right of its own on Windows" }, async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-over-"));
  try {
    const dir = path.join(parent, "kit");
    earlierKitIn(dir);
    const before = snapshot(dir, { folderTimes: false });
    const letter = path.join(parent, "letter.txt");
    fs.writeFileSync(letter, "mine");
    for (const name of ["fonts.json", "moves.json.tmp"]) {
      await assert.rejects(saveKit(dir, (part) => {
        fs.symlinkSync(letter, path.join(part, name));
        newKitIn(part, ["inter-400.woff2"]);
      }), { code: "EEXIST" }, name);
      assert.equal(fs.readFileSync(letter, "utf8"), "mine", name);
      assert.deepEqual(snapshot(dir, { folderTimes: false }), before, name);
    }
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a save whose part folder is gone says so, and the earlier kit is as it was", async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-gone-"));
  try {
    const dir = path.join(parent, "kit");
    earlierKitIn(dir);
    const before = snapshot(dir, { folderTimes: false });
    const saving = saveKit(dir, (part) => {
      fs.rmSync(part, { recursive: true });
      newKitIn(part, ["inter-400.woff2"]);
    });
    await assert.rejects(saving, /^Error: The new kit could not be written in \S+, as the folder \S+ is not there any more\. The earlier kit there is as it was\.$/);
    assert.deepEqual(snapshot(dir, { folderTimes: false }), before);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a part folder with a file that cannot be removed keeps its mark, so the next run removes it", async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-kept-"));
  const { rmSync } = fs;
  const { wait } = Atomics;
  t.after(() => {
    fs.rmSync = rmSync;
    Atomics.wait = wait;
    fs.rmSync(parent, { recursive: true, force: true });
  });
  Atomics.wait = () => "timed-out";
  const dir = path.join(parent, "kit");
  earlierKitIn(dir);
  fs.rmSync = (at, ...rest) => {
    if (/earlier.files.acme-400/.test(byNames(at))) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
    return rmSync(at, ...rest);
  };
  await saveKit(dir, (part) => newKitIn(part, ["inter-400.woff2"]));
  fs.rmSync = rmSync;
  const left = fs.readdirSync(dir).filter((name) => name.startsWith(".easyfontkit-part-"));
  assert.equal(left.length, 1);
  assert.deepEqual(fs.readdirSync(path.join(dir, left[0])).sort(), ["earlier", "part.txt"]);
  await saveKit(dir, (part) => newKitIn(part, ["inter-400.woff2"]));
  assert.deepEqual(fs.readdirSync(dir).sort(), ["FONTS.md", "files", "fonts.css", "fonts.json"]);
});

test("the part folder is made with mkdir, so the access a default ACL gives others reaches it", { skip: process.platform === "win32" && "no modes on Windows" }, async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-mode-"));
  const umask = process.umask(0o027);
  try {
    let mode = 0;
    await saveKit(path.join(parent, "kit"), (part) => {
      mode = fs.statSync(part).mode & 0o777;
      newKitIn(part);
    });
    assert.equal(mode.toString(8), "750", "mkdtemp would give 700");
  } finally {
    process.umask(umask);
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// Under a umask of 002, Ubuntu's own, the group of a team's folder could put a
// file among a new kit's, or a step in the list of moves the next run follows.
test("nobody but the user may write in a run's part folder, in the file that says whose it is, in the folders the earlier kit's files wait in or in its list of moves, from the moment each is made and whatever the umask; the kit's own files, and the files folder of a first one, have the access any made there has", { skip: process.platform === "win32" && "no modes on Windows" }, () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-modes-"));
  try {
    const log = path.join(parent, "made");
    const stub = path.join(parent, "stub.js");
    fs.writeFileSync(stub, `${readOf("")}
const fs = require("node:fs");
process.umask(0);
for (const name of ["mkdirSync", "writeFileSync"]) {
  const real = fs[name];
  fs[name] = (at, ...rest) => {
    const made = real(at, ...rest);
    const file = String(at).replace(/^\\/proc\\/self\\/fd\\/\\d+/, (folder) => fs.readlinkSync(folder));
    const inPart = /\\.easyfontkit-part-[^/]+(.*)$/.exec(file);
    if (inPart) fs.appendFileSync(${JSON.stringify(log)}, "part" + inPart[1] + " " + (fs.lstatSync(file).mode & 0o7777).toString(8) + "\\n");
    return made;
  };
}
`);
    const dir = path.join(parent, "kit");
    const shut = ["part 755", "part/part.txt 644", "part/earlier 755", "part/earlier/files 755", "part/moves.json.tmp 644"];
    const open = ["part/fonts.json 666", "part/FONTS.md 666", "part/fonts.css 666"];
    for (const [files, made] of [["part/files 777", {}], ["part/files 755", null]]) {
      if (!made) earlierKitIn(dir);
      fs.rmSync(log, { force: true });
      const run = spawnSync(process.execPath, ["-r", stub, CLI, "http://127.0.0.1:9/", "--out", dir], { encoding: "utf8", timeout: 60_000 });
      assert.equal(run.status, 0, run.stderr);
      assert.deepEqual(fs.readFileSync(log, "utf8").split("\n").slice(0, -1).sort(), [...shut, ...open, files].sort());
      fs.rmSync(dir, { recursive: true });
    }
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a folder a run makes for itself that others may write in all the same, as by an access list its disk hands down, is shut, without its setgid bit where the system gives no mode that has it, or used as it is where its disk refuses that; one something came into before it was shut, or that belongs to another user, is not taken for the run's, and the earlier kit stays", { skip: process.platform === "win32" && "no modes on Windows" }, async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-shut-"));
  const { mkdirSync, fchmodSync, lstatSync } = fs;
  const real = { mkdirSync, fchmodSync, lstatSync };
  t.after(() => {
    Object.assign(fs, real);
    fs.rmSync(parent, { recursive: true, force: true });
  });
  // Every folder made in the kit's is open to all as it comes, and a team's
  // hands its group down, by the setgid bit.
  const opened = (mode) => (at, ...rest) => {
    const made = mkdirSync(at, ...rest);
    if (/easyfontkit-part-/.test(byNames(at))) fs.chmodSync(at, mode);
    return made;
  };
  const open = opened(0o777);
  // As in a systemd service with RestrictSUIDSGID=yes, whose system answers a
  // mode with the setgid bit so.
  const withoutSetgid = (fd, to) => {
    if (to & 0o6000) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
    fchmodSync(fd, to);
  };
  const taken = /^The new kit could not be written in \S+, as something else took the place of the folder \S+ meanwhile, and nothing was moved or removed through it\. The earlier kit there is as it was\.$/;
  let n = 0;
  for (const [stubs, mode, refused] of [
    [{ mkdirSync: open }, "755"],
    [{ mkdirSync: opened(0o2777) }, "2755"],
    [{ mkdirSync: opened(0o2777), fchmodSync: withoutSetgid }, "755"],
    [{ mkdirSync: open, fchmodSync: () => { throw Object.assign(new Error("EPERM"), { code: "EPERM" }); } }, "777"],
    [{ mkdirSync: open, fchmodSync: (fd, to) => { fs.writeFileSync(`${fs.readlinkSync(`/proc/self/fd/${fd}`)}/theirs.txt`, "theirs"); fchmodSync(fd, to); } }, "", taken],
    [{ lstatSync: (at, ...rest) => { const stat = lstatSync(at, ...rest); return String(at).endsWith("/.") ? Object.assign(stat, { uid: stat.uid + 1 }) : stat; } }, "", taken],
  ]) {
    // A folder is told by its open descriptor on Linux only.
    if (stubs.mkdirSync && process.platform !== "linux") continue;
    const dir = path.join(parent, `kit${n++}`);
    earlierKitIn(dir);
    const before = snapshot(dir, { folderTimes: false });
    let seen = "";
    Object.assign(fs, stubs);
    const saving = saveKit(dir, (part) => {
      seen = (fs.statSync(part).mode & 0o7777).toString(8);
      newKitIn(part, ["inter-400.woff2"]);
    });
    try {
      if (refused) await assert.rejects(saving, { message: refused });
      else await saving;
    } finally {
      Object.assign(fs, real);
    }
    if (refused) assert.deepEqual(snapshot(dir, { folderTimes: false }).filter((line) => !line.startsWith(".easyfontkit-part-")), before);
    else {
      assert.equal(seen, mode);
      assert.deepEqual(fs.readdirSync(dir).sort(), ["FONTS.md", "files", "fonts.css", "fonts.json"]);
    }
  }
});

// Its DNS gives no answer: here the lookup holds one of Node.js's threads as
// the system's does, at a pipe nobody opens, so that only a run that waits for
// no thread ends. AS_FIRST stands for the first process of a container, which a
// signal raised again does not end. After easybrandkit's test/kit-machine.test.js.
const HELD = `const fs = require("node:fs");
require("node:dns").promises.lookup = () => new Promise(() => {
  fs.open(process.env.HELD_PIPE, "r", () => {});
  fs.writeSync(2, "looking\\n");
});
if (process.env.AS_FIRST) process.kill = () => true;
`;
test("a run stopped by a signal that ends it by its exit code ends while the system still looks up a name", { skip: noSignals || (typeof process.execve !== "function" && "Node.js before 22.15 waits for the system") }, async () => {
  const room = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-held-"));
  try {
    const preload = path.join(room, "held.js");
    fs.writeFileSync(preload, HELD);
    const pipe = path.join(room, "pipe");
    assert.equal(spawnSync("mkfifo", [pipe]).status, 0);
    // The run looks for a browser before it looks up a name, and never starts it.
    const browser = path.join(room, "browser");
    fs.writeFileSync(browser, "#!/bin/sh\n", { mode: 0o755 });
    for (const [signal, AS_FIRST] of [["SIGQUIT", ""], ["SIGXCPU", ""], ["SIGTERM", "1"]]) {
      const child = spawn(process.execPath, ["--require", preload, CLI, "https://dead.example/", "--out", path.join(room, "kit")], { env: { ...process.env, HELD_PIPE: pipe, AS_FIRST, CHROME_PATH: browser }, cwd: room, stdio: ["ignore", "ignore", "pipe"] });
      const late = setTimeout(() => child.kill("SIGKILL"), 15_000);
      let said = "";
      child.stderr.on("data", (chunk) => {
        if (!said.includes("looking") && `${said}${chunk}`.includes("looking")) child.kill(signal);
        said += chunk;
      });
      const ended = await new Promise((resolve) => child.once("close", (...was) => resolve(was)));
      clearTimeout(late);
      assert.deepEqual(ended, [128 + os.constants.signals[signal], null], said);
      assert.equal(said.trim().split("\n").pop(), `easyfontkit: stopped by ${signal}, so no kit was made.`);
    }
  } finally {
    fs.rmSync(room, { recursive: true, force: true });
  }
});

test("a stop by any signal that ends a run kills the browser, leaves the folder as it was, says so and ends the run by that signal, or with its code where the signal would write a core file, also when a second one comes", { skip: noSignals }, async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-signal-"));
  const groups = [];
  try {
    // A browser that starts and never answers, so a run waits for it, with
    // a socket folder in the temp folder that the profile links to, as
    // Chrome's own, and with REMAKE set, a helper process that makes its
    // profile again once it is removed, as Chrome's helpers can on their way
    // out.
    const chrome = path.join(parent, "chrome");
    fs.writeFileSync(
      chrome,
      `#!/bin/sh
for arg in "$@"; do case "$arg" in --user-data-dir=*) profile="\${arg#--user-data-dir=}";; esac; done
socket=$(mktemp -d "$TMPDIR/com.example.Chrome.XXXXXX") && : > "$socket/SingletonSocket" && ln -s "$socket/SingletonSocket" "$profile/SingletonSocket"
[ -n "$REMAKE" ] && (i=0; while [ -d "$profile" ] && [ $i -lt 3000 ]; do sleep 0.01; i=$((i + 1)); done; mkdir -p "$profile/Default") &
echo $$ > "$(dirname "$0")/chrome.pid"
exec sleep 60
`,
      { mode: 0o755 },
    );
    // The copy of the signal npm and makersmcp's supervisor pass on, made to
    // come while the first one is handled: as the browser's profile is
    // removed.
    const twice = path.join(parent, "twice.js");
    fs.writeFileSync(
      twice,
      `const fs = require("fs");
       const rmSync = fs.rmSync;
       fs.rmSync = (target, ...rest) => {
         if (String(target).includes("easyfontkit-chrome-")) {
           fs.rmSync = rmSync;
           process.kill(process.pid, "SIGTERM");
           const until = Date.now() + 300;
           while (Date.now() < until);
         }
         return rmSync(target, ...rest);
       };`,
    );
    const stop = async (dir, preload, signal = "SIGTERM", remake = true, deaf = false) => {
      const tmp = fs.mkdtempSync(path.join(parent, "tmp-"));
      fs.rmSync(path.join(parent, "chrome.pid"), { force: true });
      // In a process group of its own, with its browser, so whatever is
      // left of it can be stopped at the end. A run that does not catch
      // SIGQUIT or SIGXCPU ends with a core dump where the system writes
      // them, into the folder it runs in: the test's own.
      const child = spawn(process.execPath, [...(preload ? ["--require", preload] : []), CLI, "acme.example", "--out", dir], {
        cwd: parent,
        detached: true,
        stdio: ["ignore", "ignore", "pipe"],
        env: { ...process.env, CHROME_PATH: chrome, TMPDIR: tmp, REMAKE: remake ? "1" : "" },
      });
      groups.push(child.pid);
      let stderr = "";
      child.stderr.on("data", (chunk) => (stderr += chunk));
      let exited = false;
      const ended = new Promise((resolve) =>
        child.on("exit", (code, signal) => {
          exited = true;
          resolve({ code, signal });
        }),
      );
      while (!exited && !fs.existsSync(path.join(parent, "chrome.pid"))) await sleep(20);
      assert.equal(exited, false, stderr);
      const pid = Number(fs.readFileSync(path.join(parent, "chrome.pid"), "utf8"));
      // Nobody reads what it says any more, as when the program that
      // started it has gone.
      if (deaf) {
        child.stderr.destroy();
        await sleep(50);
      }
      child.kill(signal);
      const ended2 = await ended;
      for (let i = 0; i < 100 && !gone(pid); i++) await sleep(20);
      return { ...ended2, stderr, browserLeft: !gone(pid), profiles: fs.readdirSync(tmp) };
    };
    const dir = path.join(parent, "kit");
    earlierKitIn(dir);
    const before = snapshot(dir);
    // Ctrl-C, Ctrl-\, a kill, a closed terminal, a supervisor's own signal, a
    // timer and a limit on processor time, sent to the kit alone.
    // How soon a helper makes the profile again is a matter of time, not of
    // the signal, so that is tried with SIGTERM only.
    for (const [signal, preload] of [["SIGTERM", null], ["SIGTERM", twice], ["SIGINT", null], ["SIGHUP", null], ["SIGQUIT", null], ["SIGXCPU", null], ["SIGUSR2", null], ["SIGALRM", null]]) {
      const stopped = await stop(dir, preload, signal, signal === "SIGTERM");
      const end = ["SIGQUIT", "SIGXCPU"].includes(signal) ? { code: 128 + os.constants.signals[signal], signal: null } : { code: null, signal };
      assert.deepEqual(stopped, { ...end, stderr: `easyfontkit: stopped by ${signal}, so no kit was made. The earlier kit in ${dir} is as it was.\n`, browserLeft: false, profiles: [] });
      assert.deepEqual(snapshot(dir), before);
    }
    const deaf = await stop(dir, null, "SIGTERM", false, true);
    assert.deepEqual(deaf, { code: null, signal: "SIGTERM", stderr: "", browserLeft: false, profiles: [] }, "a stop whose message nobody reads");
    assert.deepEqual(snapshot(dir), before);
    const first = await stop(path.join(parent, "new", "kit"));
    assert.equal(first.stderr, "easyfontkit: stopped by SIGTERM, so no kit was made.\n");
    assert.equal(fs.existsSync(path.join(parent, "new")), false);
  } finally {
    for (const group of groups) {
      try {
        process.kill(-group, "SIGKILL");
      } catch {
        // Nothing of it is left.
      }
    }
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a stop that comes once the new kit is in place ends the run with 0, and the new kit stays", { skip: noSignals }, async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-late-"));
  try {
    // A run whose page is read at once: its kit is saved as makeFontKit
    // saves one.
    const quick = path.join(parent, "quick.js");
    fs.writeFileSync(
      quick,
      `const fs = require("fs");
       const path = require("path");
       const kit = require(${JSON.stringify(require.resolve("../skills/easyfontkit/scripts/lib/kit"))});
       kit.makeFontKit = async (url, { dir }) => {
         const made = { version: 1, url: "https://acme.example/", capturedAt: new Date().toISOString(), generator: "easyfontkit test", roles: {}, families: [], notes: [] };
         await kit.saveKit(dir, (part) => {
           fs.writeFileSync(path.join(part, "fonts.json"), JSON.stringify(made));
           fs.writeFileSync(path.join(part, "FONTS.md"), "new");
           fs.writeFileSync(path.join(part, "fonts.css"), "new");
         });
         return { dir, kit: made };
       };`,
    );
    const dir = path.join(parent, "kit");
    // The stop comes every millisecond from the moment the kit is printed
    // until the process has ended, so one comes while it winds down.
    for (let i = 1; i <= 10; i++) {
      fs.rmSync(dir, { recursive: true, force: true });
      earlierKitIn(dir);
      const ended = await new Promise((resolve) => {
        const child = spawn(process.execPath, ["--require", quick, CLI, "acme.example", "--out", dir], { stdio: ["ignore", "pipe", "ignore"] });
        let stdout = "";
        let timer;
        child.stdout.on("data", (chunk) => {
          stdout += chunk;
          if (!timer && stdout.includes("Saved")) timer = setInterval(() => child.kill("SIGTERM"), 1);
        });
        child.on("exit", (code, signal) => {
          clearInterval(timer);
          resolve({ code, signal, printed: stdout.includes("Saved") });
        });
      });
      assert.deepEqual(ended, { code: 0, signal: null, printed: true }, `run ${i}`);
      assert.equal(fs.readFileSync(path.join(dir, "FONTS.md"), "utf8"), "new");
    }
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("an error nothing catches ends the run with the browser killed and its profile removed, and the folder as it was", { skip: noSignals }, async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-uncaught-"));
  let child;
  try {
    // A browser that starts and never answers, with a socket folder in the
    // temp folder that its profile links to, as Chrome's own.
    const chrome = path.join(parent, "chrome");
    fs.writeFileSync(
      chrome,
      `#!/bin/sh
for arg in "$@"; do case "$arg" in --user-data-dir=*) profile="\${arg#--user-data-dir=}";; esac; done
socket=$(mktemp -d "$TMPDIR/com.example.Chrome.XXXXXX") && : > "$socket/SingletonSocket" && ln -s "$socket/SingletonSocket" "$profile/SingletonSocket"
echo $$ > "$(dirname "$0")/chrome.pid"
exec sleep 60
`,
      { mode: 0o755 },
    );
    // An error thrown once the browser is up, from a timer, where no code of
    // the run can catch it.
    const pidFile = path.join(parent, "chrome.pid");
    const boom = path.join(parent, "boom.js");
    fs.writeFileSync(boom, `const fs = require("fs"); const timer = setInterval(() => { if (fs.existsSync(${JSON.stringify(pidFile)})) { clearInterval(timer); throw new Error("boom"); } }, 20);`);
    const tmp = fs.mkdtempSync(path.join(parent, "tmp-"));
    const dir = path.join(parent, "kit");
    earlierKitIn(dir);
    const before = snapshot(dir);
    // In a process group of its own, with its browser, so whatever is left
    // of it can be stopped at the end.
    child = spawn(process.execPath, ["--require", boom, CLI, "acme.example", "--out", dir], { detached: true, stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, CHROME_PATH: chrome, TMPDIR: tmp } });
    let stderr = "";
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const code = await new Promise((resolve) => child.on("exit", resolve));
    assert.equal(code, 1, stderr);
    assert.match(stderr, /Error: boom/);
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    for (let i = 0; i < 100 && !gone(pid); i++) await sleep(20);
    assert.equal(gone(pid), true, "the browser is killed");
    assert.deepEqual(fs.readdirSync(tmp), [], "no profile or socket folder is left");
    assert.deepEqual(snapshot(dir), before);
  } finally {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // Nothing of its group is left.
    }
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("the skill folder carries its own version, the same as the package's", () => {
  assert.equal(require("../skills/easyfontkit/scripts/lib/version"), require("../package.json").version);
});

// Every version a release carries is the package's own: publish.yml
// compares the five manifests with package.json only as it releases, and
// compares neither the lockfile nor lib/version.js.
test("every version field the package carries is the package's own: the lockfile's version and its root package's, plugin.json, .codex-plugin/plugin.json, the plugin in .claude-plugin/marketplace.json, .claude-plugin/plugin.json, gemini-extension.json and the skill's lib/version.js", () => {
  const root = path.resolve(__dirname, "..");
  const read = (name) => JSON.parse(fs.readFileSync(path.join(root, name), "utf8"));
  const { version } = read("package.json");
  const lock = read("package-lock.json");
  const listed = read(".claude-plugin/marketplace.json").plugins.filter((plugin) => plugin.name === "easyfontkit");
  assert.equal(listed.length, 1, "the marketplace lists easyfontkit once");
  const fields = {
    "package-lock.json version": lock.version,
    'package-lock.json packages[""].version': lock.packages[""].version,
    "plugin.json version": read("plugin.json").version,
    ".codex-plugin/plugin.json version": read(".codex-plugin/plugin.json").version,
    ".claude-plugin/marketplace.json easyfontkit's version": listed[0].version,
    ".claude-plugin/plugin.json version": read(".claude-plugin/plugin.json").version,
    "gemini-extension.json version": read("gemini-extension.json").version,
    "skills/easyfontkit/scripts/lib/version.js": require("../skills/easyfontkit/scripts/lib/version"),
  };
  assert.deepEqual(fields, Object.fromEntries(Object.keys(fields).map((name) => [name, version])));
});

// Claude Code's plugin manifest beside the marketplace entry, in
// easybrandkit's shape, and the Gemini CLI extension's, whose skills/ folder
// Gemini CLI picks up by itself: each names the package and says what it
// does as package.json does, and the plugin's author, homepage, repository,
// license and keywords are plugin.json's.
test("the Claude Code plugin manifest and the Gemini CLI extension name the package and say what it does as package.json does, the plugin with the author, homepage, repository, license and keywords of the other manifests, and the README installs the plugin from Claude Code's and Codex's marketplaces", () => {
  const root = path.resolve(__dirname, "..");
  const read = (name) => JSON.parse(fs.readFileSync(path.join(root, name), "utf8"));
  const pkg = read("package.json");
  const agent = read("plugin.json");
  const plugin = read(".claude-plugin/plugin.json");
  assert.deepEqual(Object.keys(plugin), ["name", "version", "description", "author", "homepage", "repository", "license", "keywords"]);
  assert.deepEqual(plugin, { name: pkg.name, version: pkg.version, description: pkg.description, author: agent.author, homepage: pkg.homepage.replace(/#readme$/, ""), repository: agent.repository, license: pkg.license, keywords: agent.keywords });
  assert.deepEqual(read("gemini-extension.json"), { name: pkg.name, version: pkg.version, description: pkg.description });
  // The README's installs from a shell, each marketplace with the install
  // from it after it.
  const readme = fs.readFileSync(path.join(root, "README.md"), "utf8");
  for (const lines of [["claude plugin marketplace add MakersMCP/easyfontkit", "claude plugin install easyfontkit@easyfontkit"], ["codex plugin marketplace add MakersMCP/easyfontkit", "codex plugin add easyfontkit@easyfontkit"]]) assert.ok(readme.includes(`\n${lines.join("\n")}\n`), lines[0]);
});

test("SKILL.md quotes the refusals of a run whose folder, or one on its way, is another by the time the kit is saved, and the README says that the kit goes into the folder looked at alone, what the run leaves there, and where the browser's profile goes in a temp folder others may write in", () => {
  const words = (...at) => fs.readFileSync(path.join(__dirname, "..", ...at), "utf8").replace(/\s+/g, " ");
  const skill = words("skills", "easyfontkit", "SKILL.md");
  assert.equal(CAME, "another folder came in its place while the run worked");
  for (const quoted of ['"another folder came in its place", or "in the place of" a folder on its way, "while the run worked"', `"${RUNS_IN}"`]) assert.ok(skill.includes(quoted), quoted);
  for (const said of [
    "The kit goes only into the folder easyfontkit looked at before it opened the page.",
    "An earlier kit in either folder stays as it was, and a hidden folder of the run's in the one it looked at goes with the next run that saves a kit there.",
    "Nobody but you may write in the hidden folder where the new kit waits until it is whole, also where your umask lets others write in what you make.",
    "There the profile is a folder inside the one it would be, under a name made anew for each run, so a folder put at the name the temp folder shows is not taken for it, and the run removes it only while it is the one it made.",
    "The path of such a temp folder takes up to 4025 bytes; and where its disk gives every folder the same mode too, as Linux mounts an NTFS one, the profile is made in `/tmp` or `/var/tmp`.",
    "The machine's list of processes shows the profile's name while the browser runs, so a temp folder that only you may write in is safer still.",
  ]) assert.ok(words("README.md").includes(said), said);
});

// Kits made in a process of their own, with a stand-in for the browser, of
// pages whose fonts are given as { css, names, weight, role }: the CSS
// family the page declares the font under, its name table (1 its family, 2
// its style), its weight, and the role whose text it draws, the body unless
// said. Each kit as its fonts.json names its families and their files, its
// FONTS.md lines on CSS names, the addresses of fonts.css's @font-face
// rules, and the names in its files folder.
function standInKits(pages) {
  const lib = path.resolve(__dirname, "../skills/easyfontkit/scripts/lib");
  const script = `
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const chrome = require(${JSON.stringify(path.join(lib, "chrome.js"))});
const scan = require(${JSON.stringify(path.join(lib, "scan.js"))});
const { describeFont } = require(${JSON.stringify(path.join(lib, "sfnt.js"))});
const { interAs } = require(${JSON.stringify(path.join(__dirname, "helpers"))});
let made = null;
chrome.launch = async () => ({ name: "chrome", sandboxed: false, proxy: { refused: [] }, close: async () => {} });
chrome.openPage = async () => ({ crashing: null, crashed: null, lost: null, close() {} });
scan.scanPage = async () => made;
const { makeFontKit } = require(${JSON.stringify(path.join(lib, "kit.js"))});
const PAGE = "https://www.acme.com/";
// The name of the page is found with no DNS asked.
require("node:dns").promises.lookup = async () => [{ address: "93.184.216.34", family: 4 }];
// Inter under the names given, at the weight given (OS/2's usWeightClass).
const fontOf = (names, weight) => {
  const font = Buffer.from(interAs({ names }));
  for (let i = 0; i < font.readUInt16BE(4); i++) {
    const at = 12 + i * 16;
    if (font.toString("latin1", at, at + 4) === "OS/2") font.writeUInt16BE(weight, font.readUInt32BE(at + 8) + 4);
  }
  return font;
};
(async () => {
  const kits = [];
  for (const fonts of JSON.parse(fs.readFileSync(0, "utf8"))) {
    const files = [];
    const rules = [];
    const roles = {};
    fonts.forEach(({ css, names, weight, role = "body" }, at) => {
      const url = PAGE + "fonts/" + at + ".woff2";
      const buffer = fontOf(names, weight);
      files.push({ sha: crypto.createHash("sha1").update(buffer).digest("hex"), urls: [url], buffer, font: describeFont(buffer) });
      rules.push({ family: css, weight: String(weight), style: "normal", unicodeRange: "", urls: [url] });
      const glyphs = 500 - at;
      (roles[role] = roles[role] || []).push({ familyName: css, postScriptName: "", custom: true, glyphs, italicGlyphs: 0, weights: { [weight]: glyphs }, stacks: { [JSON.stringify(css) + ", sans-serif"]: glyphs } });
    });
    made = { pageUrl: PAGE, first: PAGE, answer: { status: 200, url: PAGE }, failed: null, left: "", stalled: null, title: "Acme", challenge: "", cut: [], skipped: [], refusedRead: [], unread: [], faces: [], labels: new Map(), tried: [], roles, files, rules, loaded: fonts.map(({ css }) => ({ family: css })), asked: files.map((file) => file.urls[0]) };
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-names-"));
    try {
      const { dir } = await makeFontKit(PAGE, { dir: path.join(parent, "kit") });
      const read = (name) => fs.readFileSync(path.join(dir, name), "utf8");
      kits.push({
        families: JSON.parse(read("fonts.json")).families.map((family) => [family.name, family.files.map((file) => file.file)]),
        cssNames: read("FONTS.md").split("\\n").filter((line) => line.startsWith("- CSS name:")),
        sources: [...read("fonts.css").matchAll(/src: url\\("([^"]+)"\\)/g)].map((match) => match[1]),
        saved: fs.readdirSync(path.join(dir, "files")).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
      });
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  }
  console.log(JSON.stringify(kits));
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
`;
  const run = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", input: JSON.stringify(pages), timeout: 60_000 });
  assert.equal(run.status, 0, `${run.error || ""} ${run.signal || ""} ${run.stderr}`);
  return JSON.parse(run.stdout);
}

// The name of a file in files/ is its family's name, weight and style in
// plain ASCII. Letters NFKD takes apart lose their marks there, and letters
// of other scripts are left out, but some Latin letters have no
// decomposition and were left out too. A family's name that the page's CSS
// gives stays as the page wrote it, and the CSS can write a style word of it
// decomposed, while a file's own style is read composed now: the two are
// compared composed. 0.1.6 read no style with a mark in it, so a file whose
// style is written decomposed, as s1's below, was acme-italico-400.ttf then
// as now.
test("a kit's files are named with the Latin letters that have no decomposition as their usual ASCII letters, without a style that has no ASCII letter or digit left and without a style word the family's CSS name holds written decomposed, and no two of them get one name, where Weiß Antiqua's was wei-antiqua-700.ttf, Kırmızı Sans's k-rm-z-sans-700.ttf and a style in Han gave a second font", () => {
  const nfd = (text) => text.normalize("NFD");
  const [latin, scripts, s1, s6] = standInKits([
    [
      { css: "Weiß Antiqua", names: { 1: "Weiß Antiqua" }, weight: 700, role: "heading" },
      { css: "Kırmızı Sans", names: { 1: "Kırmızı Sans" }, weight: 700 },
      { css: "Łódź Øre Æsir Œuvre", names: { 1: "Łódź Øre Æsir Œuvre" }, weight: 400, role: "button" },
      { css: "Đorđe Ðiðrik Þorn Ħamrun Ŋai", names: { 1: "Đorđe Ðiðrik Þorn Ħamrun Ŋai" }, weight: 400, role: "code" },
    ],
    [
      { css: "Acme", names: { 1: "Acme" }, weight: 700, role: "heading" },
      { css: "Acme", names: { 1: "Acme", 2: "粗体" }, weight: 700, role: "heading" },
      { css: "กิน", names: { 1: "กิน", 2: "ตัวหนา" }, weight: 700 },
      { css: "Łódź Sans", names: { 1: "Łódź Sans" }, weight: 400, role: "button" },
      { css: "Lodz Sans", names: { 1: "Lodz Sans" }, weight: 400, role: "code" },
    ],
    // A file that hides its name behind a stand-in, so that its family is
    // named by the page's CSS, with the style Itálico, decomposed in the
    // file (and read composed) and in the CSS name, then composed in both.
    [{ css: nfd("Acme Itálico"), names: { 1: "Webfont for web use only", 2: nfd("Itálico") }, weight: 400 }],
    [{ css: "Acme Itálico", names: { 1: "Webfont for web use only", 2: "Itálico" }, weight: 400 }],
  ]);
  assert.deepEqual(latin.families, [
    ["Weiß Antiqua", ["files/weiss-antiqua-700.ttf"]],
    ["Kırmızı Sans", ["files/kirmizi-sans-700.ttf"]],
    ["Łódź Øre Æsir Œuvre", ["files/lodz-ore-aesir-oeuvre-400.ttf"]],
    ["Đorđe Ðiðrik Þorn Ħamrun Ŋai", ["files/dorde-didrik-thorn-hamrun-ngai-400.ttf"]],
  ]);
  assert.deepEqual(scripts.families, [
    ["Acme", ["files/acme-700.ttf", "files/acme-700-2.ttf"]],
    ["กิน", ["files/font-700.ttf"]],
    ["Łódź Sans", ["files/lodz-sans-400.ttf"]],
    ["Lodz Sans", ["files/lodz-sans-400-2.ttf"]],
  ]);
  assert.deepEqual(s1.families, [[nfd("Acme Itálico"), ["files/acme-italico-400.ttf"]]]);
  assert.deepEqual(s6.families, [["Acme Itálico", ["files/acme-italico-400.ttf"]]]);
  for (const kit of [latin, scripts, s1, s6]) {
    const files = kit.families.flatMap(([, names]) => names);
    assert.deepEqual(kit.sources, files, "fonts.css names the files fonts.json names");
    assert.deepEqual(kit.saved, files.map((file) => file.slice("files/".length)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), "each file once in files/");
  }
});

// A font's own name is read composed, and the page's CSS may write the same
// name decomposed. 0.1.6, which read no name written decomposed, wrote a CSS
// name line in FONTS.md that looked like the family's name where the file
// wrote the name composed.
test("FONTS.md writes no CSS name line for a family whose CSS name is its name written the other way, composed or decomposed, and writes one where the names differ, where it wrote a line that looked like the family's name", () => {
  const nfd = (text) => text.normalize("NFD");
  const kits = standInKits([
    [{ css: nfd("Café"), names: { 1: "Café" }, weight: 400 }],
    [{ css: nfd("Café"), names: { 1: nfd("Café") }, weight: 400 }],
    [{ css: nfd("Café"), names: { 1: "Webfont for web use only" }, weight: 400 }],
    [{ css: "Cafe Web", names: { 1: "Café" }, weight: 400 }],
  ]);
  assert.deepEqual(
    kits.map((kit) => [kit.families.map(([name]) => name), kit.cssNames]),
    [
      [["Café"], []],
      [["Café"], []],
      [[nfd("Café")], []],
      [["Café"], ["- CSS name: Cafe Web"]],
    ],
  );
});

test("a run started in a folder that was removed before it started, with the default --out or another that is not a full path, stops before anything else and says that folder is gone and what to give as full paths, where it ended with Node's own words, ENOENT: no such file or directory, uv_cwd", { skip: noSignals }, () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-gone-"));
  try {
    // A browser that writes down that it was started.
    const started = path.join(parent, "started");
    const chrome = path.join(parent, "chrome");
    fs.writeFileSync(chrome, `#!/bin/sh\necho started >> ${shText(started)}\n`, { mode: 0o755 });
    const temp = path.join(parent, "tmp");
    fs.mkdirSync(temp);
    const full = "or give --out as a full path.";
    for (const [args, tmp, end] of [
      [[], temp, full],
      [["--out", "fonts/acme"], temp, full],
      [[], "tmp", "or give --out and TMPDIR as full paths."],
    ]) {
      // Started in a folder that another command removes first.
      const gone = path.join(parent, "gone");
      fs.mkdirSync(gone);
      const run = spawnSync("/bin/sh", ["-c", 'cd "$1" && rmdir "$1" && shift && exec "$@"', "sh", gone, process.execPath, CLI, "http://127.0.0.1:9/", ...args], { encoding: "utf8", env: { ...process.env, CHROME_PATH: chrome, TMPDIR: tmp }, timeout: 60_000 });
      assert.equal(run.status, 1, run.stderr);
      assert.equal(run.stderr, `easyfontkit: The folder the run was started in is gone, so no kit was made. Run it from a folder that is there, ${end}\n`);
      assert.equal(fs.existsSync(started), false, "the browser was not started");
      assert.equal(fs.existsSync(gone), false);
    }
    assert.deepEqual(fs.readdirSync(temp), [], "nothing was made in the temp folder");
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a run started in a folder whose path the system does not give, one past 4095 bytes or one it keeps from the run, as macOS a folder the terminal has no permission for, with the default --out or another that is not a full path, stops before anything else and says why and what to give as full paths, and so does one started in a folder that was removed; each as it takes its parameters, so a --params-once file is left as it was", { skip: noSignals }, () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-unnamed-"));
  const here = process.cwd();
  try {
    const started = path.join(parent, "started");
    const chrome = path.join(parent, "chrome");
    fs.writeFileSync(chrome, `#!/bin/sh\necho started >> ${shText(started)}\n`, { mode: 0o755 });
    const temp = path.join(parent, "tmp");
    fs.mkdirSync(temp);
    const job = path.join(parent, "job.json");
    // How the run is started, as the start of its command line.
    const refused = (why, from, before = [], node = []) => {
      for (const [out, tmp, end] of [
        [undefined, temp, "or give --out as a full path"],
        ["fonts/acme", temp, "or give --out as a full path"],
        [undefined, "tmp", "or give --out and TMPDIR as full paths"],
      ]) {
        const [program, ...args] = [...before, process.execPath, ...node, CLI];
        const options = { encoding: "utf8", env: { ...process.env, CHROME_PATH: chrome, TMPDIR: tmp }, timeout: 60_000 };
        const said = `easyfontkit: ${why}, so no kit was made. Run it from ${from}, ${end}`;
        const flags = spawnSync(program, [...args, "http://127.0.0.1:9/", ...(out ? ["--out", out] : [])], options);
        assert.equal(flags.stderr, `${said}.\n`);
        assert.equal(flags.status, 1);
        const text = JSON.stringify({ url: "http://127.0.0.1:9/", out });
        fs.writeFileSync(job, text);
        const params = spawnSync(program, [...args, "--params-once", job], options);
        assert.equal(params.stderr, `${said}, and ${job} was left as it was.\n`);
        assert.equal(params.status, 1);
        assert.equal(fs.readFileSync(job, "utf8"), text);
        // A file named from that folder is not taken, as no link on the way to
        // it can be told, whatever --out it gives.
        if (/is gone$/.test(why)) continue;
        const near = "near.json";
        fs.writeFileSync(near, JSON.stringify({ url: "http://127.0.0.1:9/", out: path.join(parent, "never") }));
        const named = spawnSync(program, [...args, "--params-once", near], options);
        assert.equal(named.stderr, "easyfontkit: --params-once near.json is not read, as the flag removes the file it takes: it is named from the folder easyfontkit runs in, which has a path the system does not give, and near.json was left as it was: give the file by a whole path, or keep it with --params\n");
        assert.equal(named.status, 2);
        assert.ok(fs.existsSync(near));
        fs.rmSync(near);
      }
      assert.equal(fs.existsSync(started), false, "the browser was not started");
      assert.deepEqual(fs.readdirSync(temp), [], "nothing was made in the temp folder");
    };
    // Removed by the shell that starts the run.
    const gone = path.join(parent, "gone");
    refused("The folder the run was started in is gone", "a folder that is there", ["/bin/sh", "-c", 'mkdir "$1" && cd "$1" && rmdir "$1" && shift && exec "$@"', "sh", gone]);
    // Made and entered one folder at a time, as no path names the last one,
    // and removed by rm, which walks down the same way: the first of 4096
    // bytes, of which the system says ENOBUFS, and one past it.
    const deep = path.join(parent, "deep");
    fs.mkdirSync(deep);
    const into = (letters) => {
      fs.mkdirSync("d".repeat(letters));
      process.chdir("d".repeat(letters));
    };
    process.chdir(deep);
    for (let rest = 4096 - Buffer.byteLength(process.cwd()); rest; ) {
      const letters = rest <= 251 ? rest - 1 : rest < 260 ? 200 : 250;
      into(letters);
      rest -= letters + 1;
    }
    const long = ["The folder the run was started in has a path longer than the system takes", "a folder nearer the root"];
    refused(...long);
    into(250);
    refused(...long);
    process.chdir(parent);
    // A system that keeps the folder's path from the run, stood in for here.
    const kept = path.join(parent, "kept.js");
    fs.writeFileSync(kept, `process.cwd = () => {
  throw Object.assign(new Error("EPERM: operation not permitted, uv_cwd"), { code: "EPERM", syscall: "uv_cwd" });
};
`);
    refused("The system does not give the path of the folder the run was started in (EPERM)", "another folder", [], ["--require", kept]);
    // With full paths the run goes on, to a browser that quits at once.
    const whole = spawnSync(process.execPath, ["--require", kept, CLI, "http://127.0.0.1:9/", "--out", path.join(parent, "out")], { encoding: "utf8", env: { ...process.env, CHROME_PATH: chrome, TMPDIR: temp }, timeout: 60_000 });
    assert.match(whole.stderr, /^easyfontkit: chrome did not start: CHROME_PATH is .*, which ended before it answered/);
    assert.equal(fs.existsSync(started), true, "the browser was started");
  } finally {
    process.chdir(here);
    spawnSync("rm", ["-rf", parent]);
  }
});

test("a run whose folder it was started in is removed while the page is read, with the default --out or another that is not a full path, says that folder is gone and leaves nothing made, where it waited for a lock no run held and said another run was saving a kit there", { skip: noSignals }, () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-gonelater-"));
  try {
    const stub = path.join(parent, "stub.js");
    fs.writeFileSync(stub, readOf(`const fs = require("fs");
  fs.rmdirSync(process.env.STARTED_IN);
  const { statSync } = fs;
  if (process.env.LINKS) Object.defineProperty(process, "platform", { value: "darwin" });
  if (process.env.LINKS) fs.statSync = (at, ...rest) => Object.assign(statSync(at, ...rest), at === "." ? { nlink: Number(process.env.LINKS) } : {});`));
    for (const [args, tmp, end, links = ""] of [
      [[], os.tmpdir(), "or give --out as a full path."],
      [["--out", "fonts/acme"], os.tmpdir(), "or give --out as a full path."],
      [[], "tmp", "or give --out and TMPDIR as full paths."],
      // macOS gives a folder that is gone the links it had.
      [[], os.tmpdir(), "or give --out as a full path.", "2"],
    ]) {
      const startedIn = path.join(parent, "start");
      fs.mkdirSync(startedIn);
      const began = Date.now();
      const run = spawnSync(process.execPath, ["-r", stub, CLI, "http://127.0.0.1:9/", ...args], { cwd: startedIn, encoding: "utf8", env: { ...process.env, STARTED_IN: startedIn, TMPDIR: tmp, LINKS: links }, timeout: 60_000 });
      assert.equal(run.status, 1, run.stderr);
      assert.ok(run.stderr.endsWith(`easyfontkit: The folder the run was started in is gone, so no kit was made. Run it from a folder that is there, ${end}\n`), run.stderr);
      assert.ok(Date.now() - began < 8_000, `the run took ${Date.now() - began} ms`);
      assert.deepEqual(fs.readdirSync(parent), ["stub.js"], "the folder made again for the kit is removed");
    }
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// Whoever may write where the kit's folder is can give it another name at any
// moment, and its name to another folder of this user's. Until 0.2.4 the kit
// then took the place of the one that folder held, once the page was read.
test("a kit goes into the folder the run looked at before it read the page and no other: one that came to that folder's name while the page was read, to the name of the folder it is to be made in or to that of the folder the run was started in stays as it was, as the folder looked at does", { skip: noSignals }, () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-other-"));
  const [project, other, away] = ["project", "other", "away"].map((name) => path.join(parent, name));
  const stub = path.join(parent, "stub.js");
  fs.writeFileSync(stub, readOf('for (const [from, to] of JSON.parse(process.env.MOVES)) require("fs").renameSync(from, to);'));
  try {
    for (const [out, moves, why] of [
      [path.join(project, "kit"), [[path.join(project, "kit"), away], [path.join(other, "kit"), path.join(project, "kit")]], CAME],
      ["kit", [[project, away], [other, project]], RUNS_IN],
      ["kit", [[project, away]], RUNS_IN],
      [path.join(project, "fonts", "new", "kit"), [[path.join(project, "fonts"), away], [path.join(other, "fonts"), path.join(project, "fonts")]], `another folder came in the place of ${path.join(project, "fonts")} while the run worked`],
    ]) {
      for (const folder of [project, other]) {
        earlierKitIn(path.join(folder, "kit"));
        fs.mkdirSync(path.join(folder, "fonts"));
      }
      const kits = () => Object.fromEntries([project, other, away].map((folder) => [folder, snapshot(folder, { folderTimes: false })]));
      const was = kits();
      const run = spawnSync(process.execPath, ["-r", stub, CLI, "http://127.0.0.1:9/", "--out", out], { cwd: project, encoding: "utf8", env: { ...process.env, MOVES: JSON.stringify(moves) }, timeout: 60_000 });
      // A folder that only has another name now is not told from one that is gone on macOS (kit.js startGone).
      const gone = process.platform === "darwin" && moves.length === 1;
      assert.equal(run.stderr.trimEnd().split("\n").at(-1), gone ? "easyfontkit: The folder the run was started in is gone, so no kit was made. Run it from a folder that is there, or give --out as a full path." : `easyfontkit: No kit can be saved in ${out}: ${why}. ${AGAIN}`);
      assert.equal(run.status, 1);
      // Moved back, each folder is what it was.
      for (const [from, to] of [...moves].reverse()) fs.renameSync(to, from);
      assert.deepEqual(kits(), was, out);
      for (const folder of [project, other]) fs.rmSync(folder, { recursive: true });
    }
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a save looks at the way to its folder before each step there: another folder that comes to its name, or to that of the folder the run was started in, while the run waits for a lock, right before it holds the folder, once it has its lock, or while it writes the new kit beside the earlier one, stays as it was, and so does the folder looked at", { skip: process.platform === "win32" && "Windows moves no folder that is held open" }, async (t) => {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-another-")));
  const [project, other, away] = ["project", "other", "away"].map((name) => path.join(parent, name));
  const startedIn = process.cwd();
  const { lstatSync, openSync } = fs;
  // The run whose lock this one waits for.
  const going = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { stdio: "ignore" });
  t.after(() => {
    process.chdir(startedIn);
    fs.openSync = openSync;
    going.kill();
    fs.rmSync(parent, { recursive: true, force: true });
  });
  for (const [out, from, to, why, byName] of [
    [path.join(project, "kit"), path.join(project, "kit"), path.join(other, "kit"), CAME],
    ["kit", project, other, RUNS_IN],
    ["kit", project, other, RUNS_IN, true],
  ]) {
    // As on macOS, where a folder held open is reached by its name alone.
    const { mock } = byName ? t.mock.method(fs, "lstatSync", (at, ...rest) => lstatSync(String(at).startsWith("/proc/self/fd/") ? "/nowhere" : at, ...rest)) : {};
    for (const step of ["waits", "holds", "locks", "writes"]) {
      for (const folder of [project, other]) earlierKitIn(path.join(folder, "kit"));
      process.chdir(project);
      // In the other folder a lock whose run was killed, and that run's part
      // folder, which are not this run's to clear there.
      const killed = spawnSync(process.execPath, ["-e", ""]).pid;
      const part = `.easyfontkit-part-${killed}-0000000d`;
      fs.mkdirSync(path.join(other, "kit", part));
      fs.writeFileSync(path.join(other, "kit", part, "part.txt"), part);
      fs.writeFileSync(path.join(other, "kit", part, "moves.json"), "[]");
      const locks = [project, other].map((folder) => path.join(folder, "kit", ".easyfontkit-lock"));
      if (step === "waits") locks.forEach((at, n) => fs.writeFileSync(at, String(n ? killed : going.pid)));
      const seen = (folder) => snapshot(folder, { folderTimes: false });
      const was = [project, other].map(seen);
      const swap = () => {
        fs.renameSync(from, away);
        fs.renameSync(to, from);
      };
      // The first open of the folder is links.js's, as the save begins, and the
      // second holds it for the run's own steps, its lock first.
      let opens = 0;
      if (step === "holds" || step === "locks") {
        fs.openSync = (file, ...rest) => {
          const folder = path.resolve(project, String(file)) === path.resolve(project, out);
          if (step === "holds" ? !folder || ++opens < 2 : path.basename(String(file)) !== ".easyfontkit-lock") return openSync(file, ...rest);
          fs.openSync = openSync;
          if (step === "holds") swap();
          const fd = openSync(file, ...rest);
          if (step === "locks") swap();
          return fd;
        };
      }
      const saving = saveKit(out, (part) => {
        newKitIn(part, ["inter-700.woff2"]);
        if (step === "writes") swap();
      });
      if (step === "waits") {
        await sleep(200);
        swap();
      }
      await assert.rejects(saving, { message: `No kit can be saved in ${out}: ${why}. ${AGAIN}` }, step);
      fs.openSync = openSync;
      fs.renameSync(from, to);
      fs.renameSync(away, from);
      // What the run had put in the folder that was moved away, its lock and its
      // part folder, stays there until the next run clears it.
      const own = (line) => step !== "waits" && line.startsWith("kit/.easyfontkit-");
      assert.deepEqual([seen(project).filter((line) => !own(line)), seen(other)], was, `${out} ${step}`);
      if (step !== "waits") {
        await saveKit(path.join(project, "kit"), (part) => newKitIn(part, ["inter-700.woff2"]));
        assert.deepEqual(fs.readdirSync(path.join(project, "kit")).sort(), ["FONTS.md", "files", "fonts.css", "fonts.json"]);
      }
      process.chdir(startedIn);
      for (const folder of [project, other]) fs.rmSync(folder, { recursive: true });
    }
    if (mock) mock.restore();
  }
  // A kit in a start folder that was moved is read where it is by now.
  fs.mkdirSync(project);
  process.chdir(project);
  const asked = path.resolve("kit");
  earlierKitIn(asked);
  fs.renameSync(project, away);
  assert.deepEqual([fs.existsSync(asked), earlierKit("kit")], [false, { files: ["acme-400.woff2"] }]);
  process.chdir(startedIn);
  fs.rmSync(away, { recursive: true });
  // A folder the run made is the one it looks for from then on.
  const [dir, mine] = [path.join(project, "kit"), path.join(other, "kit")];
  fs.mkdirSync(project);
  earlierKitIn(mine);
  const was = snapshot(other, { folderTimes: false });
  const { mkdirSync } = fs;
  t.after(() => (fs.mkdirSync = mkdirSync));
  fs.mkdirSync = (at, ...rest) => {
    const made = mkdirSync(at, ...rest);
    fs.mkdirSync = mkdirSync;
    fs.writeFileSync(path.join(dir, ".easyfontkit-lock"), String(going.pid));
    return made;
  };
  const saving = saveKit(dir, (part) => newKitIn(part, ["inter-700.woff2"]));
  await sleep(200);
  fs.renameSync(dir, away);
  fs.renameSync(mine, dir);
  await assert.rejects(saving, { message: `No kit can be saved in ${dir}: ${CAME}. ${AGAIN}` });
  fs.renameSync(dir, mine);
  assert.deepEqual(snapshot(other, { folderTimes: false }), was);
});

test("a read of the page that lost a style sheet with one of the five errors a connection closed under it gives makes no kit and names the sheet with its error, and one that lost a sheet with another error, or did not scroll the page to its end, makes the kit with notes that say so, where such a run named what the page gave without a word", () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-lostsheet-"));
  try {
    // Loaded before the CLI: a browser and a page that stand in for real
    // ones, and a read of the page that gives body text in Arial with what
    // STAND_IN holds.
    const stub = path.join(parent, "stub.js");
    const lib = path.resolve(__dirname, "../skills/easyfontkit/scripts/lib");
    fs.writeFileSync(
      stub,
      `const chrome = require(${JSON.stringify(path.join(lib, "chrome.js"))});
const scan = require(${JSON.stringify(path.join(lib, "scan.js"))});
chrome.launch = async () => ({ name: "chrome", sandboxed: false, proxy: { refused: [] }, close: async () => {} });
chrome.openPage = async () => ({ crashing: null, crashed: null, lost: null, close() {} });
scan.scanPage = async () => {
  const face = { familyName: "Liberation Sans", postScriptName: "", custom: false, glyphs: 40, italicGlyphs: 0, weights: { 400: 40 }, stacks: { "Arial, sans-serif": 40 }, nodes: [] };
  return { pageUrl: "http://127.0.0.1:9/", first: "", answer: { status: 200, url: "http://127.0.0.1:9/" }, failed: null, left: "", stalled: null, title: "", challenge: "", roles: { body: [face] }, cut: [], files: [], skipped: [], refusedRead: [], unread: [], rules: [], faces: [], loaded: [], asked: [], labels: new Map(), tried: [], ...JSON.parse(process.env.STAND_IN) };
};
`,
    );
    const read = (name, scan) => {
      const dir = path.join(parent, name);
      const run = spawnSync(process.execPath, ["-r", stub, CLI, "http://127.0.0.1:9/", "--out", dir, "--json"], { encoding: "utf8", env: { ...process.env, STAND_IN: JSON.stringify(scan) }, timeout: 60_000 });
      return { ...run, dir };
    };
    const sheet = "http://127.0.0.1:9/site.css";
    for (const error of ["net::ERR_CONNECTION_CLOSED", "net::ERR_SOCKET_NOT_CONNECTED", "net::ERR_CERT_VERIFIER_CHANGED", "net::ERR_NETWORK_CHANGED", "net::ERR_CONNECTION_ABORTED"]) {
      const closed = read("closed", { stalled: { sheet, error } });
      const message = `http://127.0.0.1:9/ lost its style sheet ${sheet} while it was read (${error}), so no kit was made: read without it, the page may not draw the fonts it asks for. Try again, or check the page in a normal browser.`;
      assert.equal(closed.status, 1, closed.stderr);
      assert.deepEqual(JSON.parse(closed.stdout), { ok: false, error: message });
      assert.equal(closed.stderr, `easyfontkit: ${message}\n`);
      assert.equal(fs.existsSync(closed.dir), false, "nothing was written");
    }
    // The other way a page stays without what it asks for keeps its words.
    const blank = read("blank", { stalled: { sheet } });
    assert.equal(JSON.parse(blank.stdout).error, `http://127.0.0.1:9/ stayed blank: it waits for its style sheet ${sheet}, which did not come, so no kit was made. Try again later, or check the page in a normal browser.`);
    const notes = [
      `The style sheet ${sheet} did not load while the page was read (net::ERR_EMPTY_RESPONSE): fonts it asks for may be missing from the kit.`,
      "The run's time ran short before the page was scrolled to its end (read down to 14,580 of 18,164 pixels): fonts used only further down may be missing from the kit. Give it more time with --timeout.",
    ];
    const noted = read("noted", { lost: [{ sheet, error: "net::ERR_EMPTY_RESPONSE" }], walked: { stopped: "time", down: 14_580, height: 18_164 } });
    assert.equal(noted.status, 0, noted.stderr);
    assert.deepEqual(JSON.parse(noted.stdout).notes, notes);
    // FONTS.md sets each note in as Markdown, its addresses in angle
    // brackets (lib/text.js mdLine).
    assert.ok(fs.readFileSync(path.join(noted.dir, "FONTS.md"), "utf8").includes(`## Notes\n\n${notes.map((note) => `- ${mdLine(note)}`).join("\n")}`));
    const tall = read("tall", { lost: [], walked: { stopped: "screens", down: 29_700, height: 61_000 } });
    assert.deepEqual(JSON.parse(tall.stdout).notes, ["The run scrolls at most 40 screens, which took it 29,700 of the page's 61,000 pixels down: fonts used only further down may be missing from the kit."]);
    // Read to its end with nothing lost, or with neither said, as 0.1.6's
    // scan said neither: no note.
    for (const [name, scan] of [["whole", { lost: [], walked: { stopped: "", down: 5_000, height: 5_000 } }], ["older", {}]]) {
      const plain = read(name, scan);
      assert.equal(plain.status, 0, plain.stderr);
      assert.deepEqual(JSON.parse(plain.stdout).notes, [], name);
    }
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("the CLI explains itself and refuses a missing address", () => {
  const help = spawnSync(process.execPath, [CLI, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage: easyfontkit <url>/);
  const version = spawnSync(process.execPath, [CLI, "-v"], { encoding: "utf8" });
  assert.equal(version.stdout.trim(), require("../package.json").version);
  const none = spawnSync(process.execPath, [CLI], { encoding: "utf8" });
  assert.equal(none.status, 2);
  assert.match(none.stderr, /Give one website address/);
  const slow = spawnSync(process.execPath, [CLI, "acme.com", "--timeout", "5"], { encoding: "utf8" });
  assert.equal(slow.status, 2);
  assert.match(slow.stderr, /--timeout takes 30 to 600 seconds/);
});

test("the summary's Files line says how many of the page's font files were not read when none is in the kit, which the notes name, where it said none was loaded", () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-summary-"));
  try {
    // The kit of a page whose one font file is larger than a run reads of
    // one, given by a stand-in for makeFontKit, loaded before the CLI.
    const kit = {
      version: 1,
      url: "https://acme.example/",
      roles: { heading: { key: "acme", family: "Acme Display", weights: [700] } },
      families: [{ key: "acme", name: "Acme Display", system: false, license: { status: "unknown" }, free: [{ family: "Inter" }], files: [] }],
      notes: ["The font file https://acme.example/acme.ttf was not read, as it is larger than the 64 MB easyfontkit reads of one font file."],
    };
    const stub = path.join(parent, "stub.js");
    const lib = path.resolve(__dirname, "../skills/easyfontkit/scripts/lib/kit.js");
    fs.writeFileSync(stub, `require.cache[${JSON.stringify(lib)}] = { id: ${JSON.stringify(lib)}, filename: ${JSON.stringify(lib)}, loaded: true, children: [], exports: { stopRuns: () => [], makeFontKit: async () => ({ dir: "kit", kit: ${JSON.stringify(kit)}, unread: 1 }) } };\n`);
    const cli = spawnSync(process.execPath, ["-r", stub, CLI, "acme.example"], { encoding: "utf8" });
    assert.equal(cli.status, 0, cli.stderr);
    assert.match(cli.stdout, /^ {2}Files {5}1 not read \(see the notes\)$/m);
    assert.match(cli.stdout, /^ {2}Note {6}The font file https:\/\/acme\.example\/acme\.ttf was not read/m);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a page's fonts: each role's face, every file saved as served, each license, the free matches", { skip: noBrowser }, async () => {
  const { server, origin } = await serve(PAGE);
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-out-"));
  const dir = path.join(parent, "kit");
  try {
    const { kit } = await makeFontKit(origin, { dir, timeLimit: 90_000 });
    assert.equal(kit.roles.heading.family, "Acme Display");
    assert.deepEqual(kit.roles.heading.weights, [700]);
    assert.deepEqual(kit.roles.heading.also, ["Secret Grotesk"]);
    assert.equal(kit.roles.body.family, "Inter");
    assert.equal(kit.roles.button.family, "Inter");
    assert.equal(kit.roles.code.family, "System monospace font");
    const family = Object.fromEntries(kit.families.map((f) => [f.name, f]));

    // Commercial by its own words, saved all the same, matched on its
    // proportions.
    const acme = family["Acme Display"];
    assert.equal(acme.license.status, "commercial");
    assert.equal(acme.license.maker, "Acme Type");
    assert.match(acme.license.basis, /Webfont sold by Acme Type/);
    assert.equal(acme.license.url, "https://acme.example/license");
    assert.equal(acme.files[0].file, "files/acme-display-400.ttf");
    assert.ok(fs.readFileSync(path.join(dir, acme.files[0].file)).equals(ACME), "saved byte for byte");
    assert.equal(acme.free.length, 3);
    assert.match(acme.free[0].basis, /^close in proportions/);

    // Open by its own words; known by the file's name, not the CSS one.
    const inter = family.Inter;
    assert.equal(inter.license.status, "open");
    assert.deepEqual(inter.cssNames, ["Body Sans"]);
    assert.equal(inter.files[0].file, "files/inter-400.woff2");
    assert.equal(inter.files[0].unicodeRange, "U+0000-00FF");
    assert.ok(fs.readFileSync(path.join(dir, "files/inter-400.woff2")).equals(fixture("inter-latin-400.woff2")));
    assert.deepEqual(inter.free, []);

    // A file that hides its names is named by the CSS that loads it.
    const secret = family["Secret Grotesk"];
    assert.equal(secret.license.status, "commercial");
    assert.equal(secret.license.maker, "Secret Foundry");
    assert.equal(secret.files[0].file, "files/secret-grotesk-400.ttf");

    // The visitor's own font: no file, the stack, a hand-picked match.
    const mono = family["System monospace font"];
    assert.equal(mono.system, true);
    assert.equal(mono.license.status, "system");
    assert.ok(mono.drawnWith, "says what this machine drew it with");
    assert.deepEqual(mono.free.map((f) => f.family), ["JetBrains Mono", "IBM Plex Mono"]);

    const md = fs.readFileSync(path.join(dir, "FONTS.md"), "utf8");
    assert.match(md, /^# Fonts of 127\.0\.0\.1/);
    assert.match(md, /\| Headings \| Acme Display, also Secret Grotesk \| 700 \| Commercial \| [A-Z][^|]+ \|/);
    assert.match(md, /\| Body text \| Inter \| 400 \| Open \| itself \|/);
    assert.match(md, /\| Code \| System monospace font \| 400 \| System font \| JetBrains Mono \|/);
    assert.match(md, /The file says "Webfont sold by Acme Type, for use of the licensee only\."/);
    const css = fs.readFileSync(path.join(dir, "fonts.css"), "utf8");
    assert.match(css, /^\/\* Fonts of 127\.0\.0\.1, read from [^\n]+\n {3}Each saved font file has a @font-face rule below, under its family's\n {3}name\. /);
    assert.match(css, /@font-face \{\n {2}font-family: "Inter";\n {2}src: url\("files\/inter-400\.woff2"\) format\("woff2"\);\n {2}font-weight: 400;\n {2}font-style: normal;\n {2}unicode-range: U\+0000-00FF;/);
    // Inter is the closest free font of the heading's, in its weight alone:
    // the body's, the site's own, comes from its saved file.
    assert.match(css, /family=Inter:wght@700&/);
    assert.match(css, /src: url\("files\/acme-display-400\.ttf"\) format\("truetype"\);/);
    assert.match(css, /--font-body: "Inter", "Helvetica Neue", "Arial", sans-serif;/);
    assert.match(css, /--font-body-free: "Inter", sans-serif;/);
    assert.match(css, /--font-heading-free: "[^"]+", sans-serif;/);
    assert.match(css, /--font-code: ui-monospace, "SF Mono", monospace;/);
    assert.match(css, /--font-code-free: "JetBrains Mono", monospace;/);
    assert.match(css, /@import url\("https:\/\/fonts\.googleapis\.com\/css2\?family=[^"]*JetBrains\+Mono:wght@400[^"]*&display=swap"\);/);

    // The CLI, into the same folder: the earlier kit is replaced, and with
    // --no-files nothing is saved.
    const cli = await run([origin, "--out", dir, "--json", "--no-files"]);
    assert.equal(cli.status, 0, cli.stderr);
    assert.ok(cli.lingered < 10_000, `the process ended ${cli.lingered} ms after printing the kit`);
    const json = JSON.parse(cli.stdout);
    assert.equal(json.roles.body.family, "Inter");
    assert.equal(json.families.find((f) => f.name === "Inter").files[0].file, "");
    assert.deepEqual(fs.readdirSync(dir).sort(), ["FONTS.md", "fonts.css", "fonts.json"]);
    // fonts.css then says it has no @font-face rule, and loads the site's
    // own open font from Google Fonts, so its -free variable still names a
    // font that loads, as every other -free variable does.
    const bare = fs.readFileSync(path.join(dir, "fonts.css"), "utf8");
    assert.match(bare, /^\/\* Fonts of 127\.0\.0\.1, read from [^\n]+\n {3}The font files were read but not saved, so no @font-face rule follows\.\n/);
    assert.doesNotMatch(bare, /@font-face \{/);
    assert.match(bare, /@import url\("https:\/\/fonts\.googleapis\.com\/css2\?family=Inter:wght@400;700&[^"]*display=swap"\);/);
    assert.match(bare, /--font-body-free: "Inter", sans-serif;/);
    assert.match(fs.readFileSync(path.join(dir, "FONTS.md"), "utf8"), /\nfonts\.css sets a variable per role\. The font files were not saved, so it declares none of them:\n/);

    // Files of the user's own in the files folder stay theirs, also one
    // under the name a new font file would take, written in other case, as
    // a macOS or Windows disk holds the two as one.
    fs.mkdirSync(path.join(dir, "files"));
    fs.writeFileSync(path.join(dir, "files", "Inter-400.woff2"), "mine");
    fs.writeFileSync(path.join(dir, "files", "notes.txt"), "mine");
    const again = await makeFontKit(origin, { dir, timeLimit: 90_000 });
    assert.equal(again.kit.families.find((f) => f.name === "Inter").files[0].file, "files/inter-400-2.woff2");
    assert.ok(fs.readFileSync(path.join(dir, "files", "inter-400-2.woff2")).equals(fixture("inter-latin-400.woff2")));
    assert.equal(fs.readFileSync(path.join(dir, "files", "Inter-400.woff2"), "utf8"), "mine");
    assert.equal(fs.readFileSync(path.join(dir, "files", "notes.txt"), "utf8"), "mine");
    assert.deepEqual(fs.readdirSync(dir).sort(), ["FONTS.md", "files", "fonts.css", "fonts.json"]);
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a run whose progress lines nobody reads any more still makes its kit", { skip: noBrowser }, async () => {
  const { server, origin } = await serve(PAGE);
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-deaf-"));
  const dir = path.join(parent, "kit");
  try {
    const child = spawn(process.execPath, [CLI, origin, "--out", dir], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    const ended = new Promise((resolve) => child.on("close", (code, signal) => resolve({ code, signal })));
    // Gone once the run has said it opens the page, as a reader that stops
    // after the first line.
    await new Promise((resolve) => child.stderr.once("data", resolve));
    child.stderr.destroy();
    assert.deepEqual(await ended, { code: 0, signal: null });
    assert.match(stdout, /^Saved the fonts of 127\.0\.0\.1 to /);
    assert.deepEqual(fs.readdirSync(dir).sort(), ["FONTS.md", "files", "fonts.css", "fonts.json"]);
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// fonts.css as a style sheet reads it: its comments, and the rules outside
// them.
function cssParts(css) {
  const comments = css.match(/\/\*[\s\S]*?\*\//g) || [];
  return { comments, rules: css.replace(/\/\*[\s\S]*?\*\//g, "") };
}

// What a browser prints is read only when it ended before it answered: a
// wrapper whose first words are a warning, with no #! line, starts the
// browser all the same, as the system runs it with /bin/sh.
test("a wrapper in the browser's place that prints a warning first, and one with no #! line, still start the browser and make the kit", { skip: noBrowser || noSignals }, async () => {
  const { server, origin } = await serve(PAGE);
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-wrapper-"));
  const chrome = findChrome();
  try {
    for (const [name, text] of [
      ["warns", `#!/bin/sh\necho "warning: this wrapper is old" >&2\nexec ${shText(chrome)} "$@"\n`],
      // macOS starts none.
      ...(process.platform === "linux" ? [["bare", `exec ${shText(chrome)} "$@"\n`]] : []),
    ]) {
      const wrapper = path.join(parent, name);
      fs.writeFileSync(wrapper, text, { mode: 0o755 });
      const dir = path.join(parent, `kit-${name}`);
      const cli = await run([origin, "--out", dir], { ...process.env, CHROME_PATH: wrapper });
      assert.equal(cli.status, 0, `${name}: ${cli.stderr}`);
      assert.deepEqual(fs.readdirSync(dir).sort(), ["FONTS.md", "files", "fonts.css", "fonts.json"], name);
    }
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// A server of the test's own that answers with PAGE's routes, and keeps
// the host and path of each request (asked) and how many connections began
// with a TLS handshake, whose first byte is 22 (tls), as a try of https
// does. Others are answered with handle(req, res) when it gives true.
async function plainSite(t, handle = () => false) {
  const asked = [];
  let tls = 0;
  const server = http.createServer((req, res) => {
    asked.push(`${req.headers.host}${req.url}`);
    if (handle(req, res)) return;
    const route = PAGE[req.url.split("?")[0]];
    if (!route) return void res.writeHead(404, { "content-type": "text/plain" }).end("not found");
    res.writeHead(200, { "content-type": route.type }).end(route.body);
  });
  server.on("connection", (socket) => socket.once("data", (chunk) => chunk[0] === 22 && tls++));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { port: server.address().port, asked, tls: () => tls };
}

// Chrome by itself tries an http address of a name under a public suffix
// over https first, and Chrome 156 and 157 turn their HTTPS-First mode on by
// themselves, which then shows its warning in place of a site that serves
// plain http only: a run on such a site stopped with "http://... led to
// https://..., which could not be opened (net::ERR_BLOCKED_BY_CLIENT)". The
// run turns both off, so the address is asked for over http as it is
// written. The site here is the test's own server, which speaks plain http
// alone, at a name that leads to it on port 80 and on port 443 (web.js), so
// a try of https would reach it, and is counted. The wrapper in the
// browser's place turns HTTPS-First's own turn-on on, as Chrome 155 leaves
// it off, so the test holds on each: the run's --disable-features still
// leaves it off, as Chrome takes a feature that both switches name as off.
test("a site that serves plain http only, at a name Chrome by itself tries over https first, is read at its http address with no try of https, also with HTTPS-First's own turn-on on, as Chrome 156 and 157 have it", { skip: noBrowser || noSignals, timeout: 120_000 }, async (t) => {
  const site = await plainSite(t);
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-http-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const wrapper = path.join(parent, "chrome");
  fs.writeFileSync(wrapper, `#!/bin/sh\nexec ${shText(findChrome())} --enable-features=HttpsFirstBalancedModeAutoEnable "$@"\n`, { mode: 0o755 });
  const dir = path.join(parent, "kit");
  const cli = await run(["http://fonts.example.com/", "--out", dir, "--json"], { ...process.env, CHROME_PATH: wrapper, ...webEnv({ "fonts.example.com:80": site.port, "fonts.example.com:443": site.port }) });
  assert.equal(cli.status, 0, cli.stderr);
  const kit = JSON.parse(cli.stdout);
  assert.equal(kit.url, "http://fonts.example.com/");
  assert.deepEqual([kit.roles.heading.family, kit.roles.body.family], ["Acme Display", "Inter"]);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["FONTS.md", "files", "fonts.css", "fonts.json"]);
  assert.equal(site.tls(), 0, "the browser tried no https");
  assert.ok(site.asked.includes("fonts.example.com/") && site.asked.includes("fonts.example.com/fonts/inter.woff2"), site.asked.join(" "));
});

// Chrome closes the connections of a browser that has just started when its
// certificate verifier is built anew, and a page asked for at that moment
// is not opened: a run stopped with "Could not open ...:
// net::ERR_CONNECTION_CLOSED". The run asks for such a page once more (see
// navigate in chrome.js). The first GET of the page here is answered with a
// redirect to an https address of a server that ends every connection as it
// begins, which the browser tells in those words, and every later GET with
// the page. The run that asked for the page twice gives what a run gives
// that got it at once: the two kits differ in nothing but their time,
// which FONTS.md and fonts.css carry as its day, and neither says a word
// of a try that failed. The page is PAGE whole, with its two families that
// both draw headings: they stand in a kit by how much of the headings each
// draws, whichever of their files came first (see buildFamilies).
test("a page whose connection is closed under the first try is asked for once more, and the run reads it and gives what a run gives that got the page at once", { skip: noBrowser, timeout: 120_000 }, async (t) => {
  let ended = 0;
  const closing = net.createServer((socket) => {
    ended++;
    socket.on("error", () => {});
    socket.on("data", () => {});
    socket.end();
  });
  await new Promise((resolve) => closing.listen(0, "127.0.0.1", resolve));
  t.after(() => closing.close());
  let first = true;
  const site = await plainSite(t, (req, res) => {
    if (req.url !== "/") return false;
    if (first) res.writeHead(302, { location: "https://closing.test/" }).end();
    else res.writeHead(200, { "content-type": "text/html" }).end(PAGE["/"].body);
    first = false;
    return true;
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-again-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const address = `http://127.0.0.1:${site.port}/`;
  const pages = () => site.asked.filter((one) => one === `127.0.0.1:${site.port}/`).length;
  const read = async (name) => {
    const dir = path.join(parent, name);
    const cli = await run([address, "--out", dir, "--json"], { ...process.env, ...webEnv({ "closing.test:443": closing.address().port }) });
    assert.equal(cli.status, 0, cli.stderr);
    const kit = JSON.parse(cli.stdout);
    const day = kit.capturedAt.slice(0, 10);
    const written = ["FONTS.md", "fonts.css"].map((file) => fs.readFileSync(path.join(dir, file), "utf8"));
    for (const text of [cli.stdout, cli.stderr, ...written]) assert.doesNotMatch(text, /net::|ERR_/, "nothing of a try that failed");
    return { kit: { ...kit, capturedAt: "" }, stderr: cli.stderr, written: written.map((text) => text.replaceAll(day, "the day")), files: fs.readdirSync(path.join(dir, "files")).sort() };
  };
  const again = await read("again");
  assert.ok(ended > 0, "the first try was led to the server that ends every connection");
  assert.equal(pages(), 2, `the page was asked for twice: ${site.asked.join(" ")}`);
  const atOnce = await read("at-once");
  assert.equal(pages(), 3, `the page was asked for once: ${site.asked.join(" ")}`);
  assert.equal(again.kit.url, address);
  assert.deepEqual([again.kit.roles.heading.family, again.kit.roles.body.family], ["Acme Display", "Inter"]);
  assert.ok(again.files.length > 0, "the page's font files were saved");
  assert.deepEqual(again, atOnce);
});

// The UDP sockets on mDNS's port, 5353, that this process and the processes
// it started hold, as the browser's are for a run made in this process, each
// as its local address in /proc/net/udp or udp6: Linux alone tells them so,
// and elsewhere this gives none. A process that ends while it is looked at,
// or one that may not be read, as a sandboxed helper of the browser, is
// passed over: the browser's network service, which holds such sockets, may
// be read.
function mdnsSockets() {
  if (process.platform !== "linux") return [];
  const parents = new Map();
  for (const name of fs.readdirSync("/proc").filter((one) => /^\d+$/.test(one))) {
    try {
      const stat = fs.readFileSync(`/proc/${name}/stat`, "utf8");
      parents.set(Number(name), Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]));
    } catch {
      // Gone already.
    }
  }
  const ours = new Set([process.pid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [pid, parent] of parents) {
      if (!ours.has(pid) && ours.has(parent)) {
        ours.add(pid);
        grew = true;
      }
    }
  }
  const sockets = new Set();
  for (const pid of ours) {
    let fds = [];
    try {
      fds = fs.readdirSync(`/proc/${pid}/fd`);
    } catch {
      continue;
    }
    for (const fd of fds) {
      try {
        const inode = /^socket:\[(\d+)\]$/.exec(fs.readlinkSync(`/proc/${pid}/fd/${fd}`));
        if (inode) sockets.add(inode[1]);
      } catch {
        // Closed meanwhile.
      }
    }
  }
  const found = [];
  for (const table of ["/proc/net/udp", "/proc/net/udp6"]) {
    let rows = [];
    try {
      rows = fs.readFileSync(table, "utf8").trim().split("\n").slice(1);
    } catch {
      continue;
    }
    for (const row of rows) {
      const [, local, , , , , , , , inode] = row.trim().split(/\s+/);
      if (local && local.endsWith(":14E9") && sockets.has(inode)) found.push(`${local} in ${table}`);
    }
  }
  return found;
}

// With Chrome's default, a page that made an RTCPeerConnection had the
// browser send STUN requests to any address and port the page named, a UDP
// port of this machine too, from sockets bound to no address. WebRTC sends
// UDP only through a proxy that carries UDP; with no proxy and behind an
// HTTP proxy the browser was seen to send none (Chrome 155), so such a page,
// read here with no proxy, sends nothing to the STUN server it names on
// 127.0.0.1. Nor does the browser
// bind a socket on mDNS's port, 5353, for WebRTC's names of this machine's
// own addresses, as it did with WebRtcHideLocalIpsWithMdns, which joined
// mDNS's group on every network of the machine: its sockets are looked at
// on Linux as the page's connection says it has looked for every address it
// could use, by asking for /gathered, so the run read the page after that.
test("a page's WebRTC sends no UDP: a connection the page makes with a STUN server on a UDP port of this machine sends nothing there, and the browser binds no socket on mDNS's port for it", { skip: noBrowser, timeout: 120_000 }, async (t) => {
  const stun = dgram.createSocket("udp4");
  const got = [];
  stun.on("message", (message, from) => got.push(`${message.length} bytes from ${from.address}:${from.port}`));
  await new Promise((resolve) => stun.bind(0, "127.0.0.1", resolve));
  t.after(() => stun.close());
  const call = `<script>
    const call = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:${stun.address().port}" }] });
    call.createDataChannel("fonts");
    call.addEventListener("icegatheringstatechange", () => call.iceGatheringState === "complete" && fetch("/gathered"));
    call.createOffer().then((offer) => call.setLocalDescription(offer));
  </script>`;
  const bound = [];
  const site = await plainSite(t, (req, res) => {
    if (req.url === "/gathered") {
      bound.push(...mdnsSockets());
      res.writeHead(204).end();
    } else if (req.url === "/call") res.writeHead(200, { "content-type": "text/html" }).end(PAGE["/"].body.replace("</body>", `${call}</body>`));
    else return false;
    return true;
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-webrtc-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const { kit } = await makeFontKit(`http://127.0.0.1:${site.port}/call`, { dir: path.join(parent, "kit"), timeLimit: 90_000 });
  assert.equal(kit.roles.heading.family, "Acme Display");
  await sleep(500);
  assert.deepEqual(got, [], "nothing reached the STUN server");
  assert.ok(site.asked.some((one) => one.endsWith("/gathered")), `the page's connection looked for its addresses: ${site.asked.join(" ")}`);
  assert.deepEqual(bound, [], "no socket on mDNS's port");
});

// A Chrome that has just started asks Google's servers for much by itself:
// the time, its variations seed, the accounts signed in, what the fields of
// a form on the page are, and ten seconds later its models. Each of those
// requests is off or ends inside the browser (see launch in chrome.js).
// What left the browser is read here from Chrome's own log of its network,
// which a wrapper in the browser's place has it write. The page is the
// test's own, with a form to fill in and fonts of its own, and the browser
// is kept for 13 seconds and then closed as a run closes it. A browser that
// was killed leaves the log's list of events open, and it is closed here.
// The log may hold no name looked up, by Chrome's own DNS client or by any
// resolver, no connection but to the kit's proxy, no UDP sent, no QUIC
// session, and, but for the kit's check that the browser's requests go
// through that proxy (chrome.js throughProxy) and the icon of the check's
// addresses, which the proxy answers itself, no request to another address
// that got further than the browser itself, where it ends as a request to
// the port Chrome sends nothing to (net::ERR_UNSAFE_PORT at
// http://127.0.0.1:9/, where the kit sends Google's accounts and the like)
// or to update.googleapis.com, whose name fails in the browser's own lookup
// (net::ERR_NAME_NOT_RESOLVED). UDP_CONNECT alone
// is allowed: Chrome looks whether the machine has a route over IPv6 with a
// UDP socket it sends nothing through. A Chrome that brings a new request
// of its own fails this test, and the message names the address, the
// browser and its version, as the log gives them, and where UDP went. A
// request still under way as the browser closes is told as cancelled, as
// Chrome 155 logged CANCELLED for it and ended it with no error, not as
// answered.
// A type of event the log does not know would be read as none at all, so
// each one read must be in the log's list of types.
test("the browser of a run asks the network for the page, what the page loads and the site's icon, and for nothing else of its own: it looks up no name, connects to the kit's proxy alone, sends no UDP, starts no QUIC session, and its own requests end inside it", { skip: noBrowser || noSignals, timeout: 120_000 }, async (t) => {
  const form = `<form action="/sign-up" method="post"><label>Name <input name="name" autocomplete="name"></label><label>Email <input type="email" name="email" autocomplete="email"></label><label>Address <input name="address" autocomplete="street-address"></label><button>Sign up</button></form>`;
  const site = await plainSite(t, (req, res) => {
    if (req.url !== "/form") return false;
    res.writeHead(200, { "content-type": "text/html" }).end(PAGE["/"].body.replace("</body>", `${form}</body>`));
    return true;
  });
  const origin = `http://127.0.0.1:${site.port}/`;
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-netlog-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const log = path.join(parent, "net.json");
  const wrapper = path.join(parent, "chrome");
  fs.writeFileSync(wrapper, `#!/bin/sh\nexec ${shText(findChrome())} ${shText(`--log-net-log=${log}`)} "$@"\n`, { mode: 0o755 });
  const saved = process.env.CHROME_PATH;
  process.env.CHROME_PATH = wrapper;
  let chrome;
  try {
    setTimeLimit(60_000);
    chrome = await launch({ width: 800, height: 600 }, { rule: ruleFor(origin) });
    const cdp = await openPage(chrome, { width: 800, height: 600 });
    await navigate(cdp, `${origin}form`);
    await sleep(13_000);
    cdp.close();
  } finally {
    if (chrome) await chrome.close();
    if (saved === undefined) delete process.env.CHROME_PATH;
    else process.env.CHROME_PATH = saved;
    setTimeLimit(120_000);
  }
  assert.ok(site.asked.includes(`127.0.0.1:${site.port}/form`) && site.asked.includes(`127.0.0.1:${site.port}/fonts/inter.woff2`), `the page and its font were asked for: ${site.asked.join(" ")}`);
  let text = fs.readFileSync(log, "utf8");
  let cut = false;
  try {
    JSON.parse(text);
  } catch {
    cut = true;
    text = `${text.trimEnd().replace(/,$/, "")}]}`;
  }
  const { constants, events } = JSON.parse(text);
  const type = Object.fromEntries(Object.entries(constants.logEventTypes).map(([name, number]) => [number, name]));
  const error = Object.fromEntries(Object.entries(constants.netError).map(([name, number]) => [number, name]));
  const of = (name) => {
    assert.ok(name in constants.logEventTypes, `Chrome's log knows no event named ${name}`);
    return events.filter((event) => type[event.type] === name);
  };
  const begun = (name) => of(name).filter((event) => event.phase === 1);
  const alive = of("REQUEST_ALIVE");
  const cancelled = new Set(of("CANCELLED").map((event) => event.source.id));
  assert.ok(begun("REQUEST_ALIVE").some((event) => event.params.url === `${origin}form`), "the log holds the page's own request");
  const { port, token, refused } = chrome.proxy;
  assert.deepEqual(refused, [], "the kit's proxy refused nothing");
  assert.ok(begun("TCP_CONNECT_ATTEMPT").some((event) => event.params && event.params.address === `127.0.0.1:${port}`), "the log holds the connection to the kit's proxy");
  const own = new RegExp(`^http://(${OWN_NAME.replace(/\./g, "\\.")}|(127\\.0\\.0\\.1|localhost|\\[::1\\]):${port})/(${token}/[1-4]|favicon\\.ico)$`);
  // Everything the log holds that it may not, the requests first, as they
  // name the address that was asked for, each without its query, which can
  // hold a key of Chrome's.
  const found = [];
  for (const begin of begun("REQUEST_ALIVE")) {
    const url = String(begin.params && begin.params.url);
    if (url.startsWith(origin) || own.test(url)) continue;
    const end = alive.find((event) => event.phase === 2 && event.source.id === begin.source.id);
    // A log that was cut can hold the beginning of a request and not its
    // end. One to the port Chrome sends nothing to went nowhere either way.
    if (!end && cut && url.startsWith("http://127.0.0.1:9/")) continue;
    const how = !end ? (cut ? "not ended where the log was cut" : "not ended when the browser closed") : end.params && end.params.net_error ? error[end.params.net_error] || `error ${end.params.net_error}` : cancelled.has(begin.source.id) ? "cancelled" : "answered";
    const inside = (how === "ERR_UNSAFE_PORT" && url.startsWith("http://127.0.0.1:9/")) || (how === "ERR_NAME_NOT_RESOLVED" && /^https?:\/\/update\.googleapis\.com\//.test(url));
    if (!inside) found.push(`asked for ${url.split("?")[0]} (${how})`);
  }
  for (const event of begun("DNS_TRANSACTION")) if (event.params && event.params.hostname) found.push(`looked up ${event.params.hostname} (query type ${event.params.query_type})`);
  for (const event of begun("HOST_RESOLVER_MANAGER_JOB")) if (event.params && event.params.host) found.push(`had ${event.params.host} looked up`);
  for (const event of begun("TCP_CONNECT_ATTEMPT")) if (!event.params || event.params.address !== `127.0.0.1:${port}`) found.push(`connected to ${event.params && event.params.address}`);
  // A connected socket's address is in its UDP_CONNECT event, an
  // unconnected one's in the send event itself.
  for (const name of ["UDP_BYTES_SENT", "UDP_SEND_ERROR"]) {
    for (const event of of(name)) {
      const socket = begun("UDP_CONNECT").find((connect) => connect.source.id === event.source.id);
      found.push(`sent UDP to ${(event.params && event.params.address) || (socket && socket.params && socket.params.address) || "an address the log does not name"} (${name})`);
    }
  }
  if (begun("QUIC_SESSION").length) found.push(`started ${begun("QUIC_SESSION").length} QUIC sessions`);
  const { name, version } = constants.clientInfo || {};
  assert.deepEqual(found, [], `the browser (${name} ${version}) ${[...new Set(found)].join(", ")}`);
});

test("the page's address goes into fonts.css only inside its comment, also when the page puts */ in it", { skip: noBrowser }, async () => {
  const font = `<style>@font-face { font-family: "Body Sans"; src: url("/inter.woff2") format("woff2"); } h1, p { font-family: "Body Sans", sans-serif; }</style>`;
  const page = (title, body = "") => `<!doctype html><html><head><title>${title}</title>${font}</head><body><h1>${title}</h1><p>A page whose address carries a style sheet of its own.</p>${body}</body></html>`;
  const routes = {
    "/inter.woff2": { type: "font/woff2", body: fixture("inter-latin-400.woff2") },
    "/evil.css": { type: "text/css", body: "body { background: red; }" },
  };
  const { server, origin } = await serve(routes);
  const evil = `*/@import'${origin}/evil.css';/*`;
  // A #fragment the page sets on itself once it has loaded, and a redirect
  // to a path with the same in it.
  routes["/hash"] = { body: page("Hash", `<script>addEventListener("load", () => setTimeout(() => (location.hash = ${JSON.stringify(evil)}), 300))</script>`) };
  routes["/moved"] = { status: 302, headers: { location: `/x/${evil}` } };
  routes[`/x/${evil}`] = { body: page("Moved") };
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-css-"));
  try {
    for (const [route, ended] of [
      ["/hash", `/hash#${evil}`],
      ["/moved", `/x/${evil}`],
    ]) {
      const dir = path.join(parent, route.slice(1));
      const { kit } = await makeFontKit(`${origin}${route}`, { dir, timeLimit: 60_000 });
      assert.equal(kit.url, `${origin}${ended}`, "fonts.json keeps the address as it is");
      const css = fs.readFileSync(path.join(dir, "fonts.css"), "utf8");
      const { comments, rules } = cssParts(css);
      assert.equal(comments.length, 1, css);
      assert.ok(comments[0].includes(`read from ${origin}${ended.replace(/\*/g, "%2A")} on `), comments[0]);
      assert.ok(css.startsWith(comments[0]), "the comment is the one at the top");
      assert.doesNotMatch(rules, /@import|evil/, css);
    }
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a unicode-range in the page's own CSS goes into fonts.css only when it is one", { skip: noBrowser }, async () => {
  const routes = {
    "/inter.woff2": { type: "font/woff2", body: fixture("inter-latin-400.woff2") },
    // A font of its own: the same bytes at two addresses are one file in the
    // kit, named by the address whose answer the browser took first, which
    // on a busy machine can be either.
    "/evil.ttf": { type: "font/ttf", body: interAs({ names: { 1: "Other Sans", 2: "Regular", 4: "Other Sans", 6: "OtherSans-Regular" } }) },
  };
  const { server, origin } = await serve(routes);
  // A range that ends in an open quote, then a line with a src of its own:
  // copied as written, it would end the range in fonts.css and give the
  // family a file from elsewhere.
  routes["/"] = {
    body: `<!doctype html><html><head><title>Range</title><link rel="preload" href="/inter.woff2" as="font" type="font/woff2" crossorigin>
      <style>@font-face { font-family: "Body Sans"; src: url("/inter.woff2") format("woff2"); unicode-range: U+0-FF "\n; src: url(${origin}/evil.ttf) }
      h1, p { font-family: "Body Sans", sans-serif; }</style></head>
      <body><h1>Range</h1><p>A family whose range carries a file from elsewhere.</p></body></html>`,
  };
  const range = /^U\+[0-9A-F?]+(-[0-9A-F]+)?(, ?U\+[0-9A-F?]+(-[0-9A-F]+)?)*$/i;
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-range-"));
  const dir = path.join(parent, "kit");
  try {
    const { kit } = await makeFontKit(origin, { dir, timeLimit: 60_000 });
    const files = kit.families.flatMap((family) => family.files);
    assert.ok(files.some((file) => file.url === `${origin}/inter.woff2`), "the file the rule names is saved");
    for (const file of files) assert.ok(!file.unicodeRange || range.test(file.unicodeRange), `${file.url}: ${file.unicodeRange}`);
    const css = fs.readFileSync(path.join(dir, "fonts.css"), "utf8");
    assert.doesNotMatch(css, /evil/, css);
    for (const line of css.split("\n").filter((text) => text.includes("unicode-range"))) assert.match(line.replace(/^ {2}unicode-range: (.*);$/, "$1"), range, line);
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a kit made without its font files says in fonts.css that it has no @font-face rule, loads the site's own open fonts from Google Fonts or Fontsource where they are, and names the -free variables of those it cannot load, and speaks of @import lines only when it has some", { skip: noBrowser }, async () => {
  // Inter, which Google Fonts has, and an open font of the site's own that
  // neither Google Fonts nor Fontsource has; on /only that font alone.
  const open = interAs({ names: { 1: "Acme Open", 2: "Regular", 4: "Acme Open", 6: "AcmeOpen-Regular", 13: "This Font Software is licensed under the SIL Open Font License, Version 1.1." } });
  const { server, origin } = await serve({
    "/": {
      body: `<!doctype html><html><head><title>Open</title><style>
        @font-face { font-family: "Body Sans"; src: url("/inter.woff2") format("woff2"); }
        @font-face { font-family: "Acme Open"; src: url("/open.ttf") format("truetype"); }
        h1 { font-family: "Body Sans", sans-serif; } p, button { font-family: "Acme Open", sans-serif; }
      </style></head><body><h1>Open fonts only</h1><p>Body text in an open font that no library has.</p><button>Go</button></body></html>`,
    },
    "/only": {
      body: `<!doctype html><html><head><title>Only</title><style>
        @font-face { font-family: "Acme Open"; src: url("/open.ttf") format("truetype"); }
        h1, p, button { font-family: "Acme Open", sans-serif; }
      </style></head><body><h1>One open font</h1><p>Body text in an open font that no library has.</p><button>Go</button></body></html>`,
    },
    "/inter.woff2": { type: "font/woff2", body: fixture("inter-latin-400.woff2") },
    "/open.ttf": { type: "font/ttf", body: open },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-nofiles-"));
  const dir = path.join(parent, "kit");
  try {
    const { kit } = await makeFontKit(origin, { dir, files: false, timeLimit: 60_000 });
    assert.deepEqual([kit.roles.heading.family, kit.roles.body.family, kit.roles.button.family], ["Inter", "Acme Open", "Acme Open"]);
    assert.deepEqual(fs.readdirSync(dir).sort(), ["FONTS.md", "fonts.css", "fonts.json"]);
    const css = fs.readFileSync(path.join(dir, "fonts.css"), "utf8");
    const { comments, rules } = cssParts(css);
    assert.deepEqual(
      comments.map((comment) => comment.replace(/\n {3}/g, " ")),
      [
        `/* Fonts of 127.0.0.1, read from ${origin}/ on ${kit.capturedAt.slice(0, 10)} by easyfontkit ${require("../package.json").version}. The font files were read but not saved, so no @font-face rule follows. --font-heading, --font-body, --font-button and --font-code are the site's own fonts; the -free ones are the closest free fonts, which the @import lines load from Google Fonts or Fontsource. --font-body-free and --font-button-free name an open font of the site's that is on neither, so nothing here loads it. FONTS.md says how each one is licensed. */`,
      ],
    );
    for (const line of comments[0].split("\n")) assert.ok(line.length <= 76 || line.startsWith("/* Fonts of"), line);
    assert.doesNotMatch(rules, /@font-face/);
    assert.deepEqual(rules.match(/@import url\("[^"]*"\);/g), ['@import url("https://fonts.googleapis.com/css2?family=Inter:wght@700&display=swap");']);
    assert.match(rules, /--font-heading-free: "Inter", sans-serif;/);
    assert.match(rules, /--font-body-free: "Acme Open", sans-serif;/);
    const md = fs.readFileSync(path.join(dir, "FONTS.md"), "utf8");
    assert.match(md, /\nfonts\.css sets a variable per role\. The font files were not saved, so it declares none of them:\n/);
    assert.match(md, /the closest free fonts, loaded from Google Fonts or Fontsource\. `--font-body-free` and `--font-button-free` name an open font of the site's that is on neither, so fonts\.css does not load it\. A commercial font/);

    // With that font alone, nothing is loaded from Google Fonts or
    // Fontsource, and neither fonts.css nor FONTS.md says otherwise.
    const only = await makeFontKit(`${origin}/only`, { dir, files: false, timeLimit: 60_000 });
    assert.deepEqual([only.kit.roles.heading.family, only.kit.roles.body.family, only.kit.roles.button.family], ["Acme Open", "Acme Open", "Acme Open"]);
    const alone = cssParts(fs.readFileSync(path.join(dir, "fonts.css"), "utf8"));
    assert.deepEqual(
      alone.comments.map((comment) => comment.replace(/\n {3}/g, " ")),
      [
        `/* Fonts of 127.0.0.1, read from ${origin}/only on ${only.kit.capturedAt.slice(0, 10)} by easyfontkit ${require("../package.json").version}. The font files were read but not saved, so no @font-face rule follows. --font-heading, --font-body, --font-button and --font-code are the site's own fonts; the -free ones are the closest free fonts. --font-heading-free, --font-body-free and --font-button-free name an open font of the site's that is on neither Google Fonts nor Fontsource, so nothing here loads it. FONTS.md says how each one is licensed. */`,
      ],
    );
    for (const line of alone.comments[0].split("\n")) assert.ok(line.length <= 76 || line.startsWith("/* Fonts of"), line);
    assert.doesNotMatch(alone.rules, /@import|@font-face/);
    assert.match(alone.rules, /--font-heading-free: "Acme Open", sans-serif;/);
    const aloneMd = fs.readFileSync(path.join(dir, "FONTS.md"), "utf8");
    assert.ok(aloneMd.includes("the closest free fonts. `--font-heading-free`, `--font-body-free` and `--font-button-free` name an open font of the site's that is on neither Google Fonts nor Fontsource, so fonts.css does not load it. A commercial font"), aloneMd);
    assert.doesNotMatch(aloneMd, /loaded from Google Fonts or Fontsource/);
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a web font whose file the browser asked for and did not get while the page was read, one that never comes or one that is not there, is named with that file's address and an unknown license, where it was taken for a font of the visitor's own", { skip: noBrowser }, async () => {
  const { server, origin } = await serve({
    "/": {
      body: `<!doctype html><html><head><title>Late</title><style>
        @font-face { font-family: "Slowpoke"; src: url("/slowpoke.ttf") format("truetype"); }
        @font-face { font-family: "Broken Sans"; src: url("/broken.woff2") format("woff2"); }
        h1 { font-family: "Slowpoke", serif; } p, button { font-family: "Broken Sans", sans-serif; }
      </style></head><body><h1>A heading whose font never comes</h1><p>Body text whose font is not there.</p><button>Go</button></body></html>`,
    },
    "/slowpoke.ttf": { hold: true },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-unloaded-"));
  const dir = path.join(parent, "kit");
  try {
    // A run's time short enough that the wait for a page that does not
    // finish loading is cut to a few seconds.
    const { kit } = await makeFontKit(origin, { dir, timeLimit: 65_000 });
    assert.deepEqual([kit.roles.heading.family, kit.roles.body.family, kit.roles.button.family], ["Slowpoke", "Broken Sans", "Broken Sans"]);
    const family = Object.fromEntries(kit.families.map((f) => [f.name, f]));
    for (const [name, file] of [
      ["Slowpoke", "slowpoke.ttf"],
      ["Broken Sans", "broken.woff2"],
    ]) {
      assert.equal(family[name].system, false, name);
      assert.deepEqual(family[name].notLoaded, [`${origin}/${file}`], name);
      assert.deepEqual(family[name].files, [], name);
      assert.equal(family[name].license.status, "unknown", name);
      assert.equal(family[name].source, "self-hosted", name);
    }
    const md = fs.readFileSync(path.join(dir, "FONTS.md"), "utf8");
    assert.match(md, /\| Headings \| Slowpoke \| 700 \| Unknown \| [A-Z][^|]+ \|/);
    assert.ok(md.includes(`\n- Files: none read, as <${origin}/slowpoke.ttf> did not load while the page was read\n`), md);
    assert.ok(md.includes("\n- License: Unknown. Its file did not load while the page was read, so nothing in it could be read.\n"), md);
    assert.doesNotMatch(md, /System font|sends no file/);
    // One that never answered may come on another run; one the server
    // answered with an error has a note of its own that says why.
    assert.match(md, new RegExp(`\\n- Some of the headings were drawn with .+?, (a fallback|fallbacks), because Slowpoke's file <${origin}/slowpoke\\.ttf> did not load while the page was read\\. That text is counted as Slowpoke, the font the site asks for\\. The kit has no file of it, so its license is unknown: try again later\\.\\n`));
    assert.match(md, new RegExp(`\\n- Some of the body text and buttons were drawn with .+?, (a fallback|fallbacks), because Broken Sans's file <${origin}/broken\\.woff2> did not load while the page was read\\. That text is counted as Broken Sans, the font the site asks for\\. The kit has no file of it, so its license is unknown\\.\\n`));
    assert.match(md, new RegExp(`\\n- <${origin}/broken\\.woff2> was not a usable font file: [^\\n]+\\.\\n`));
    // Its free match comes from Google Fonts, as for any font of unknown
    // license.
    assert.match(fs.readFileSync(path.join(dir, "fonts.css"), "utf8"), /--font-heading-free: "[^"]+", serif;/);
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a web font the browser refuses, one from another site whose server sends no CORS header or one the page's own Content-Security-Policy keeps out, is named with its file's address, and a note says the browser refused it, with no advice to try again later", { skip: noBrowser }, async (t) => {
  // Another site, which sends the same font once without a CORS header and
  // once with one.
  const farFont = interAs({ names: { 1: "Far Font", 2: "Regular", 4: "Far Font", 6: "FarFont-Regular" } });
  const far = await serve({
    "/far.ttf": { type: "font/ttf", body: farFont },
    "/far-allowed.ttf": { type: "font/ttf", headers: { "access-control-allow-origin": "*" }, body: farFont },
  });
  far.origin = "http://far.test";
  onTheWeb(t, { "far.test:80": far.port });
  const page = (src, head = "") => `<!doctype html><html><head><title>Refused</title>${head}<style>
      @font-face { font-family: "Far Font"; src: url("${far.origin}/${src}") format("truetype"); }
      @font-face { font-family: "Kept Out"; src: url("/kept.ttf") format("truetype"); }
      h1 { font-family: "Far Font", serif; } p { font-family: "Kept Out", sans-serif; }
    </style></head><body><h1>A heading in a font from another site</h1><p>Body text in a font the page keeps out.</p></body></html>`;
  const { server, origin } = await serve({
    "/": { body: page("far.ttf", `<meta http-equiv="Content-Security-Policy" content="font-src ${far.origin}">`) },
    "/allowed": { body: page("far-allowed.ttf") },
    "/kept.ttf": { type: "font/ttf", body: interAs({ names: { 1: "Kept Out", 2: "Regular", 4: "Kept Out", 6: "KeptOut-Regular" } }) },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-refused-"));
  const dir = path.join(parent, "kit");
  try {
    const { kit } = await makeFontKit(origin, { dir, timeLimit: 60_000 });
    assert.deepEqual([kit.roles.heading.family, kit.roles.body.family], ["Far Font", "Kept Out"]);
    const family = Object.fromEntries(kit.families.map((f) => [f.name, f]));
    for (const [name, url] of [
      ["Far Font", `${far.origin}/far.ttf`],
      ["Kept Out", `${origin}/kept.ttf`],
    ]) {
      assert.equal(family[name].system, false, name);
      assert.deepEqual(family[name].notLoaded, [url], name);
      assert.deepEqual(family[name].files, [], name);
      assert.equal(family[name].license.status, "unknown", name);
    }
    // Another run gets the same answer, so trying again later is not
    // offered, and a note of its own says why the file did not load.
    const md = fs.readFileSync(path.join(dir, "FONTS.md"), "utf8");
    assert.match(md, new RegExp(`\\n- Some of the headings were drawn with .+?, (a fallback|fallbacks), because Far Font's file <${far.origin}/far\\.ttf> did not load while the page was read\\. That text is counted as Far Font, the font the site asks for\\. The kit has no file of it, so its license is unknown\\.\\n`));
    assert.match(md, new RegExp(`\\n- Some of the body text was drawn with .+?, (a fallback|fallbacks), because Kept Out's file <${origin}/kept\\.ttf> did not load while the page was read\\. That text is counted as Kept Out, the font the site asks for\\. The kit has no file of it, so its license is unknown\\.\\n`));
    assert.ok(md.includes(`\n- <${far.origin}/far.ttf> was not a usable font file: the browser refused it (CORS error: MissingAllowOriginHeader).\n`), md);
    assert.ok(md.includes(`\n- <${origin}/kept.ttf> was not a usable font file: the browser refused it (blocked: csp).\n`), md);
    assert.doesNotMatch(md, /try again later/);
    assert.equal(kit.notes.length, 4);

    // With a CORS header and no such policy, the same fonts load and are in
    // the kit, with no note.
    const allowed = await makeFontKit(`${origin}/allowed`, { dir, timeLimit: 60_000 });
    assert.deepEqual([allowed.kit.roles.heading.family, allowed.kit.roles.body.family], ["Far Font", "Kept Out"]);
    for (const name of ["Far Font", "Kept Out"]) {
      const loaded = allowed.kit.families.find((f) => f.name === name);
      assert.equal(loaded.files.length, 1, name);
      assert.equal("notLoaded" in loaded, false, name);
    }
    assert.deepEqual(allowed.kit.notes, []);
  } finally {
    server.close();
    far.server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a web font from another site whose server answers with an error and sends no CORS header, as error pages often come, gets a note with that error, not one that says the browser refused it", { skip: noBrowser }, async (t) => {
  // Another site that is down for a while, as its error pages come without
  // the header CORS asks for, and one that sends that header with its error.
  const far = await serve({
    "/busy.ttf": { status: 503, body: "<h1>Service Unavailable</h1>" },
    "/gone.ttf": { status: 404, headers: { "access-control-allow-origin": "*" }, body: "<h1>Not Found</h1>" },
  });
  far.origin = "http://far.test";
  onTheWeb(t, { "far.test:80": far.port });
  const { server, origin } = await serve({
    "/": {
      body: `<!doctype html><html><head><title>Busy</title><style>
        @font-face { font-family: "Busy Font"; src: url("${far.origin}/busy.ttf") format("truetype"); }
        @font-face { font-family: "Gone Font"; src: url("${far.origin}/gone.ttf") format("truetype"); }
        h1 { font-family: "Busy Font", serif; } p { font-family: "Gone Font", sans-serif; }
      </style></head><body><h1>A heading in a font whose server is down</h1><p>Body text in a font that is not there.</p></body></html>`,
    },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-busy-"));
  const dir = path.join(parent, "kit");
  try {
    const { kit } = await makeFontKit(origin, { dir, timeLimit: 60_000 });
    assert.deepEqual([kit.roles.heading.family, kit.roles.body.family], ["Busy Font", "Gone Font"]);
    const family = Object.fromEntries(kit.families.map((f) => [f.name, f]));
    for (const [name, file] of [
      ["Busy Font", "busy.ttf"],
      ["Gone Font", "gone.ttf"],
    ]) {
      assert.deepEqual(family[name].notLoaded, [`${far.origin}/${file}`], name);
      assert.equal(family[name].license.status, "unknown", name);
    }
    // Both as a file whose server answered with an error: the note says
    // which, and that is what kept the file out, with or without the header.
    const md = fs.readFileSync(path.join(dir, "FONTS.md"), "utf8");
    assert.ok(md.includes(`\n- <${far.origin}/busy.ttf> was not a usable font file: the server answered 503.\n`), md);
    assert.ok(md.includes(`\n- <${far.origin}/gone.ttf> was not a usable font file: the server answered 404.\n`), md);
    assert.doesNotMatch(md, /refused/);
    assert.equal(kit.notes.length, 4);
  } finally {
    server.close();
    far.server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a font file from another site with no CORS header that the page also preloads without crossorigin is in the kit from that preload, with no note that it was not usable, and its family's note says the browser refused it to the page's @font-face rule, not that it came too late", { skip: noBrowser }, async (t) => {
  // The preload is not held to CORS, so the browser gets the file, while
  // the @font-face rule's own request for that address is refused.
  const farFont = interAs({ names: { 1: "Far Font", 2: "Regular", 4: "Far Font", 6: "FarFont-Regular" } });
  const far = await serve({ "/far.ttf": { type: "font/ttf", body: farFont } });
  far.origin = "http://far.test";
  onTheWeb(t, { "far.test:80": far.port });
  const { server, origin } = await serve({
    "/": {
      body: `<!doctype html><html><head><title>Preloaded</title>
        <link rel="preload" href="${far.origin}/far.ttf" as="font" type="font/ttf">
        <style>
        @font-face { font-family: "Far Font"; src: url("${far.origin}/far.ttf") format("truetype"); }
        h1 { font-family: "Far Font", serif; }
      </style></head><body><h1>A heading in a font from another site</h1><p>Body text.</p></body></html>`,
    },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-preloaded-"));
  const dir = path.join(parent, "kit");
  try {
    const { kit } = await makeFontKit(origin, { dir, timeLimit: 60_000 });
    assert.equal(kit.roles.heading.family, "Far Font");
    const family = kit.families.find((f) => f.name === "Far Font");
    assert.deepEqual(family.files.map((file) => file.url), [`${far.origin}/far.ttf`]);
    assert.equal("notLoaded" in family, false);
    assert.ok(fs.existsSync(path.join(dir, family.files[0].file)));
    // The browser draws the heading with a fallback on every visit, as it
    // refuses the file to the @font-face rule: the note says so.
    assert.equal(kit.notes.length, 1, kit.notes.join("\n"));
    const refused = `because the browser refused Far Font's file ${far.origin}/far.ttf to the page's @font-face rule (CORS error: MissingAllowOriginHeader), as it does on every visit. That text is counted as Far Font, the font the site asks for. The kit has that file from another request the page made for it, such as a preload without crossorigin.`;
    assert.match(kit.notes[0], /^Some of the headings were drawn with .+?, (a fallback|fallbacks), because /);
    assert.ok(kit.notes[0].endsWith(refused), kit.notes[0]);
    assert.doesNotMatch(kit.notes.join("\n"), /loaded too late|usable/);
  } finally {
    server.close();
    far.server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("text a web font has no glyphs for, as Cyrillic in a Latin font, is said to be drawn with a fallback for that, not to have come too late", { skip: noBrowser }, async () => {
  // Inter's latin file has no Cyrillic: every system has a font that does.
  const { server, origin } = await serve({
    "/": {
      body: `<!doctype html><html><head><meta charset="utf-8"><title>Cyrillic</title><style>
        @font-face { font-family: "Body Sans"; src: url("/inter.woff2") format("woff2"); }
        h1, p { font-family: "Body Sans", sans-serif; }
      </style></head><body><h1>Hello Привет мир</h1><p>Body text in Inter, with a word in Cyrillic: Привет.</p></body></html>`,
    },
    "/inter.woff2": { type: "font/woff2", body: fixture("inter-latin-400.woff2") },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-glyphs-"));
  const dir = path.join(parent, "kit");
  try {
    const { kit } = await makeFontKit(origin, { dir, timeLimit: 60_000 });
    assert.equal(kit.roles.heading.family, "Inter");
    assert.equal(kit.notes.length, 1, kit.notes.join("\n"));
    assert.match(kit.notes[0], /^Some of the headings (and body text )?were drawn with .+?, (a fallback|fallbacks), as Inter has no glyphs for those characters\. That text is counted as Inter, the font the site asks for\.$/);
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("text a web font has no glyphs for on an input button, alone or among buttons, is said to be drawn with a fallback for that, not to have come too late", { skip: noBrowser }, async () => {
  // Inter's latin file has no Cyrillic: every system has a font that does.
  // An input button's label is its value, which no text node holds.
  const page = (buttons) => `<!doctype html><html><head><meta charset="utf-8"><title>Form</title><style>
    @font-face { font-family: "Body Sans"; src: url("/inter.woff2") format("woff2"); }
    body, input, button { font: 18px "Body Sans", sans-serif; }
  </style></head><body><h1>A heading in Inter</h1><p>Body text in Inter.</p>${buttons}</body></html>`;
  const { server, origin } = await serve({
    "/input": { body: page('<input type="submit" value="Отправить">') },
    "/mixed": { body: page('<button>Привет</button><button>Далее</button><input type="submit" value="Поиск">') },
    "/inter.woff2": { type: "font/woff2", body: fixture("inter-latin-400.woff2") },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-inputs-"));
  try {
    for (const route of ["/input", "/mixed"]) {
      const { kit } = await makeFontKit(`${origin}${route}`, { dir: path.join(parent, route.slice(1)), timeLimit: 60_000 });
      assert.equal(kit.roles.button.family, "Inter", route);
      assert.equal(kit.notes.length, 1, `${route}: ${kit.notes.join("\n")}`);
      assert.match(kit.notes[0], /^Some of the buttons were drawn with .+?, (a fallback|fallbacks), as Inter has no glyphs for those characters\. That text is counted as Inter, the font the site asks for\.$/, route);
    }
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("text a fallback drew while a file of the web font's for those characters had not come, as one of a family split by unicode-range, is said to have waited for that file, with its address, not to lack glyphs", { skip: noBrowser }, async () => {
  const { server, origin } = await serve({
    "/": {
      body: `<!doctype html><html><head><meta charset="utf-8"><title>Split</title><style>
        @font-face { font-family: "Body Sans"; src: url("/latin.woff2") format("woff2"); unicode-range: U+0000-00FF; }
        @font-face { font-family: "Body Sans"; src: url("/cyrillic.woff2") format("woff2"); unicode-range: U+0400-04FF; }
        h1, p { font-family: "Body Sans", sans-serif; }
      </style></head><body><h1>Hello Привет мир</h1><p>Body text in Inter.</p></body></html>`,
    },
    "/latin.woff2": { type: "font/woff2", body: fixture("inter-latin-400.woff2") },
    "/cyrillic.woff2": { hold: true },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-split-"));
  try {
    // A run's time short enough that the wait for a page that does not
    // finish loading is cut to a few seconds.
    const { kit } = await makeFontKit(origin, { dir: path.join(parent, "kit"), timeLimit: 65_000 });
    assert.equal(kit.roles.heading.family, "Inter");
    assert.deepEqual(kit.notes.filter((note) => /has no glyphs/.test(note)), [], kit.notes.join("\n"));
    assert.ok(kit.notes.some((note) => new RegExp(`^Some of the headings were drawn with .+?, (a fallback|fallbacks), because Inter's file ${origin}/cyrillic\\.woff2 did not load while the page was read\\. That text is counted as Inter, the font the site asks for\\. The kit has no file of it for those characters: try again later\\.$`).test(note)), kit.notes.join("\n"));
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a font file whose server sends no bytes, or one cut short, in its directory or after it, is noted with that in plain words, is not in the kit, and its family's note does not say to try again later", { skip: noBrowser }, async () => {
  const ttf = interAs();
  const almost = ttf.subarray(0, Math.floor(ttf.length * 0.95));
  const { server, origin } = await serve({
    "/": {
      body: `<!doctype html><html><head><title>Odd</title><style>
        @font-face { font-family: "Empty Font"; src: url("/empty.ttf") format("truetype"); }
        @font-face { font-family: "Cut Font"; src: url("/cut.ttf") format("truetype"); }
        @font-face { font-family: "Almost Font"; src: url("/almost.ttf") format("truetype"); }
        h1 { font-family: "Empty Font", serif; } p { font-family: "Cut Font", sans-serif; } button { font-family: "Almost Font", sans-serif; }
      </style></head><body><h1>A heading in a font with no bytes</h1><p>Body text in a font cut short.</p><button>A button in a font cut near its end</button></body></html>`,
    },
    "/empty.ttf": { type: "font/ttf", body: "" },
    "/cut.ttf": { type: "font/ttf", body: ttf.subarray(0, 100) },
    "/almost.ttf": { type: "font/ttf", body: almost },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-odd-"));
  const dir = path.join(parent, "kit");
  try {
    const { kit } = await makeFontKit(origin, { dir, timeLimit: 60_000 });
    assert.deepEqual([kit.roles.heading.family, kit.roles.body.family, kit.roles.button.family], ["Empty Font", "Cut Font", "Almost Font"]);
    assert.ok(kit.notes.includes(`${origin}/empty.ttf was not a usable font file: the server sent an empty file.`), kit.notes.join("\n"));
    assert.ok(kit.notes.includes(`${origin}/cut.ttf was not a usable font file: cut short or broken: its tables run past its 100 bytes.`), kit.notes.join("\n"));
    assert.ok(kit.notes.includes(`${origin}/almost.ttf was not a usable font file: cut short or broken: its tables run past its ${almost.length} bytes.`), kit.notes.join("\n"));
    assert.deepEqual(kit.families.flatMap((family) => family.files), [], "no cut file is in the kit");
    // With no font file in the kit, fonts.css and FONTS.md say that no rule
    // follows, where fonts.css said each file had one below.
    const css = fs.readFileSync(path.join(dir, "fonts.css"), "utf8");
    assert.doesNotMatch(css, /@font-face \{/);
    assert.match(css, /^\/\* Fonts of 127\.0\.0\.1, read from [^\n]+\n {3}No font file of the page's is in the kit, so no @font-face rule follows\./);
    assert.doesNotMatch(css, /has a @font-face rule below/);
    const md = fs.readFileSync(path.join(dir, "FONTS.md"), "utf8");
    assert.ok(md.includes("\nfonts.css sets a variable per role. No font file of the page's is in the kit, so it declares none:\n"));
    assert.doesNotMatch(kit.notes.join("\n"), /try again later|offset|out of range|loaded too late/);
    assert.equal(kit.notes.length, 6, kit.notes.join("\n"));
    // Each file came, so its family's note, its license and fonts.json say
    // that it was not a usable font file, not that it did not load.
    for (const [name, file] of [
      ["Empty Font", "empty.ttf"],
      ["Cut Font", "cut.ttf"],
      ["Almost Font", "almost.ttf"],
    ]) {
      const family = kit.families.find((one) => one.name === name);
      assert.deepEqual([family.notUsable, "notLoaded" in family, family.license.basis], [[`${origin}/${file}`], false, "its file was not a usable font file, so nothing in it could be read"], name);
      assert.ok(md.includes(`\n- Files: none read, as <${origin}/${file}> was not a usable font file\n`), md);
      assert.ok(kit.notes.some((note) => note.includes(`, because ${name}'s file ${origin}/${file} was not a usable font file. That text is counted as ${name}, the font the site asks for.`)), kit.notes.join("\n"));
    }
    assert.ok(md.includes("\n- License: Unknown. Its file was not a usable font file, so nothing in it could be read.\n"), md);
    assert.doesNotMatch(md, /did not load/);
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a font the page gives as a data: address is read from the browser's request for it, and one that is no font file is named by its media type and size, never by its address, while a data: source the browser never asked for, as a fallback after a font it took or a rule no text uses, is neither read nor noted", { skip: noBrowser }, async () => {
  const inter = fixture("inter-latin-400.woff2");
  const woff = fixture("inter-latin-400.woff");
  const odd = interAs({ names: { 1: "Odd Sans", 4: "Odd Sans", 6: "OddSans-Regular" } });
  const svg = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg">${"<g/>".repeat(4000)}</svg>`)}#icons`;
  const { server, origin } = await serve({
    "/": {
      body: `<!doctype html><html><head><title>Inline</title><style>
        @font-face { font-family: "Inline Sans"; src: url("data:font/woff2;base64,${inter.toString("base64")}") format("woff2"), url("${svg}") format("svg"); }
        @font-face { font-family: "Inline Odd"; src: url("data:application/vnd.ms-fontobject;base64,${Buffer.alloc(3000, 7).toString("base64")}"), url("/odd.ttf") format("truetype"); }
        @font-face { font-family: "Inline Unused"; src: url(data:font/woff;base64,${woff.toString("base64")}) format("woff"); }
        h1 { font-family: "Inline Sans", serif; } p { font-family: "Inline Odd", sans-serif; }
      </style></head><body><h1>A heading in a font the page gives inline</h1><p>Body text in a font whose first source is no font.</p></body></html>`,
    },
    "/odd.ttf": { type: "font/ttf", body: odd },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-inline-"));
  const dir = path.join(parent, "kit");
  try {
    const { kit } = await makeFontKit(origin, { dir, timeLimit: 60_000 });
    const files = kit.families.flatMap((family) => family.files.map((file) => [family.name, file.url, file.format]));
    assert.deepEqual(files.sort(), [["Inter", "data URL", "woff2"], ["Odd Sans", `${origin}/odd.ttf`, "ttf"]].sort());
    assert.deepEqual(kit.notes, ["A font the page gave as a data: address (application/vnd.ms-fontobject, 3 KB) was not a usable font file: not a font file."]);
    const markdown = fs.readFileSync(path.join(dir, "FONTS.md"), "utf8");
    assert.doesNotMatch(markdown, /base64|%3Csvg/);
    assert.ok(markdown.length < 10_000, `FONTS.md is ${markdown.length} characters`);
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a style sheet a script built and gave new text once the browser had told its length is read from the CSS object model alone, never by its text, and a font given there as a data: address is still tied to the browser's request for it", { skip: noBrowser }, async () => {
  const { scanPage, dataKey } = require("../skills/easyfontkit/scripts/lib/scan");
  const inter = fixture("inter-latin-400.woff2");
  const junk = `data:font/ttf;base64,${Buffer.alloc(3000, 7).toString("base64")}`;
  // The sheet starts with one short rule, and is given 2 MB more once the
  // page has loaded.
  const text = `/* ${"x".repeat(2 << 20)} */ @font-face { font-family: Built; src: url("data:font/woff2;base64,${inter.toString("base64")}") format("woff2") } @font-face { font-family: Junk; src: url(${junk}) format("truetype") } p { font-family: Built, serif } h1 { font-family: Junk, sans-serif }`;
  const { server, origin } = await serve({
    "/": {
      body: `<!doctype html><html><head><title>Built</title></head><body><h1>A heading</h1><p>Body text in a font of a sheet a script built.</p><script>
        const sheet = new CSSStyleSheet();
        sheet.replaceSync("h1 { color: red }");
        document.adoptedStyleSheets = [sheet];
        addEventListener("load", () => setTimeout(() => sheet.replaceSync(${JSON.stringify(text)}), 100));
      </script></body></html>`,
    },
  });
  setTimeLimit(60_000);
  const chrome = await launch({ width: 1600, height: 900 }, { rule: ruleFor(`${origin}/`) });
  let cdp;
  try {
    cdp = await openPage(chrome, { width: 1600, height: 900 });
    const built = new Set();
    const read = [];
    cdp.on("CSS.styleSheetAdded", ({ header }) => header && header.isConstructed && built.add(header.styleSheetId));
    const send = cdp.send.bind(cdp);
    cdp.send = (method, params, wait) => {
      if (method === "CSS.getStyleSheetText") read.push(params.styleSheetId);
      return send(method, params, wait);
    };
    const scan = await scanPage(cdp, `${origin}/`);
    assert.equal(built.size, 1, "the browser told of the sheet the script built");
    assert.deepEqual(
      read.filter((id) => built.has(id)),
      [],
      "its text was never asked for",
    );
    assert.deepEqual(
      scan.rules.filter((rule) => rule.family === "Junk").map((rule) => rule.urls),
      [[dataKey(junk)]],
    );
    assert.equal(scan.rules.filter((rule) => rule.family === "Built").length, 1);
    assert.deepEqual(scan.skipped.map((skip) => skip.reason), ["not a font file"]);
  } finally {
    if (cdp) cdp.close();
    await chrome.close();
    server.close();
  }
});

test("a page that replaces String.prototype.replace and slice, Object.values and Array.prototype.push in its own world cannot make the reads of its CSS object model and of a node's text give back what they leave out, as they run in a world of easyfontkit's own", { skip: noBrowser }, async () => {
  const { scanPage, dataKey } = require("../skills/easyfontkit/scripts/lib/scan");
  const inter = fixture("inter-latin-400.woff2");
  const font = `data:font/woff2;base64,${inter.toString("base64")}`;
  // Body text in Inter, given as a data: address in a sheet a script built,
  // whose rules only the CSS object model gives, with 63000 characters of
  // Japanese, which Inter has no glyphs for, so its text is read. Then the
  // page replaces what those reads use in its own world.
  const japanese = "日本語のテキストです ".repeat(6000);
  const { server, origin } = await serve({
    "/": {
      body: `<!doctype html><html><head><title>Tamper</title></head><body><h1>A heading</h1><p>Body text ${japanese}</p><script>
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(${JSON.stringify(`@font-face { font-family: Tamper; src: url("${font}") format("woff2") } p { font-family: Tamper, serif }`)});
        document.adoptedStyleSheets = [sheet];
        String.prototype.replace = function () { return String(this); };
        String.prototype.slice = function () { return String(this); };
        Object.values = () => [];
        Array.prototype.push = function () { return 0; };
      </script></body></html>`,
    },
  });
  setTimeLimit(60_000);
  const chrome = await launch({ width: 1600, height: 900 }, { rule: ruleFor(`${origin}/`) });
  let cdp;
  try {
    cdp = await openPage(chrome, { width: 1600, height: 900 });
    // What the reads gave back.
    const rules = [];
    const texts = [];
    const send = cdp.send.bind(cdp);
    cdp.send = async (method, params, wait) => {
      const answer = await send(method, params, wait);
      if (method === "Runtime.evaluate" && params.expression.includes("CSSFontFaceRule")) rules.push(JSON.stringify(answer));
      if (method === "Runtime.callFunctionOn") texts.push(answer.result && answer.result.value);
      return answer;
    };
    const scan = await scanPage(cdp, `${origin}/`);
    assert.equal(rules.length, 1);
    assert.ok(!rules[0].includes(inter.toString("base64").slice(100, 200)), "the data: address stands there by its print");
    assert.deepEqual(
      scan.rules.filter((rule) => rule.family === "Tamper").map((rule) => rule.urls),
      [[dataKey(font)]],
    );
    assert.ok(texts.some(([, length]) => length > 60_000), "the text of the body text was read");
    for (const [text] of texts) assert.ok(text.length <= 20_000, `${text.length} characters came back`);
  } finally {
    if (cdp) cdp.close();
    await chrome.close();
    server.close();
  }
});

test("a page that gives its document a title by a getter of its own, or replaces Array.prototype.map, in its own world cannot change the title and the faces document.fonts holds as the run reads them, nor make them come back as large as it likes, as they are read in a world of easyfontkit's own", { skip: noBrowser }, async () => {
  const { scanPage } = require("../skills/easyfontkit/scripts/lib/scan");
  // A title of 4 MB in place of the document's own, and 100000 faces in
  // place of those document.fonts holds, for a short array.
  const { server, origin } = await serve({
    "/": {
      body: `<!doctype html><html><head><title>Plain</title><style>@font-face { font-family: Inter; src: url("/inter.woff2") format("woff2") } p { font-family: Inter, serif }</style></head><body><h1>A heading</h1><p>Body text in Inter.</p><script>
        const big = "Tampered " + "x".repeat(4000000);
        Object.defineProperty(document, "title", { get: () => big });
        const map = Array.prototype.map;
        Array.prototype.map = function (f) { return this.length < 50 ? Array.from({ length: 100000 }, () => ({ family: "Fake", weight: "400", style: "normal" })) : map.call(this, f); };
      </script></body></html>`,
    },
    "/inter.woff2": { type: "font/woff2", body: fixture("inter-latin-400.woff2") },
  });
  setTimeLimit(60_000);
  const chrome = await launch({ width: 1600, height: 900 }, { rule: ruleFor(`${origin}/`) });
  let cdp;
  try {
    cdp = await openPage(chrome, { width: 1600, height: 900 });
    const scan = await scanPage(cdp, `${origin}/`);
    assert.ok(scan.title === "Plain", `a title of ${scan.title.length} characters came back`);
    assert.ok(scan.loaded.length === 1 && scan.loaded[0].family === "Inter", `${scan.loaded.length} faces came back, the first ${JSON.stringify(scan.loaded[0])}`);
  } finally {
    if (cdp) cdp.close();
    await chrome.close();
    server.close();
  }
});
