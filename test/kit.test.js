"use strict";

// The kit end to end in a real headless browser (skipped when none is
// installed), against a page served from this process, plus the address and
// folder rules and the CLI's own answers, which need no browser.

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
const { makeFontKit, normalizeUrl, prepareDir, earlierKit, saveKit, triedNotes, unreadNotes, skippedNotes, lostNotes, scriptNotes, walkNotes } = require("../skills/easyfontkit/scripts/lib/kit");
const { findChrome, launch, openPage, navigate, triedSoFar, GUARD_WORLD } = require("../skills/easyfontkit/scripts/lib/chrome");
const { setTimeLimit } = require("../skills/easyfontkit/scripts/lib/time");
const { fixture, interAs, shText, busText, socketFolder } = require("./helpers");
const { mdLine } = require("../skills/easyfontkit/scripts/lib/text");

const CLI = path.resolve(__dirname, "../skills/easyfontkit/scripts/easyfontkit.js");
const noBrowser = !findChrome() && "no Chrome, Chromium, Edge or Brave installed";
const noSignals = process.platform === "win32" && "no POSIX signals or shell scripts on Windows";

// GitHub's runners come with a browser (see test.yml), and every test here
// that starts one is skipped where none is found, so a runner that had none
// would skip them all and still pass. The three that also need Linux
// (noDownloads) run on GitHub's Ubuntu runners whenever a browser is found.
// The test of the desktop's portal also needs dbus-daemon and a Python with
// Gio, which test.yml does not install, and is skipped where either is
// missing: this test does not check that. The browser's version is said
// here, as a test that fails on what Chrome does is read against it.
test("on GitHub's runners a browser is found, so no test that starts one is skipped there for want of one", { skip: process.env.GITHUB_ACTIONS !== "true" && "not on a GitHub runner" }, (t) => {
  const found = findChrome();
  assert.ok(found, "no Chrome, Chromium, Edge or Brave was found on this runner, so the tests that start a browser were skipped");
  t.diagnostic(`the tests' browser is ${found}, ${String(spawnSync(found, ["--version"], { encoding: "utf8", timeout: 30_000 }).stdout).trim()}`);
});

// A route answers with its status (200 unless it says), its headers and its
// body; one that holds never answers.
function serve(routes) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const route = routes[req.url.split("?")[0]];
      if (!route) return void res.writeHead(404, { "content-type": "text/plain" }).end("not found");
      if (route.hold) return;
      res.writeHead(route.status || 200, { "content-type": route.type || "text/html", ...route.headers }).end(route.body || "");
    });
    const close = () => {
      server.closeAllConnections();
      server.close();
    };
    server.listen(0, "127.0.0.1", () => resolve({ server: { close }, origin: `http://127.0.0.1:${server.address().port}` }));
  });
}

// The CLI's answer, and how long the process went on after it had printed
// its result.
function run(args, env = process.env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let printedAt = 0;
    child.stdout.on("data", (chunk) => {
      printedAt = Date.now();
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("close", (status) => resolve({ status, stdout, stderr, lingered: Date.now() - printedAt }));
  });
}

// Every entry of a folder, hidden ones too, with its kind, mode, contents
// and time: two snapshots that match mean the folder is exactly as it was.
// Without folderTimes, the times of folders are left out.
function snapshot(dir, { folderTimes = true } = {}) {
  if (!fs.existsSync(dir)) return null;
  const lines = [];
  const walk = (at, rel) => {
    for (const name of fs.readdirSync(at).sort()) {
      const full = path.join(at, name);
      const stat = fs.lstatSync(full);
      const where = rel ? `${rel}/${name}` : name;
      const mode = (stat.mode & 0o7777).toString(8);
      if (stat.isDirectory()) {
        lines.push(`${where}/ ${mode}${folderTimes ? ` ${stat.mtimeMs}` : ""}`);
        walk(full, where);
      } else {
        lines.push(`${where} ${mode} ${crypto.createHash("sha1").update(fs.readFileSync(full)).digest("hex")} ${stat.mtimeMs}`);
      }
    }
  };
  walk(dir, "");
  return lines;
}

// A kit as an earlier run left it, with a file of the user's in its files
// folder.
function earlierKitIn(dir) {
  fs.mkdirSync(path.join(dir, "files"), { recursive: true });
  const kit = { version: 1, generator: "easyfontkit 0.1.1", url: "https://acme.example/", families: [{ files: [{ file: "files/acme-400.woff2" }] }] };
  fs.writeFileSync(path.join(dir, "fonts.json"), JSON.stringify(kit));
  fs.writeFileSync(path.join(dir, "FONTS.md"), "# Fonts of acme.example\n");
  fs.writeFileSync(path.join(dir, "fonts.css"), ":root {}\n");
  fs.writeFileSync(path.join(dir, "files", "acme-400.woff2"), fixture("inter-latin-400.woff2"));
  fs.writeFileSync(path.join(dir, "files", "notes.txt"), "mine");
}

// A new kit, written into its part folder as makeFontKit writes it.
function newKitIn(part, names = []) {
  fs.writeFileSync(path.join(part, "fonts.json"), JSON.stringify({ version: 1, generator: "easyfontkit test", families: [{ files: names.map((name) => ({ file: `files/${name}` })) }] }));
  fs.writeFileSync(path.join(part, "FONTS.md"), "new\n");
  fs.writeFileSync(path.join(part, "fonts.css"), "new\n");
  fs.mkdirSync(path.join(part, "files"));
  for (const name of names) fs.writeFileSync(path.join(part, "files", name), "new");
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const gone = (pid) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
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
    fs.writeFileSync(path.join(dir, "files", "acme-400.woff2"), "old");
    fs.writeFileSync(path.join(dir, "FONTS.md"), "old");
    const old = { version: 1, generator: "easyfontkit 0.1.0", families: [{ files: [{ file: "../../escape.woff2" }, { file: "files/acme-400.woff2" }, { file: "files/keep" }, { file: "files/gone.woff2" }] }] };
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

test("an --out that is a broken link or a link loop is refused before the page is read", { skip: process.platform === "win32" && "no symlinks of this kind on Windows" }, () => {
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

test("a first run that fails removes only the folders it made, even with a .. in the path", async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-made-"));
  try {
    // A folder that was already there, named on the far side of the ..
    fs.mkdirSync(path.join(parent, "keep"));
    // --out as the user might give it, with a .. that resolves back through
    // a folder this run makes.
    const out = `${path.join(parent, "gone")}${path.sep}..${path.sep}keep${path.sep}kit`;
    await assert.rejects(saveKit(out, () => assert.fail("no kit")), /no kit/);
    assert.equal(fs.existsSync(path.join(parent, "keep")), true, "a folder that was already there is left");
    assert.deepEqual(fs.readdirSync(path.join(parent, "keep")), [], "and left empty, as it was");
    assert.equal(fs.existsSync(path.join(parent, "gone")), false, "the folder the run made is removed");
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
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
// another pid, as two processes would. Once both have written their kit, or
// one of them waits for the other's lock, their lstat and rename calls take
// turns as schedule says: 0 for the first run, 1 for the second. A run that
// waits for the lock, or is done, lets the other go on.
const SAVER = `
const { workerData, parentPort } = require("node:worker_threads");
const fs = require("node:fs");
const path = require("node:path");
const { kitjs, dir, tag, id, shared, schedule, names } = workerData;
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
if (id === 1) Object.defineProperty(process, "pid", { value: 1 });
const { lstatSync, renameSync, openSync } = fs;
fs.openSync = (file, ...rest) => {
  if (!String(file).endsWith(".easyfontkit-lock")) return openSync(file, ...rest);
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
const { saveKit } = require(kitjs);
(async () => {
  let result = "ok";
  try {
    await saveKit(dir, (part) => {
      fs.writeFileSync(path.join(part, "fonts.json"), JSON.stringify({ version: 1, generator: "easyfontkit " + tag, families: [{ files: names.map((name) => ({ file: "files/" + name })) }] }));
      fs.writeFileSync(path.join(part, "FONTS.md"), tag);
      fs.writeFileSync(path.join(part, "fonts.css"), tag);
      fs.mkdirSync(path.join(part, "files"));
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
  const save = (dir, tag, id, shared, schedule) =>
    new Promise((resolve) => {
      const worker = new Worker(SAVER, { eval: true, workerData: { kitjs: require.resolve("../skills/easyfontkit/scripts/lib/kit"), dir, tag, id, shared, schedule, names } });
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
       require(${JSON.stringify(require.resolve("../skills/easyfontkit/scripts/lib/kit"))}).saveKit(process.argv[2], (part) => {
         fs.writeFileSync(path.join(part, "fonts.json"), JSON.stringify({ version: 1, generator: "easyfontkit killed", families: [{ files: [{ file: "files/inter-400.woff2" }, { file: "files/acme-400.woff2" }] }] }));
         fs.writeFileSync(path.join(part, "FONTS.md"), "killed"); fs.writeFileSync(path.join(part, "fonts.css"), "killed");
         fs.mkdirSync(path.join(part, "files")); for (const name of ["inter-400.woff2", "acme-400.woff2"]) fs.writeFileSync(path.join(part, "files", name), "killed");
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

test("a leftover list of moves is followed only when it and its part folder are this user's own", { skip: !process.getuid && "no owners to compare on Windows" }, async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-owner-"));
  const lstatSync = fs.lstatSync;
  try {
    // A list that names only a move a run makes, put there by someone else
    // who may write in the kit's folder: it would move the user's files
    // folder into its part folder, which is then removed.
    const own = ".easyfontkit-part-999999999-deadbeef";
    for (const planted of [own, `${own}/moves.json`]) {
      const dir = path.join(parent, planted.endsWith(".json") ? "list" : "part");
      earlierKitIn(dir);
      fs.mkdirSync(path.join(dir, own));
      fs.writeFileSync(path.join(dir, own, "moves.json"), JSON.stringify([[`${own}/files`, "files", { names: fs.readdirSync(path.join(dir, "files")).sort() }]]));
      const before = snapshot(dir);
      fs.lstatSync = (file, ...rest) => {
        const stat = lstatSync(file, ...rest);
        return String(file) === path.join(dir, planted) ? Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, { uid: stat.uid + 1 }) : stat;
      };
      try {
        await assert.rejects(saveKit(dir, () => assert.fail("no kit")), /could not be put back together \(its list of moves cannot be followed\)/, planted);
      } finally {
        fs.lstatSync = lstatSync;
      }
      assert.deepEqual(snapshot(dir), before, planted);
    }
  } finally {
    fs.lstatSync = lstatSync;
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

test("an --out with a name too long for the system is refused before the page is read, with a plain message", () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-long-"));
  try {
    const out = path.join(parent, "x".repeat(300), "kit");
    const run = spawnSync(process.execPath, [CLI, "acme.example", "--out", out], { encoding: "utf8", env: { ...process.env, CHROME_PATH: path.join(parent, "no-chrome") } });
    assert.equal(run.status, 1);
    assert.equal(run.stderr, `easyfontkit: ${out} is not a folder this run can use. Pick another folder with --out.\n`);
    assert.deepEqual(fs.readdirSync(parent), []);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("an earlier kit whose fonts.json another run is moving in as it is read is not refused", () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-reread-"));
  const readFileSync = fs.readFileSync;
  try {
    const dir = path.join(parent, "kit");
    earlierKitIn(dir);
    // The first read finds no fonts.json, as between a run's last move and
    // the removal of its list of moves; the second finds it in place.
    let misses = 1;
    fs.readFileSync = (file, ...rest) => {
      if (String(file) === path.join(dir, "fonts.json") && misses-- > 0) throw Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" });
      return readFileSync(file, ...rest);
    };
    assert.deepEqual(earlierKit(dir), { files: ["acme-400.woff2"] });
    assert.equal(misses, -1, "fonts.json was read twice");
  } finally {
    fs.readFileSync = readFileSync;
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
    // So is a folder a run killed outright left half replaced: its earlier
    // fonts.json is aside, in that run's part folder.
    const cut = path.join(parent, "cut");
    earlierKitIn(cut);
    const own = ".easyfontkit-part-12345-0000000c";
    fs.mkdirSync(path.join(cut, own, "earlier"), { recursive: true });
    fs.renameSync(path.join(cut, "fonts.json"), path.join(cut, own, "earlier", "fonts.json"));
    fs.writeFileSync(path.join(cut, own, "moves.json"), "[]");
    const before = snapshot(cut);
    assert.throws(() => prepareDir(cut), { message: `A run killed while it put its kit in ${cut} left the earlier kit there half moved. The next easyfontkit run that saves a kit there puts it back together first; or pick another folder with --out.` });
    assert.deepEqual(snapshot(cut), before);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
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
    fs.mkdirSync(path.join(dir, dead));
    fs.writeFileSync(path.join(dir, dead, "fonts.json"), "{}");
    fs.mkdirSync(path.join(dir, live));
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

test("a stop by SIGINT, SIGQUIT, SIGTERM or SIGHUP kills the browser, leaves the folder as it was, says so and ends the run by that signal, also when a second one comes", { skip: noSignals }, async () => {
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
      // left of it can be stopped at the end. SIGQUIT ends a process with a
      // core dump where the system writes them, into the folder it runs in:
      // the test's own.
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
      return { signal: ended2.signal, stderr, browserLeft: !gone(pid), profiles: fs.readdirSync(tmp) };
    };
    const dir = path.join(parent, "kit");
    earlierKitIn(dir);
    const before = snapshot(dir);
    // Ctrl-C, Ctrl-\, a kill and a closed terminal, sent to the kit alone.
    // How soon a helper makes the profile again is a matter of time, not of
    // the signal, so that is tried with SIGTERM only.
    for (const [signal, preload] of [["SIGTERM", null], ["SIGTERM", twice], ["SIGINT", null], ["SIGQUIT", null], ["SIGHUP", null]]) {
      const stopped = await stop(dir, preload, signal, signal === "SIGTERM");
      assert.deepEqual(stopped, { signal, stderr: `easyfontkit: stopped by ${signal}, so no kit was made. The earlier kit in ${dir} is as it was.\n`, browserLeft: false, profiles: [] });
      assert.deepEqual(snapshot(dir), before);
    }
    const deaf = await stop(dir, null, "SIGTERM", false, true);
    assert.deepEqual(deaf, { signal: "SIGTERM", stderr: "", browserLeft: false, profiles: [] }, "a stop whose message nobody reads");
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
chrome.launch = async () => ({ name: "chrome", sandboxed: false, close: async () => {} });
chrome.openPage = async () => ({ crashing: null, crashed: null, lost: null, close() {} });
scan.scanPage = async () => made;
const { makeFontKit } = require(${JSON.stringify(path.join(lib, "kit.js"))});
const PAGE = "https://www.acme.com/";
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

test("a run whose folder it was started in is removed while the page is read, with the default --out or another that is not a full path, says that folder is gone and leaves nothing made, where it waited for a lock no run held and said another run was saving a kit there", { skip: noSignals }, () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-gonelater-"));
  try {
    // Loaded before the CLI: a browser and a page that stand in for real
    // ones, and a read of the page that removes the folder the run was
    // started in and gives a page of body text in Arial.
    const stub = path.join(parent, "stub.js");
    const lib = path.resolve(__dirname, "../skills/easyfontkit/scripts/lib");
    fs.writeFileSync(
      stub,
      `const chrome = require(${JSON.stringify(path.join(lib, "chrome.js"))});
const scan = require(${JSON.stringify(path.join(lib, "scan.js"))});
chrome.launch = async () => ({ name: "chrome", sandboxed: false, close: async () => {} });
chrome.openPage = async () => ({ crashing: null, crashed: null, lost: null, close() {} });
scan.scanPage = async () => {
  require("fs").rmdirSync(process.env.STARTED_IN);
  const face = { familyName: "Liberation Sans", postScriptName: "", custom: false, glyphs: 40, italicGlyphs: 0, weights: { 400: 40 }, stacks: { "Arial, sans-serif": 40 }, nodes: [] };
  return { pageUrl: "http://127.0.0.1:9/", first: "", answer: { status: 200, url: "http://127.0.0.1:9/" }, failed: null, left: "", stalled: null, title: "", challenge: "", roles: { body: [face] }, cut: [], files: [], skipped: [], refusedRead: [], unread: [], rules: [], faces: [], loaded: [], asked: [], labels: new Map(), tried: [] };
};
`,
    );
    for (const [args, tmp, end] of [
      [[], os.tmpdir(), "or give --out as a full path."],
      [["--out", "fonts/acme"], os.tmpdir(), "or give --out as a full path."],
      [[], "tmp", "or give --out and TMPDIR as full paths."],
    ]) {
      const startedIn = path.join(parent, "start");
      fs.mkdirSync(startedIn);
      const began = Date.now();
      const run = spawnSync(process.execPath, ["-r", stub, CLI, "http://127.0.0.1:9/", ...args], { cwd: startedIn, encoding: "utf8", env: { ...process.env, STARTED_IN: startedIn, TMPDIR: tmp }, timeout: 60_000 });
      assert.equal(run.status, 1, run.stderr);
      assert.ok(run.stderr.endsWith(`easyfontkit: The folder the run was started in is gone, so no kit was made. Run it from a folder that is there, ${end}\n`), run.stderr);
      assert.ok(Date.now() - began < 8_000, `the run took ${Date.now() - began} ms`);
      assert.deepEqual(fs.readdirSync(parent), ["stub.js"], "the folder made again for the kit is removed");
    }
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a read of the page that lost a style sheet with one of the four errors a connection closed under it gives makes no kit and names the sheet with its error, and one that lost a sheet with another error, or did not scroll the page to its end, makes the kit with notes that say so, where such a run named what the page gave without a word", () => {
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
chrome.launch = async () => ({ name: "chrome", sandboxed: false, close: async () => {} });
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
    for (const error of ["net::ERR_CONNECTION_CLOSED", "net::ERR_SOCKET_NOT_CONNECTED", "net::ERR_CERT_VERIFIER_CHANGED", "net::ERR_NETWORK_CHANGED"]) {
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
    fs.writeFileSync(stub, `require.cache[${JSON.stringify(lib)}] = { id: ${JSON.stringify(lib)}, filename: ${JSON.stringify(lib)}, loaded: true, children: [], exports: { normalizeUrl: (url) => url, stopRuns: () => [], makeFontKit: async () => ({ dir: "kit", kit: ${JSON.stringify(kit)}, unread: 1 }) } };\n`);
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
      ["bare", `exec ${shText(chrome)} "$@"\n`],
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

// Chrome tries an http address of a name under a public suffix over https
// first, and Chrome 156 and 157 turn their HTTPS-First mode on by themselves,
// which then shows its warning in place of a site that serves plain http
// only: a run on such a site stopped with "http://... led to https://...,
// which could not be opened (net::ERR_BLOCKED_BY_CLIENT)". The site here is
// the test's own server, at a name the browser maps to it, on every port,
// as the wrapper in the browser's place starts it with
// --host-resolver-rules, so its tries of https reach a server that speaks
// plain http alone. The run gives that switch a value of its own, and
// Chrome reads the last one it is given, so the wrapper's comes after the
// run's arguments and holds the run's rule as well. The wrapper turns
// HTTPS-First's own turn-on on too, as Chrome 155 leaves it off, so the
// test holds on each: the run's --disable-features still leaves it off, as
// Chrome takes a feature that both switches name as off.
test("a site that serves plain http only, at a name the browser tries over https first, is read at its http address, also with HTTPS-First's own turn-on on, as Chrome 156 and 157 have it", { skip: noBrowser || noSignals, timeout: 120_000 }, async (t) => {
  const site = await plainSite(t);
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-http-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const wrapper = path.join(parent, "chrome");
  fs.writeFileSync(wrapper, `#!/bin/sh\nexec ${shText(findChrome())} --enable-features=HttpsFirstBalancedModeAutoEnable "$@" ${shText(`--host-resolver-rules=MAP fonts.example.com 127.0.0.1:${site.port}, MAP update.googleapis.com ^NOTFOUND`)}\n`, { mode: 0o755 });
  const dir = path.join(parent, "kit");
  const cli = await run(["http://fonts.example.com/", "--out", dir, "--json"], { ...process.env, CHROME_PATH: wrapper });
  assert.equal(cli.status, 0, cli.stderr);
  const kit = JSON.parse(cli.stdout);
  assert.equal(kit.url, "http://fonts.example.com/");
  assert.deepEqual([kit.roles.heading.family, kit.roles.body.family], ["Acme Display", "Inter"]);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["FONTS.md", "files", "fonts.css", "fonts.json"]);
  assert.ok(site.tls() > 0, "the browser tried the address over https first");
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
    if (first) res.writeHead(302, { location: `https://127.0.0.1:${closing.address().port}/` }).end();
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
    const cli = await run([address, "--out", dir, "--json"]);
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
// resolver, no connection but to the test's server, no UDP sent, no QUIC
// session, and no request to another address that got further than the
// browser itself, where it ends as a request to the port Chrome sends
// nothing to (net::ERR_UNSAFE_PORT at http://127.0.0.1:9/, where the kit
// sends Google's accounts and the like) or to update.googleapis.com, which
// the kit gives no address (net::ERR_NAME_NOT_RESOLVED). UDP_CONNECT alone
// is allowed: Chrome looks whether the machine has a route over IPv6 with a
// UDP socket it sends nothing through. A Chrome that brings a new request
// of its own fails this test, and the message names the address, the
// browser and its version, as the log gives them, and where UDP went. A
// request still under way as the browser closes is told as cancelled, as
// Chrome 155 logged CANCELLED for it and ended it with no error, not as
// answered.
// A type of event the log does not know would be read as none at all, so
// each one read must be in the log's list of types.
test("the browser of a run asks the network for the page, what the page loads and the site's icon, and for nothing else of its own: it looks up no name, connects to the page's server alone, sends no UDP, starts no QUIC session, and its own requests end inside it", { skip: noBrowser || noSignals, timeout: 120_000 }, async (t) => {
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
    chrome = await launch({ width: 800, height: 600 });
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
  assert.ok(begun("TCP_CONNECT_ATTEMPT").some((event) => event.params && event.params.address === `127.0.0.1:${site.port}`), "the log holds the connection to the page's server");
  // Everything the log holds that it may not, the requests first, as they
  // name the address that was asked for, each without its query, which can
  // hold a key of Chrome's.
  const found = [];
  for (const begin of begun("REQUEST_ALIVE")) {
    const url = String(begin.params && begin.params.url);
    if (url.startsWith(origin)) continue;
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
  for (const event of begun("TCP_CONNECT_ATTEMPT")) if (!event.params || event.params.address !== `127.0.0.1:${site.port}`) found.push(`connected to ${event.params && event.params.address}`);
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

test("a web font the browser refuses, one from another site whose server sends no CORS header or one the page's own Content-Security-Policy keeps out, is named with its file's address, and a note says the browser refused it, with no advice to try again later", { skip: noBrowser }, async () => {
  // Another site: a server on another port is another origin. It sends the
  // same font once without a CORS header and once with one.
  const farFont = interAs({ names: { 1: "Far Font", 2: "Regular", 4: "Far Font", 6: "FarFont-Regular" } });
  const far = await serve({
    "/far.ttf": { type: "font/ttf", body: farFont },
    "/far-allowed.ttf": { type: "font/ttf", headers: { "access-control-allow-origin": "*" }, body: farFont },
  });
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

test("a web font from another site whose server answers with an error and sends no CORS header, as error pages often come, gets a note with that error, not one that says the browser refused it", { skip: noBrowser }, async () => {
  // Another site that is down for a while, as its error pages come without
  // the header CORS asks for, and one that sends that header with its error.
  const far = await serve({
    "/busy.ttf": { status: 503, body: "<h1>Service Unavailable</h1>" },
    "/gone.ttf": { status: 404, headers: { "access-control-allow-origin": "*" }, body: "<h1>Not Found</h1>" },
  });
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

test("a font file from another site with no CORS header that the page also preloads without crossorigin is in the kit from that preload, with no note that it was not usable, and its family's note says the browser refused it to the page's @font-face rule, not that it came too late", { skip: noBrowser }, async () => {
  // The preload is not held to CORS, so the browser gets the file, while
  // the @font-face rule's own request for that address is refused.
  const farFont = interAs({ names: { 1: "Far Font", 2: "Regular", 4: "Far Font", 6: "FarFont-Regular" } });
  const far = await serve({ "/far.ttf": { type: "font/ttf", body: farFont } });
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
  const chrome = await launch({ width: 1600, height: 900 });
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
  const chrome = await launch({ width: 1600, height: 900 });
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
  const chrome = await launch({ width: 1600, height: 900 });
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

test("a page whose process crashes while it is read, as the system ends one when the machine or a job held to a memory limit runs out of memory, ends the run at once with that, and the earlier kit stays, where the run waited for the page and then said it stopped answering", { skip: noBrowser || (process.platform !== "linux" && "a browser's processes are told on Linux only") }, async () => {
  // The renderers of the browser this process started: they descend from
  // it, and Chrome names their kind on their command line.
  const renderers = () => {
    const parentOf = new Map();
    for (const name of fs.readdirSync("/proc").filter((one) => /^\d+$/.test(one))) {
      try {
        const stat = fs.readFileSync(`/proc/${name}/stat`, "utf8");
        parentOf.set(Number(name), Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]));
      } catch {
        // Gone.
      }
    }
    const mine = (pid) => {
      for (let at = pid, i = 0; at > 1 && i < 50; at = parentOf.get(at), i++) if (at === process.pid) return true;
      return false;
    };
    return [...parentOf.keys()].filter((pid) => {
      try {
        return mine(pid) && fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("--type=renderer");
      } catch {
        return false;
      }
    });
  };
  let killed = 0;
  const server = http.createServer((req, res) => {
    if (req.url === "/crash") {
      for (const pid of renderers()) {
        try {
          process.kill(pid, "SIGKILL");
          killed++;
        } catch {
          // Gone already.
        }
      }
      return void res.writeHead(204).end();
    }
    res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><html><head><title>Crash</title></head><body><h1>A heading</h1><p>Body text that is read once the page has loaded.</p><script>addEventListener("load", () => fetch("/crash"))</script></body></html>`);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = normalizeUrl(`http://127.0.0.1:${server.address().port}/`);
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-crash-"));
  const dir = path.join(parent, "kit");
  earlierKitIn(dir);
  const before = snapshot(dir);
  try {
    const started = Date.now();
    await assert.rejects(makeFontKit(url, { dir, timeLimit: 120_000 }), {
      message: `The browser's page crashed while ${url} was read, so no kit was made. A page can crash when it runs out of memory, as one that loads very large files on a machine or in a job held to a memory limit, or one whose own scripts use more than the browser gives a page, or when it holds more than the browser can handle.`,
    });
    assert.ok(killed > 0, "a renderer was killed");
    assert.ok(Date.now() - started < 30_000, `the run took ${Date.now() - started} ms`);
    assert.deepEqual(snapshot(dir), before);
  } finally {
    server.closeAllConnections();
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a page that crashes is said at once, before its browser is closed, and a stop that comes once it has crashed says it crashed, where the run said it was stopped by the signal when the stop came while the browser was closed, as a job held to a memory limit can be stopped right after its page is ended", { skip: noSignals }, async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-crashstop-"));
  try {
    // Loaded before the CLI: a stand-in for the browser whose close takes
    // three seconds, and whose page crashes 100 ms after it is opened. Its
    // calls fail then, or, held, wait for good, as when a run is between
    // two calls, the process kept going as the browser's pipe keeps it.
    const stub = path.join(parent, "stub.js");
    fs.writeFileSync(
      stub,
      `const chrome = require(${JSON.stringify(path.resolve(__dirname, "../skills/easyfontkit/scripts/lib/chrome.js"))});
chrome.launch = async () => ({ name: "chrome", sandboxed: false, close: () => new Promise((resolve) => setTimeout(resolve, 3000)) });
chrome.openPage = async () => {
  const crashing = new Promise((resolve) => setTimeout(() => resolve(Object.assign(new Error("The browser's page crashed."), { crashed: true })), 100));
  return { crashing, crashed: null, lost: null, on() {}, onFrame() {}, close() {}, send: () => (process.env.HELD ? new Promise(() => setInterval(() => {}, 1000)) : crashing.then((err) => Promise.reject(err))) };
};
`,
    );
    const said = "easyfontkit: The browser's page crashed while http://127.0.0.1:9/ was read, so no kit was made. A page can crash when it runs out of memory, as one that loads very large files on a machine or in a job held to a memory limit, or one whose own scripts use more than the browser gives a page, or when it holds more than the browser can handle.\n";
    // Stopped by SIGTERM a second after it started, or, with stop false, left
    // to end by itself.
    const stopped = (env, stop = true) =>
      new Promise((resolve) => {
        const child = spawn(process.execPath, ["-r", stub, CLI, "http://127.0.0.1:9/", "--out", path.join(parent, "kit")], { env: { ...process.env, ...env }, stdio: ["ignore", "ignore", "pipe"] });
        let stderr = "";
        child.stderr.on("data", (chunk) => (stderr += chunk));
        const timer = stop ? setTimeout(() => child.kill("SIGTERM"), 1_000) : null;
        child.on("close", (status, signal) => {
          clearTimeout(timer);
          resolve({ status, signal, stderr });
        });
      });
    // The crash is said before the browser is closed, and the run ends with
    // 1 once its browser is closed, or at a stop that comes while it closes,
    // which ends the process with the run's own exit code, 1, where it ended
    // with 0 as a run that had made its kit.
    const first = await stopped({});
    assert.deepEqual(first, { status: 1, signal: null, stderr: said });
    const alone = await stopped({}, false);
    assert.deepEqual(alone, { status: 1, signal: null, stderr: said });
    // A stop that comes while the run waits, once the page has crashed.
    const held = await stopped({ HELD: "1" });
    assert.deepEqual(held, { status: null, signal: "SIGTERM", stderr: said });
    assert.equal(fs.existsSync(path.join(parent, "kit")), false);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a run stopped while it reads the page, by a stop or by Ctrl-\\ sent to its process group, leaves the earlier kit as it was, ends its browser with its crash handler, leaves no crash report and ends by the signal", { skip: noBrowser || noSignals }, async () => {
  const { server, origin } = await serve({
    "/": { body: `<!doctype html><html><head><title>Stalls</title><link rel="stylesheet" href="/held.css"></head><body><h1>Stalls</h1><p>A style sheet that never comes.</p></body></html>` },
    "/held.css": { hold: true },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-stop-"));
  let child;
  try {
    // Ctrl-\ reaches the browser's processes too, and Chrome takes it as a
    // crash: each one asks its crash handler, which Chrome starts apart from
    // them, for a report. Told on Linux only.
    for (const signal of ["SIGTERM", ...(process.platform === "linux" ? ["SIGQUIT"] : [])]) {
      const dir = path.join(parent, `kit-${signal}`);
      // A home and a temp folder of the run's own, so whatever Chrome leaves
      // in them is seen. A longer path than the test's own temp folder can be
      // too long for the socket Chrome makes in it.
      const home = path.join(parent, `home-${signal}`);
      const tmp = path.join(parent, `tmp-${signal}`);
      fs.mkdirSync(home);
      fs.mkdirSync(tmp);
      earlierKitIn(dir);
      const before = snapshot(dir);
      // In a process group of its own, as makersmcp runs a kit and a terminal
      // runs a command. The stop goes to the whole group, as Ctrl-C, Ctrl-\
      // and makersmcp's cancel send it, and a second copy to the kit, as npm
      // and makersmcp's supervisor pass it on.
      child = spawn(process.execPath, [CLI, origin, "--out", dir], { detached: true, stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, HOME: home, TMPDIR: tmp } });
      let stderr = "";
      const ended = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
      const opened = new Promise((resolve) => child.stderr.on("data", (chunk) => /Opening/.test((stderr += chunk)) && resolve()));
      await Promise.race([opened, ended]);
      assert.match(stderr, /Opening/);
      const mine = fs.readdirSync(tmp).filter((name) => name.startsWith("easyfontkit-chrome-"));
      assert.equal(mine.length, 1);
      await sleep(1500);
      // Chrome's socket folder, which it removes only when it quits. On Linux
      // the profile links to it from the start, from inside the profile when
      // the temp folder's path is long.
      let socket = "";
      try {
        const profile = path.join(tmp, mine[0]);
        socket = path.dirname(path.resolve(profile, fs.readlinkSync(path.join(profile, "SingletonSocket"))));
      } catch (err) {
        if (process.platform === "linux") throw err;
      }
      process.kill(-child.pid, signal);
      await sleep(20);
      try {
        process.kill(child.pid, signal);
      } catch {
        // Ended already.
      }
      const end = await ended;
      assert.equal(end.signal, signal);
      assert.ok(stderr.endsWith(`\neasyfontkit: stopped by ${signal}, so no kit was made. The earlier kit in ${dir} is as it was.\n`), stderr);
      assert.deepEqual(snapshot(dir), before, signal);
      // Nothing that names the profile, as the browser's processes do, or the
      // home, as a crash handler that keeps its reports there does.
      const left = () => spawnSync("ps", ["-A", "-o", "args="], { encoding: "utf8" }).stdout.split("\n").filter((line) => line.includes(mine[0]) || line.includes(home));
      for (let i = 0; i < 150 && left().length; i++) await sleep(20);
      assert.deepEqual(left(), [], signal);
      assert.deepEqual(fs.readdirSync(tmp), [], `no browser profile left after ${signal}`);
      if (socket) assert.equal(fs.existsSync(socket), false, "no socket folder left");
      if (process.platform === "linux") {
        const reports = spawnSync("find", [home, "-name", "Crash Reports", "-o", "-name", "*.dmp"], { encoding: "utf8" }).stdout.trim();
        assert.equal(reports, "", `no crash reports in the home after ${signal}`);
      }
    }
  } finally {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // Nothing of its group is left.
    }
    server.close();
    fs.rmSync(parent, { recursive: true, force: true, maxRetries: 5 });
  }
});

// The processes still running, zombies aside, whose command line holds the
// given text, from /proc on Linux.
function naming(text) {
  const found = [];
  for (const pid of fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      if (/^[ZX]/.test(stat.slice(stat.lastIndexOf(")") + 2))) continue;
      if (fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(text)) found.push(Number(pid));
    } catch {
      // Gone, or not this user's.
    }
  }
  return found;
}

test("a run killed outright leaves no browser running: the browser and its crash handler quit once the pipe it is driven through closes, and only its profile stays in the temp folder", { skip: noBrowser || noSignals || (process.platform !== "linux" && "a browser's processes are told from /proc on Linux only") }, async () => {
  const { server, origin } = await serve({
    "/": { body: `<!doctype html><html><head><title>Stalls</title><link rel="stylesheet" href="/held.css"></head><body><h1>Stalls</h1><p>A style sheet that never comes.</p></body></html>` },
    "/held.css": { hold: true },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-killed-"));
  // A temp folder and a home of the run's own: Chrome makes its socket
  // folder in that temp folder, and its crash handler names the profile.
  const tmp = path.join(parent, "tmp");
  const home = path.join(parent, "home");
  fs.mkdirSync(tmp);
  fs.mkdirSync(home);
  let child;
  try {
    child = spawn(process.execPath, [CLI, origin, "--out", path.join(parent, "kit")], { detached: true, stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, HOME: home, TMPDIR: tmp } });
    let stderr = "";
    const ended = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
    const opened = new Promise((resolve) => child.stderr.on("data", (chunk) => /Opening/.test((stderr += chunk)) && resolve()));
    await Promise.race([opened, ended]);
    assert.match(stderr, /Opening/);
    const [profile, ...others] = fs.readdirSync(tmp).filter((name) => name.startsWith("easyfontkit-chrome-"));
    assert.ok(profile && !others.length, "one profile");
    assert.ok(naming(profile).length, "the browser runs");
    // The kit alone, as kill -9 ends it: none of its handlers runs.
    process.kill(child.pid, "SIGKILL");
    assert.deepEqual(await ended, { code: null, signal: "SIGKILL" });
    for (let waited = 0; waited < 5_000 && naming(profile).length; waited += 50) await sleep(50);
    assert.deepEqual(naming(profile), [], "no process names the profile");
    assert.deepEqual(fs.readdirSync(tmp), [profile], "the profile alone stays in the temp folder");
    assert.equal(fs.existsSync(path.join(parent, "kit")), false);
  } finally {
    // Whatever of the run is left: its group, and anything that names its
    // folders, as a crash handler in a session of its own does.
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // Nothing of its group is left.
    }
    for (const pid of naming(parent)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Gone already.
      }
    }
    server.close();
    fs.rmSync(parent, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("a page that waits for a style sheet that never comes draws nothing and is refused, naming the style sheet, and the earlier kit stays", { skip: noBrowser }, async () => {
  const { server, origin } = await serve({
    "/": { body: `<!doctype html><html><head><title>Stalls</title><link rel="stylesheet" href="/held.css"></head><body><h1>Stalls</h1><p>A style sheet that never comes.</p></body></html>` },
    "/held.css": { hold: true },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-stalls-"));
  const dir = path.join(parent, "kit");
  try {
    earlierKitIn(dir);
    const before = snapshot(dir);
    const started = Date.now();
    await assert.rejects(makeFontKit(origin, { dir, timeLimit: 60_000 }), {
      message: `${origin}/ stayed blank: it waits for its style sheet ${origin}/held.css, which did not come, so no kit was made. Try again later, or check the page in a normal browser.`,
    });
    assert.ok(Date.now() - started < 40_000, `refused after ${Date.now() - started} ms`);
    assert.deepEqual(snapshot(dir), before);
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// Pages styled in the page itself that also link /held.css, which the server
// never answers, and whose window has nothing below it: an app shell whose
// html and body hide what overflows them, its content 3,000 pixels high in an
// element that fills the window (/shell), and a short page whose window does
// not scroll, with a panel 600 pixels high that scrolls 3,000 (/panel). The
// walk sends neither page a wheel on its way down: it steps the element by
// its scrollTop in easyfontkit's own world, which does not wait for the page
// to draw. The wheel that follows the walk, up at the window's left edge,
// does, so the run is refused as for any page that waits for a style sheet
// that never comes. On Chrome 155 0.1.6 refused both; without that wheel
// each was read as it stood, and its kit named Times New Roman, the
// browser's default, for the heading and the body, with only the note that
// the sheet did not load.
test("a page that waits for a style sheet that never comes is refused, and the earlier kit stays, also where its window has nothing below it and its content scrolls in a large element, as in an app shell or a short page with a panel that scrolls", { skip: noBrowser, timeout: 120_000 }, async (t) => {
  const stall = (style, body) => ({ body: `<!doctype html><html><head><meta charset="utf-8"><title>Stalls</title><link rel="stylesheet" href="/held.css"><style>${style}</style></head><body>${body}</body></html>` });
  const { server, origin } = await serve({
    "/shell": stall("html, body { overflow: hidden; height: 100%; margin: 0; } #app { height: 100%; overflow: auto; }", '<div id="app"><h1>Stalls</h1><p>A style sheet that never comes.</p><div style="height:3000px"></div><p>The end.</p></div>'),
    "/panel": stall("html, body { margin: 0; } #panel { height: 600px; overflow: auto; }", '<h1>Stalls</h1><p>A style sheet that never comes.</p><div id="panel"><div style="height:3000px">Panel</div></div>'),
    "/held.css": { hold: true },
  });
  t.after(() => server.close());
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-stallshell-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  for (const route of ["/shell", "/panel"]) {
    const dir = path.join(parent, route.slice(1));
    earlierKitIn(dir);
    const before = snapshot(dir);
    await assert.rejects(makeFontKit(`${origin}${route}`, { dir, timeLimit: 60_000 }), {
      message: `${origin}${route} stayed blank: it waits for its style sheet ${origin}/held.css, which did not come, so no kit was made. Try again later, or check the page in a normal browser.`,
    }, route);
    assert.deepEqual(snapshot(dir), before, `${route}: the earlier kit stays`);
  }
});

// The servers below cut a style sheet's connection once the page is in. One
// ends every connection as it begins, so a sheet at an https address of it
// fails with net::ERR_CONNECTION_CLOSED, one of the four errors a connection
// closed under it gives (CLOSED_UNDER in chrome.js), as when an address of
// the machine changes after the page came. The other reads the sheet's
// request and ends the connection with no answer, which Chrome 155 tells as
// net::ERR_EMPTY_RESPONSE, which is not one of them. Either way Chrome 155
// drew the page in its default fonts, and 0.1.6 named those with no note.
test("a page that lost a style sheet while it was read, its connection closed under it, gets no kit and the run names the least such sheet by address with its error, whatever order the page asked for them in, and one that lost a sheet with another error gets its kit with a note that names it, where both named the browser's default fonts and said nothing", { skip: noBrowser, timeout: 120_000 }, async (t) => {
  const closing = net.createServer((socket) => {
    socket.on("error", () => {});
    socket.on("data", () => {});
    socket.end();
  });
  await new Promise((resolve) => closing.listen(0, "127.0.0.1", resolve));
  t.after(() => closing.close());
  const empty = net.createServer((socket) => {
    socket.on("error", () => {});
    let got = "";
    socket.on("data", (chunk) => {
      got += chunk;
      if (got.includes("\r\n\r\n")) socket.end();
    });
  });
  await new Promise((resolve) => empty.listen(0, "127.0.0.1", resolve));
  t.after(() => empty.close());
  const linking = (...sheets) => ({ body: `<!doctype html><html><head><meta charset="utf-8"><title>Sheets</title>${sheets.map((sheet) => `<link rel="stylesheet" href="${sheet}">`).join("")}</head><body><h1>Sheets</h1><p>A page whose style sheets do not come.</p></body></html>` });
  const [a, b] = ["a.css", "b.css"].map((name) => `https://127.0.0.1:${closing.address().port}/${name}`);
  const unanswered = `http://127.0.0.1:${empty.address().port}/site.css`;
  const { server, origin } = await serve({ "/ab": linking(a, b), "/ba": linking(b, a), "/empty": linking(unanswered) });
  t.after(() => server.close());
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-lostsheet-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  for (const name of ["ab", "ba"]) {
    const dir = path.join(parent, name);
    await assert.rejects(makeFontKit(`${origin}/${name}`, { dir }), {
      message: `${origin}/${name} lost its style sheet ${a} while it was read (net::ERR_CONNECTION_CLOSED), so no kit was made: read without it, the page may not draw the fonts it asks for. Try again, or check the page in a normal browser.`,
    });
    assert.equal(fs.existsSync(dir), false, "nothing was written");
  }
  const { kit } = await makeFontKit(`${origin}/empty`, { dir: path.join(parent, "empty") });
  assert.deepEqual(kit.notes, [`The style sheet ${unanswered} did not load while the page was read (net::ERR_EMPTY_RESPONSE): fonts it asks for may be missing from the kit.`]);
});

// A server that ends every connection as it begins, so a style sheet at an
// https address of it fails with net::ERR_CONNECTION_CLOSED, one of the four
// errors a connection closed under it gives, and how many connections it
// got.
async function closingServer(t) {
  const closing = net.createServer((socket) => {
    closing.got = (closing.got || 0) + 1;
    socket.on("error", () => {});
    socket.on("data", () => {});
    socket.end();
  });
  await new Promise((resolve) => closing.listen(0, "127.0.0.1", resolve));
  t.after(() => closing.close());
  return { closing, at: (name) => `https://127.0.0.1:${closing.address().port}/${name}` };
}

// Pages whose headings are in Arial and whose body text is in Georgia by the
// rules of a style element, with what more the given head and body hold.
const PLAIN_RULES = "<style>body{font-family:Georgia,serif}h1{font-family:Arial,sans-serif}</style>";
const plainPage = (head = "", body = "") => ({ body: `<!doctype html><html><head><meta charset="utf-8"><title>Sheets</title>${PLAIN_RULES}${head}</head><body><h1>Sheets</h1><p>A page whose fonts come from its own style element.</p>${body}</body></html>` });

// Measured in Chrome 155: the browser asked for a print sheet, an alternate
// one, one whose media the window of 1600 by 900 does not match, a preload,
// a sheet an @import for print in a sheet of the page's origin names, and one
// an @import in a print sheet of another origin names, each as a request of
// the type Stylesheet of the page's own document, as it did for a sheet a
// script links. A page can switch a print sheet or a preload on once it
// loads, by its link's own load handler or by a load listener of the
// document in the capture phase, and none of them is passed over.
test("a style sheet of the page lost with its connection closed under it makes no kit whatever asked for it and whether or not the page applies it on screen: a print link, an alternate link, a link whose media the window does not match, a preload that its own load handler or a load listener of the document in the capture phase would switch on, an @import for print in a sheet of the page's origin, an @import in a print sheet of another origin and a link a script adds, where every case made the kit the page gives without the sheet", { skip: noBrowser, timeout: 240_000 }, async (t) => {
  const { at } = await closingServer(t);
  const link = (href, more = "") => `<link rel="stylesheet" href="${href}"${more}>`;
  const css = (body) => ({ type: "text/css", body });
  // A sheet of another origin, as one of another port is, which the page
  // links without leave to read its rules.
  const other = await serve({ "/far.css": css(`@import url("${at("far-child.css")}");`) });
  t.after(() => other.server.close());
  const { server, origin } = await serve({
    "/print": plainPage(link(at("print.css"), ' media="print"')),
    "/alternate": plainPage(`<link rel="alternate stylesheet" title="Other" href="${at("alternate.css")}">`),
    "/narrow": plainPage(link(at("narrow.css"), ' media="(max-width: 1px)"')),
    "/preload": plainPage(`<link rel="preload" as="style" id="pp" href="${at("preload.css")}"><script>document.getElementById("pp").onload = function () { this.rel = "stylesheet"; };</script>`),
    "/capture": plainPage(`<script>document.addEventListener("load", (event) => { const link = event.target; if (link.rel === "preload" && link.as === "style") link.rel = "stylesheet"; }, true);</script><link rel="preload" as="style" href="${at("capture.css")}">`),
    "/importprint": plainPage(link("/parent-print.css")),
    "/parent-print.css": css(`@import url("${at("child-print.css")}") print;`),
    "/farprint": plainPage(link(`${other.origin}/far.css`, ' media="print"')),
    "/made": plainPage("", `<script>const made = document.createElement("link"); made.rel = "stylesheet"; made.href = ${JSON.stringify(at("made.css"))}; document.head.append(made);</script>`),
  });
  t.after(() => server.close());
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-anysheet-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  // What each run ended with, every page read before any is judged, so that
  // a failure names each kind of sheet that was passed over.
  const wanted = {};
  const found = {};
  const written = [];
  for (const [name, sheet] of [
    ["print", at("print.css")],
    ["alternate", at("alternate.css")],
    ["narrow", at("narrow.css")],
    ["preload", at("preload.css")],
    ["capture", at("capture.css")],
    ["importprint", at("child-print.css")],
    ["farprint", at("far-child.css")],
    ["made", at("made.css")],
  ]) {
    const dir = path.join(parent, name);
    wanted[name] = `${origin}/${name} lost its style sheet ${sheet} while it was read (net::ERR_CONNECTION_CLOSED), so no kit was made: read without it, the page may not draw the fonts it asks for. Try again, or check the page in a normal browser.`;
    found[name] = await makeFontKit(`${origin}/${name}`, { dir }).then(
      ({ kit }) => `a kit of ${kit.families.map(({ name: family }) => family).join(", ")}`,
      (err) => err.message,
    );
    if (fs.existsSync(dir)) written.push(name);
  }
  assert.deepEqual(found, wanted);
  assert.deepEqual(written, [], "nothing was written");
});

// A page that links a print sheet from its load event, whose server holds
// the sheet, so that it is still on its way when the read ends, and one
// whose own Content-Security-Policy keeps out a sheet of another origin,
// which Chrome 155 told as failed with no error text and the blocked reason
// csp. Then a sheet of another origin linked with crossorigin, whose server
// sends no Access-Control-Allow-Origin, which CORS refuses, and one served
// as text/plain with nosniff, which ORB blocks: Chrome 155 told the first as
// failed with net::ERR_FAILED and a CORS error, the second with
// net::ERR_BLOCKED_BY_ORB, neither with a blocked reason.
test("a style sheet still on its way when the read ends is noted as one that did not load, and one the page's own Content-Security-Policy keeps out, one CORS refuses and one ORB blocks are not, as every visitor's browser keeps them out, where none got a note", { skip: noBrowser, timeout: 120_000 }, async (t) => {
  const other = await serve({
    "/kept-out.css": { type: "text/css", body: "h1{font-family:Verdana,sans-serif}" },
    "/no-cors.css": { type: "text/css", body: "h1{font-family:Verdana,sans-serif}" },
    "/plain.css": { type: "text/plain", headers: { "x-content-type-options": "nosniff" }, body: "h1{font-family:Verdana,sans-serif}" },
  });
  t.after(() => other.server.close());
  const { server, origin } = await serve({
    "/plain": plainPage(),
    "/coming": plainPage("", '<script>addEventListener("load", () => { const link = document.createElement("link"); link.rel = "stylesheet"; link.media = "print"; link.href = "/held.css"; document.head.append(link); });</script>'),
    "/held.css": { hold: true },
    "/policy": plainPage(`<meta http-equiv="Content-Security-Policy" content="style-src 'self' 'unsafe-inline'"><link rel="stylesheet" href="${other.origin}/kept-out.css">`),
    "/cors": plainPage(`<link rel="stylesheet" crossorigin href="${other.origin}/no-cors.css">`),
    "/orb": plainPage(`<link rel="stylesheet" href="${other.origin}/plain.css">`),
  });
  t.after(() => server.close());
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-coming-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const read = async (name) => {
    const { kit } = await makeFontKit(`${origin}/${name}`, { dir: path.join(parent, name) });
    return { roles: kit.roles, families: kit.families, notes: kit.notes };
  };
  const plain = await read("plain");
  assert.deepEqual(plain.notes, []);
  assert.deepEqual(await read("coming"), { ...plain, notes: [`The style sheet ${origin}/held.css did not load while the page was read: fonts it asks for may be missing from the kit.`] });
  assert.deepEqual(await read("policy"), plain);
  assert.deepEqual(await read("cors"), plain);
  assert.deepEqual(await read("orb"), plain);
});

test("a bot check served instead of the page that lost a style sheet with its connection closed under it is told as a bot check, as 0.1.6 told it", { skip: noBrowser }, async (t) => {
  const { at } = await closingServer(t);
  const { server, origin } = await serve({ "/": { body: `<!doctype html><html><head><title>Just a moment...</title><link rel="stylesheet" href="${at("check.css")}"></head><body><p>Checking your browser.</p></body></html>` } });
  t.after(() => server.close());
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-checklost-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  await assert.rejects(makeFontKit(origin, { dir: path.join(parent, "kit") }), {
    message: `${origin}/ answered with a bot check ("Just a moment...") instead of its page, so no kit was made. Open the site in a normal browser and try again later.`,
  });
});

// A page three screens high whose scroll, once the walk has brought it back
// to the top, starts a font the server holds and then adds a style sheet at
// the given address a second later: the read waits for the font, so the
// sheet is lost after the walk and before the read ends. The font is
// answered, with 404, only once the sheet's server has been reached and a
// second more has passed, so the read cannot end before the sheet is lost.
function lateSheetPage(sheet) {
  return {
    body: `<!doctype html><html><head><meta charset="utf-8"><title>Late</title>${PLAIN_RULES}</head><body><h1>Late</h1><p>A page that adds a style sheet once it is scrolled back to its top.</p><div style="height:2700px"></div><p>End.</p><script>
let most = 0;
addEventListener("scroll", () => {
  most = Math.max(most, scrollY);
  if (scrollY !== 0 || most === 0 || window.late) return;
  window.late = true;
  const face = new FontFace("Late", "url(/late.woff2)");
  document.fonts.add(face);
  face.load().catch(() => {});
  setTimeout(() => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = ${JSON.stringify(sheet)};
    document.head.append(link);
  }, 1000);
});
</script></body></html>`,
  };
}

// The page of lateSheetPage at the address the promise gives, its font held
// until the sheet's server has been reached (reached, how many times it was
// so far) and a second more has passed, five seconds at most.
async function lateSheetSite(t, sheet, reached) {
  const held = [];
  const server = http.createServer((req, res) => {
    if (req.url === "/") return void res.writeHead(200, { "content-type": "text/html" }).end(lateSheetPage(sheet).body);
    if (req.url !== "/late.woff2") return void res.writeHead(404).end();
    const before = reached();
    const until = Date.now() + 4_000;
    const timer = setInterval(() => {
      if (reached() === before && Date.now() < until) return;
      clearInterval(timer);
      setTimeout(() => res.writeHead(404).end(), 1_000);
    }, 50);
    held.push(timer);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    held.forEach(clearInterval);
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${server.address().port}/`;
}

test("a style sheet lost after the walk down the page, while the read still waits for a font, makes no kit when its connection was closed under it, as the check comes at the end of the read, where the kit said nothing of it", { skip: noBrowser, timeout: 120_000 }, async (t) => {
  const { closing, at } = await closingServer(t);
  const page = await lateSheetSite(t, at("late.css"), () => closing.got || 0);
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-latesheet-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const dir = path.join(parent, "kit");
  await assert.rejects(makeFontKit(page, { dir }), {
    message: `${page} lost its style sheet ${at("late.css")} while it was read (net::ERR_CONNECTION_CLOSED), so no kit was made: read without it, the page may not draw the fonts it asks for. Try again, or check the page in a normal browser.`,
  });
  assert.equal(fs.existsSync(dir), false, "nothing was written");
});

test("a style sheet lost after the walk down the page, while the read still waits for a font, with an error that leaves a kit is noted in it, as the check comes at the end of the read, where the kit said nothing of it", { skip: noBrowser, timeout: 120_000 }, async (t) => {
  // Reads a request and ends the connection with no answer, which Chrome
  // 155 told as net::ERR_EMPTY_RESPONSE.
  const empty = net.createServer((socket) => {
    socket.on("error", () => {});
    let got = "";
    socket.on("data", (chunk) => {
      got += chunk;
      if (!got.includes("\r\n\r\n")) return;
      empty.got = (empty.got || 0) + 1;
      socket.end();
    });
  });
  await new Promise((resolve) => empty.listen(0, "127.0.0.1", resolve));
  t.after(() => empty.close());
  const unanswered = `http://127.0.0.1:${empty.address().port}/late.css`;
  const page = await lateSheetSite(t, unanswered, () => empty.got || 0);
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-latesheet-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const { kit } = await makeFontKit(page, { dir: path.join(parent, "kit") });
  assert.deepEqual(
    kit.notes.filter((note) => note.startsWith("The style sheet")),
    [`The style sheet ${unanswered} did not load while the page was read (net::ERR_EMPTY_RESPONSE): fonts it asks for may be missing from the kit.`],
  );
});

test("a page that keeps the wheel from moving it gets no note on the walk when the run is short of time before its first step, as it gets none with time enough, and one the wheel can move is said to have run short, where neither got a note", { skip: noBrowser, timeout: 120_000 }, async (t) => {
  // Pages exactly 18,000 pixels high in a window 900 high; one whose html
  // hides what overflows it, and one whose body does, with html leaving both
  // ways visible, so that the window takes the body's overflow.
  const page = (more) => ({ body: `<!doctype html><html><head><meta charset="utf-8"><title>Tall</title>${PLAIN_RULES}<style>html,body,h1,p{margin:0}body{height:18000px}${more}</style></head><body><h1>Tall</h1><p>A page higher than the window.</p></body></html>` });
  const { server, origin } = await serve({ "/still": page("html{overflow:hidden}"), "/still-body": page("body{overflow:hidden}"), "/moves": page("") });
  t.after(() => server.close());
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-still-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  // The least time a run is given, as by --timeout 30, which leaves the walk
  // less than the 30 s it keeps for reading the page.
  const still = await makeFontKit(`${origin}/still`, { dir: path.join(parent, "still"), timeLimit: 30_000 });
  assert.deepEqual(still.kit.notes, []);
  const stillBody = await makeFontKit(`${origin}/still-body`, { dir: path.join(parent, "still-body"), timeLimit: 30_000 });
  assert.deepEqual(stillBody.kit.notes, [], "a page whose body hides what overflows it");
  const moves = await makeFontKit(`${origin}/moves`, { dir: path.join(parent, "moves"), timeLimit: 30_000 });
  assert.deepEqual(moves.kit.notes, ["The run's time ran short before the page was scrolled to its end (read down to 900 of 18,000 pixels): fonts used only further down may be missing from the kit. Give it more time with --timeout."]);
});

// An app shell as many are: html and body hide what overflows them, and the
// content scrolls in an element that fills the window. A script adds a code
// block in a web font once a mark 6,000 pixels down that element comes into
// view, as pages that render their sections on the way down do. On Chrome
// 155 the kit of such a page had no code role, no file of its font and no
// note, where the same content in a page whose window scrolls gave both.
// The element can stand in an open shadow root, as Ionic's ion-content has
// its scroller: with the content slotted into it (/slotted), with a spacer in
// the shadow root of an element inside it (/nested), or in the shadow root
// of an element that stands in the shadow root of the page's element
// (/deep); or the page's own element scrolls and holds an element whose
// shadow root holds the spacer (/host-out). The walk looks for the large
// elements that scroll in the document and in every open shadow root in it,
// and without the look into shadow roots it found none of /slotted, /nested
// and /deep on Chrome 155. In /shell-pre the element holds a block of code
// 300 pixels high with 3,000 inside across the window's middle at the first
// step, too small to be walked: the element is walked past it to its end, so
// the code block the script adds is in the kit, while the code role stays
// the browser's monospace that the block's lines are drawn in.
test("a page that scrolls in an element filling the window, in the page or in an open shadow root, is walked in that element, so a code block its script adds on the way down, in a web font, is in the kit, as it is where the window scrolls, where it was missing and nothing said so", { skip: noBrowser, timeout: 120_000 }, async (t) => {
  const mono = interAs({ names: { 1: "Probe Mono", 2: "Regular", 4: "Probe Mono Regular", 6: "ProbeMono-Regular" } });
  const lazy = `<script>new IntersectionObserver((entries, observer) => { if (!entries.some((entry) => entry.isIntersecting)) return; observer.disconnect(); const code = document.createElement("code"); code.style.fontFamily = '"Probe Mono", monospace'; code.textContent = "const answer = 42;"; const pre = document.createElement("pre"); pre.append(code); document.getElementById("s").append(pre); }).observe(document.getElementById("s"));</script>`;
  const page = (shell) => ({ body: `<!doctype html><html><head><meta charset="utf-8"><title>Lazy</title>${PLAIN_RULES}<style>@font-face { font-family: "Probe Mono"; src: url("/m.ttf") format("truetype"); }${shell ? "html, body { overflow: hidden; height: 100%; margin: 0; }" : ""}</style></head><body><div style="${shell ? "height:100%;overflow:auto" : ""}"><h1>Lazy</h1><p>The code comes further down.</p><div style="height:6000px"></div><div id="s"></div></div>${lazy}</body></html>` });
  // An element with an open shadow root that holds the given markup.
  const define = (name, inside) => `<script>customElements.define(${JSON.stringify(name)}, class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: "open" }).innerHTML = ${JSON.stringify(inside)}; } });</script>`;
  const scroller = (inside) => `<div style="height:100%;overflow-y:auto">${inside}</div>`;
  const shadowPage = (body) => ({ body: `<!doctype html><html><head><meta charset="utf-8"><title>Lazy</title>${PLAIN_RULES}<style>@font-face { font-family: "Probe Mono"; src: url("/m.ttf") format("truetype"); }html, body { overflow: hidden; height: 100%; margin: 0; } app-content, app-spacer, app-root { display: block; } app-content, app-root { height: 100%; }</style></head><body>${body}${lazy}</body></html>` });
  const slotted = shadowPage(`${define("app-content", scroller("<slot></slot>"))}<app-content><h1>Lazy</h1><p>The code comes further down.</p><div style="height:6000px"></div><div id="s"></div></app-content>`);
  const nested = shadowPage(`${define("app-spacer", '<div style="height:6000px"></div>')}${define("app-content", scroller('<slot name="top"></slot><app-spacer></app-spacer><slot></slot>'))}<app-content><div slot="top"><h1>Lazy</h1><p>The code comes further down.</p></div><div id="s"></div></app-content>`);
  const deep = shadowPage(`${define("app-layout", scroller('<slot name="top"></slot><div style="height:6000px"></div><slot></slot>'))}${define("app-root", '<style>app-layout { display: block; height: 100%; }</style><app-layout><slot name="top" slot="top"></slot><slot></slot></app-layout>')}<app-root><div slot="top"><h1>Lazy</h1><p>The code comes further down.</p></div><div id="s"></div></app-root>`);
  const hostOut = shadowPage(`${define("app-spacer", '<div style="height:6000px"></div>')}<div style="height:100%;overflow:auto"><h1>Lazy</h1><p>The code comes further down.</p><app-spacer></app-spacer><div id="s"></div></div>`);
  const block = `<pre style="max-height:300px;overflow:auto;margin:0">${Array.from({ length: 200 }, (_, i) => `line ${i} of a long block`).join("\n")}</pre>`;
  const shellPre = { body: `<!doctype html><html><head><meta charset="utf-8"><title>Lazy</title>${PLAIN_RULES}<style>@font-face { font-family: "Probe Mono"; src: url("/m.ttf") format("truetype"); }html, body { overflow: hidden; height: 100%; margin: 0; } body > div { padding: 0 8px; }</style></head><body><div style="height:100%;overflow:auto"><h1>Lazy</h1><p>The code comes further down.</p><div style="height:200px"></div>${block}<div style="height:6000px"></div><div id="s"></div></div>${lazy}</body></html>` };
  const { server, origin } = await serve({ "/shell": page(true), "/window": page(false), "/slotted": slotted, "/nested": nested, "/deep": deep, "/host-out": hostOut, "/shell-pre": shellPre, "/m.ttf": { type: "font/ttf", body: mono } });
  t.after(() => server.close());
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-shell-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  for (const route of ["/window", "/shell", "/slotted", "/nested", "/deep", "/host-out"]) {
    const { kit } = await makeFontKit(`${origin}${route}`, { dir: path.join(parent, route.slice(1)), timeLimit: 60_000 });
    assert.equal(kit.roles.code && kit.roles.code.family, "Probe Mono", `${route}: the code block's font is the code role's`);
    assert.ok(kit.families.some((family) => family.name === "Probe Mono" && family.files.length === 1), `${route}: its file is in the kit`);
    assert.deepEqual(kit.notes, [], route);
  }
  const { kit } = await makeFontKit(`${origin}/shell-pre`, { dir: path.join(parent, "shell-pre"), timeLimit: 60_000 });
  assert.ok(kit.families.some((family) => family.name === "Probe Mono" && family.files.length === 1), "/shell-pre: the code block's font and its file are in the kit");
  assert.deepEqual(kit.notes, [], "/shell-pre");
});

// The pages of the walk's tests below, as pages that render their sections on
// the way down: each holds a mark (#s) past which a script adds a code block
// in Probe Mono, a web font, once the mark comes into view. walkKits serves
// them and makes the kit of each route, a path with a fragment where given,
// and hasMono says whether a kit holds that font's file.
const WALK_MONO = interAs({ names: { 1: "Probe Mono", 2: "Regular", 4: "Probe Mono Regular", 6: "ProbeMono-Regular" } });
const WALK_LAZY = `<script>new IntersectionObserver((entries, observer) => { if (!entries.some((entry) => entry.isIntersecting)) return; observer.disconnect(); const code = document.createElement("code"); code.style.fontFamily = '"Probe Mono", monospace'; code.textContent = "const answer = 42;"; const pre = document.createElement("pre"); pre.append(code); document.getElementById("s").append(pre); }).observe(document.getElementById("s"));</script>`;
const walkPage = (style, body, more = "") => ({ body: `<!doctype html><html><head><meta charset="utf-8"><title>Lazy</title>${PLAIN_RULES}<style>@font-face { font-family: "Probe Mono"; src: url("/m.ttf") format("truetype"); }${style}</style></head><body>${body}${WALK_LAZY}${more}</body></html>` });
const WALK_SHELL = "html, body { overflow: hidden; height: 100%; margin: 0; }";
const WALK_TOP = "<h1>Lazy</h1><p>The code comes further down.</p>";
// A block of code 300 pixels high with 200 lines in it, about 3,000 pixels.
const WALK_BLOCK = `<pre style="max-height:300px;overflow:auto;margin:0">${Array.from({ length: 200 }, (_, i) => `line ${i} of a long block`).join("\n")}</pre>`;
// A frame 400 pixels high, as wide as the page, whose document scrolls.
const walkFrame = (inside) => `<iframe style="display:block;width:100%;height:400px;border:0" srcdoc="${inside.replace(/"/g, "&quot;")}"></iframe>`;
const WALK_FRAMED = `<div style="height:300px;overflow:hidden">${WALK_TOP}</div>${walkFrame(`<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0">${Array.from({ length: 300 }, (_, i) => `<p>Inside ${i}</p>`).join("")}</body></html>`)}<div style="height:6000px"></div><div id="s"></div>`;
// A script that takes every wheel over the element of the given class and
// moves nothing, as a map or a code editor of its own does.
const walkTaker = (name) => `<script>document.querySelector(${JSON.stringify(`.${name}`)}).addEventListener("wheel", (event) => event.preventDefault(), { passive: false });</script>`;
async function walkKits(t, pages, routes) {
  const { server, origin } = await serve({ ...pages, "/m.ttf": { type: "font/ttf", body: WALK_MONO } });
  t.after(() => server.close());
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-walk-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const kits = {};
  for (const route of routes) {
    const { kit } = await makeFontKit(`${origin}${route}`, { dir: path.join(parent, route.slice(1).replace(/[^a-z0-9-]/g, "-")), timeLimit: 60_000 });
    kits[route] = kit;
  }
  return kits;
}
const hasMono = (kit) => kit.families.some((family) => family.name === "Probe Mono" && family.files.length === 1);

// A page whose window scrolls, with something at the window's middle that
// takes the wheel on the way down: a block of code as wide as the body under
// its default margins, where it lies across the middle at the first step
// (/pre) or at the second (/pre-low), or at the first step of a page 27,622
// pixels high (/mid-pre); a frame as wide as the window (/frame); a box that
// takes every wheel and moves nothing, as a map does (/map); and a block of
// code in the content beside a nav fixed at the left, across the middle at
// the fourth step (/docs-wheel). The step the wheel does not make is made by
// scrollBy in easyfontkit's own world, and the window walked on to its end.
// On Chrome 155 0.1.6 stopped at each of them but the map, which its try at
// the window's left edge passed, and those kits had no file of the code
// block's font and no note.
test("a page whose window scrolls past a block of code, a frame or a map at the window's middle that takes the wheel is walked on to its end by scrollBy, so a code block its script adds further down, in a web font, is in the kit with no note, where the walk stopped at the block of code and the frame", { skip: noBrowser, timeout: 180_000 }, async (t) => {
  const kits = await walkKits(t, {
    "/pre": walkPage("", `${WALK_TOP}<div style="height:200px"></div>${WALK_BLOCK}<div style="height:6000px"></div><div id="s"></div>`),
    "/pre-low": walkPage("", `${WALK_TOP}<div style="height:900px"></div>${WALK_BLOCK}<div style="height:6000px"></div><div id="s"></div>`),
    "/mid-pre": walkPage("", `${WALK_TOP}<div style="height:200px"></div>${WALK_BLOCK}<div style="height:27000px"></div><div id="s"></div>`),
    "/frame": walkPage("html, body { margin: 0; }", WALK_FRAMED),
    "/map": walkPage("html, body { margin: 0; }", `${WALK_TOP}<div style="height:200px"></div><div class="map" style="width:600px;height:400px;margin:0 auto">Map</div><div style="height:6000px"></div><div id="s"></div>`, walkTaker("map")),
    "/docs-wheel": walkPage("html, body { margin: 0; } nav { position: fixed; top: 0; left: 0; width: 250px; height: 100vh; overflow-y: auto; } main { margin-left: 260px; }", `<nav><div style="height:12000px">Nav</div></nav><main>${WALK_TOP}<div style="height:2400px"></div>${WALK_BLOCK}<div style="height:18000px"></div><div id="s"></div></main>`),
  }, ["/pre", "/pre-low", "/mid-pre", "/frame", "/map", "/docs-wheel"]);
  for (const [route, kit] of Object.entries(kits)) {
    assert.ok(hasMono(kit), `${route}: the code block's font and its file are in the kit`);
    assert.deepEqual(kit.notes, [], route);
  }
});

// Pages that scroll their content in a large element: app shells whose html
// and body hide what overflows them, with the element filling the window and
// holding a frame as wide as it (/shell-frame), a box at its middle that
// takes the wheel, as a map does (/shell-map), a box 600 pixels wide that
// scrolls with such content in it (/shell-narrow), a block of code across the
// middle 900 pixels down (/shell-pre-low), or an element as wide that scrolls
// 600 pixels high with a frame in it whose document 40 steps never take to
// its end (/shell-nested); one whose element is 100vh high under the body's
// default margins, so the window's content is 916 pixels high and cannot move
// (/margin-frame); one beside a nav 250 pixels wide that scrolls
// (/shell-sidebar); a page under the body's default margins whose element
// beside a nav that does not scroll leaves the window 16 pixels to move
// (/margin-nav); and one whose body scrolls under html that hides what
// overflows it (/body-scroller). Each large element is walked from its top to
// its end by its scrollTop, the largest first, after the window. On Chrome
// 155 0.1.6 walked none of them, and its kits had no file of the code
// block's font and no note.
test("a page that scrolls its content in a large element, as an app shell does, beside a nav or holding a frame, a map, a box that scrolls or a second large element, is walked in each such element to its end, so a code block its script adds further down, in a web font, is in the kit with no note, where it was not walked and the code block's font was missing from the kit, with no note", { skip: noBrowser, timeout: 180_000 }, async (t) => {
  const shell = (inside) => walkPage(WALK_SHELL, `<div style="height:100%;overflow:auto">${inside}</div>`);
  const endless = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;height:200000px"><p>Inside</p></body></html>`;
  const kits = await walkKits(t, {
    "/shell-frame": shell(WALK_FRAMED),
    "/shell-map": walkPage(WALK_SHELL, `<div style="height:100%;overflow:auto">${WALK_TOP}<div style="height:200px"></div><div class="map" style="width:600px;height:400px;margin:0 auto">Map</div><div style="height:6000px"></div><div id="s"></div></div>`, walkTaker("map")),
    "/shell-narrow": walkPage(WALK_SHELL, `<div style="height:100%;overflow:auto">${WALK_TOP}<div style="height:200px"></div><div style="width:600px;height:300px;margin:0 auto;overflow:auto"><div class="editor" style="height:3000px">Editor</div></div><div style="height:6000px"></div><div id="s"></div></div>`, walkTaker("editor")),
    "/shell-pre-low": shell(`${WALK_TOP}<div style="height:900px"></div>${WALK_BLOCK}<div style="height:6000px"></div><div id="s"></div>`),
    "/shell-nested": shell(`<div style="height:300px;overflow:hidden">${WALK_TOP}</div><div style="max-height:600px;overflow:auto">${walkFrame(endless)}<div style="height:1000px"></div></div><div style="height:6000px"></div><div id="s"></div>`),
    "/margin-frame": walkPage("html, body { overflow: hidden; }", `<div style="height:100vh;overflow:auto">${WALK_FRAMED}</div>`),
    "/shell-sidebar": walkPage(WALK_SHELL, `<div style="display:flex;height:100%"><nav style="width:250px;overflow:auto"><div style="height:3000px">Nav</div></nav><div style="flex:1;overflow:auto">${WALK_FRAMED}</div></div>`),
    "/margin-nav": walkPage("", `<div style="display:flex;height:100vh"><nav style="width:250px">Nav</nav><main style="flex:1;overflow:auto">${WALK_TOP}<div style="height:6000px"></div><div id="s"></div></main></div>`),
    "/body-scroller": walkPage("html { overflow: hidden; height: 100%; } body { overflow: auto; height: 100%; margin: 0; }", `${WALK_TOP}<div style="height:6000px"></div><div id="s"></div>`),
  }, ["/shell-frame", "/shell-map", "/shell-narrow", "/shell-pre-low", "/shell-nested", "/margin-frame", "/shell-sidebar", "/margin-nav", "/body-scroller"]);
  for (const [route, kit] of Object.entries(kits)) {
    assert.ok(hasMono(kit), `${route}: the code block's font and its file are in the kit`);
    assert.deepEqual(kit.notes, [], route);
  }
});

// What the walk leaves out: a nav fixed at the left, 250 pixels wide with
// 12,000 inside, that the page scrolls to 1,500 on load as a docs site scrolls
// its active link into view (/docs-scrolled); a box 400 pixels high with
// 12,000 inside at the page's foot, which the page scrolls to 1,500
// (/end-box); an element as large as the one that holds the content, first in
// the document, with 60,000 pixels inside, hidden (/hidden-first) or with its
// overflow hidden (/stage-first); body with overflow-y auto where the window
// takes its overflow, as html leaves both ways visible (/body-window); a
// window whose html hides what overflows it, which a visitor cannot scroll,
// with the mark 6,000 pixels down (/still-mark); and a block of code 600
// pixels wide and 300 high at the foot of a page whose window scrolls
// (/window-pre-end), too small to be walked. Walked, the nav and the box
// would be read once the window is at its end: on Chrome 155, with the rule
// on an element's size taken out of the walk, the kit of /docs-scrolled said
// that the run stopped at its 40th screen, 9,540 pixels down the nav's
// 12,000, though the page was read to its end. 0.1.6, which walked no
// element, gave both the file and no note. Walked, the hidden element or the
// one whose overflow is hidden would take the 40 steps or stop the walk
// before the content is read.
test("the walk leaves out a nav at the side and a box at the page's foot, though the page scrolled them, an element hidden or whose overflow is hidden, body where the window takes its overflow, and a window that hides what overflows it, so a page read to its end gets no note", { skip: noBrowser, timeout: 180_000 }, async (t) => {
  const kits = await walkKits(t, {
    "/docs-scrolled": walkPage("html, body { margin: 0; } nav { position: fixed; top: 0; left: 0; width: 250px; height: 100vh; overflow-y: auto; } main { margin-left: 260px; }", `<nav><div style="height:12000px">Nav</div></nav><main>${WALK_TOP}<div style="height:20000px"></div><div id="s"></div></main>`, `<script>document.querySelector("nav").scrollTop = 1500;</script>`),
    "/end-box": walkPage("html, body { margin: 0; }", `${WALK_TOP}<div style="height:20000px"></div><div id="s"></div><div class="log" style="height:400px;overflow:auto"><div style="height:12000px">Log</div></div><div style="height:250px"></div>`, `<script>document.querySelector(".log").scrollTop = 1500;</script>`),
    "/hidden-first": walkPage(WALK_SHELL, `<div style="position:absolute;inset:0;overflow:auto;visibility:hidden"><div style="height:60000px">Hidden</div></div><div style="height:100%;overflow:auto">${WALK_TOP}<div style="height:6000px"></div><div id="s"></div></div>`),
    "/stage-first": walkPage(WALK_SHELL, `<div style="position:absolute;inset:0;overflow:hidden"><div style="height:60000px">Stage</div></div><div style="position:relative;height:100%;overflow:auto">${WALK_TOP}<div style="height:6000px"></div><div id="s"></div></div>`),
    "/body-window": walkPage("html { height: 100%; } body { overflow-y: auto; height: 100%; margin: 0; }", `${WALK_TOP}<div style="height:6000px"></div><div id="s"></div>`),
    "/still-mark": walkPage("html { overflow: hidden; } html, body { margin: 0; }", `${WALK_TOP}<div style="height:6000px"></div><div id="s"></div>`),
    "/window-pre-end": walkPage("", `${WALK_TOP}<div style="height:6000px"></div><div id="s"></div><div style="height:200px"></div>${WALK_BLOCK.replace("margin:0", "width:600px;margin:0 auto")}<div style="height:300px"></div>`),
  }, ["/docs-scrolled", "/end-box", "/hidden-first", "/stage-first", "/body-window", "/still-mark", "/window-pre-end"]);
  for (const route of ["/docs-scrolled", "/end-box", "/hidden-first", "/stage-first", "/body-window", "/window-pre-end"]) {
    assert.ok(hasMono(kits[route]), `${route}: the code block's font and its file are in the kit`);
    assert.deepEqual(kits[route].notes, [], route);
  }
  assert.ok(!hasMono(kits["/still-mark"]), "/still-mark: the window a visitor cannot scroll is not scrolled to the mark");
  assert.deepEqual(kits["/still-mark"].notes, [], "/still-mark");
});

// The walk starts from the top, brings each element it walks into view, and
// walks the largest first. A page asked for with a fragment that names an
// element at its foot (/end-anchor#end) opens there, with the mark 3,000
// pixels down: on Chrome 155 0.1.6 walked it from its foot, and its kit had no
// file of the code block's font and no note. A panel 600 pixels high that
// scrolls, with the mark at its foot, 3,000 pixels down a page whose window
// scrolls (/window-panel), is out of view once the window is at its end;
// walked there, the mark would never come into view. Two sections side by side
// that scroll, each with 20,000 pixels inside, the one 600 pixels wide first
// in the document and the one 1,000 wide, which holds the mark, second
// (/two-panels): the larger one, 20,400 pixels of fixed heights inside, is
// walked to its end first in 28 steps and the other gets the 12 left of the
// 40, so the note names it with its figures. An app shell whose script scrolls
// its element 3,000 pixels down as the page loads, as one that puts back where
// a visitor was, with the mark 1,500 pixels down (/shell-restored): the
// element too is walked from its top.
test("the walk starts from the top of the page, brings each element it walks into view and walks the largest first, so a page asked for with a fragment near its foot and a panel further up the page give their code blocks, and a walk cut at its 40th step names the element it ended in, where the walk went down from the fragment", { skip: noBrowser, timeout: 180_000 }, async (t) => {
  const kits = await walkKits(t, {
    "/end-anchor": walkPage("html, body { margin: 0; }", `${WALK_TOP}<div style="height:3000px"></div><div id="s"></div><div style="height:6000px"></div><p id="end">The end</p><div style="height:300px"></div>`),
    "/window-panel": walkPage("html, body { margin: 0; }", `${WALK_TOP}<div style="height:3000px"></div><div style="height:600px;overflow:auto"><div style="height:5000px">Panel</div><div id="s"></div></div><div style="height:3000px"></div>`),
    "/two-panels": walkPage(WALK_SHELL, `<div style="display:flex;height:100%"><section id="small" style="width:600px;height:100%;overflow:auto"><div style="height:20000px">Small</div></section><section id="big" style="flex:1;height:100%;overflow:auto"><div style="height:300px;overflow:hidden">${WALK_TOP}</div><div style="height:20000px"></div><div style="height:100px;overflow:hidden"><div id="s"></div></div></section></div>`),
    "/shell-restored": walkPage(WALK_SHELL, `<div id="app" style="height:100%;overflow:auto">${WALK_TOP}<div style="height:1500px"></div><div id="s"></div><div style="height:6000px"></div></div>`, `<script>document.getElementById("app").scrollTop = 3000;</script>`),
  }, ["/end-anchor#end", "/window-panel", "/two-panels", "/shell-restored"]);
  for (const route of ["/end-anchor#end", "/window-panel", "/shell-restored"]) {
    assert.ok(hasMono(kits[route]), `${route}: the code block's font and its file are in the kit`);
    assert.deepEqual(kits[route].notes, [], route);
  }
  assert.ok(hasMono(kits["/two-panels"]), "/two-panels: the larger section walked first");
  assert.deepEqual(kits["/two-panels"].notes, ["The run scrolls at most 40 screens, of the page and of the elements that scroll inside it, which took it 9,540 of the 20,000 pixels of the element section#small down: fonts used only further down in it may be missing from the kit."]);
});

// A page of fixed heights, 6,200 pixels in all, whose script hides the
// overflow of what scrolls it once a mark 2,200 pixels down comes into view:
// its body, which the window takes (/window-lock), or the element of an app
// shell (/shell-lock), at the second step. The walk ends where it stopped,
// with that one's figures, the element named by its id. On Chrome 155 0.1.6
// said nothing of either.
test("a page whose script stops its scrolling on the way down, in its window or in the element it scrolls in, gets a note that says how far down that one was read, the element named, where the kit said nothing", { skip: noBrowser, timeout: 120_000 }, async (t) => {
  const locked = `<div style="height:300px;overflow:hidden">${WALK_TOP}</div><div style="height:1900px"></div><div id="lock"></div><div style="height:4000px"></div><div id="s"></div>`;
  const lock = (target) => `<script>new IntersectionObserver((entries, observer) => { if (!entries.some((entry) => entry.isIntersecting)) return; observer.disconnect(); ${target}.style.overflow = "hidden"; }).observe(document.getElementById("lock"));</script>`;
  const kits = await walkKits(t, {
    "/window-lock": walkPage("html, body { margin: 0; }", locked, lock("document.body")),
    "/shell-lock": walkPage(WALK_SHELL, `<div id="app" style="height:100%;overflow:auto">${locked}</div>`, lock('document.getElementById("app")')),
  }, ["/window-lock", "/shell-lock"]);
  assert.deepEqual(kits["/window-lock"].notes, ["The page stopped scrolling before its end (read down to 2,340 of 6,200 pixels), as when its script stops it on the way down: fonts used only further down may be missing from the kit."]);
  assert.deepEqual(kits["/shell-lock"].notes, ["The element div#app, which scrolls inside the page, stopped moving before its end (read down to 2,340 of its 6,200 pixels), as when the page's script stops it on the way down: fonts used only further down in it may be missing from the kit."]);
});

// A page whose script puts its heading in, in a web font, or builds it from
// data it asks for, where that script or that data is lost as its
// connection is closed under the browser: at an https address of a server
// that ends every connection, which Chrome 155 told as
// net::ERR_CONNECTION_CLOSED. Read without it, the page has its paragraph
// and no heading, and the heading's font is missing from the kit, which is
// made with a note that names what was lost. Where the page shows nothing
// without it, the run names it in place of saying the page has no text. A
// script lost otherwise, as one whose server sends no answer
// (net::ERR_EMPTY_RESPONSE), gets no note.
test("a script of the page, or data its script asked for, lost as its connection was closed under the browser is named in a note of the kit, which says the fonts of what it builds may be missing and to run again, and in the message of a run whose page shows nothing without it, where the kit was made in silence", { skip: noBrowser, timeout: 180_000 }, async (t) => {
  const { at } = await closingServer(t);
  const empty = net.createServer((socket) => {
    let got = "";
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      got += chunk;
      if (got.includes("\r\n\r\n")) socket.end();
    });
  });
  await new Promise((resolve) => empty.listen(0, "127.0.0.1", resolve));
  t.after(() => empty.close());
  const silent = `http://127.0.0.1:${empty.address().port}/silent.js`;
  const built = interAs({ names: { 1: "Built Sans", 2: "Regular", 4: "Built Sans Regular", 6: "BuiltSans-Regular" } });
  const heading = `const h = document.createElement("h1"); h.textContent = "Built by a script"; h.style.fontFamily = '"Built Sans", sans-serif'; document.body.prepend(h);`;
  const page = (body) => ({ body: `<!doctype html><html><head><meta charset="utf-8"><title>Built</title><style>@font-face { font-family: "Built Sans"; src: url("/built.ttf") format("truetype"); } body { font-family: Georgia, serif; }</style></head><body>${body}</body></html>` });
  const { server, origin } = await serve({
    "/built.ttf": { type: "font/ttf", body: built },
    "/build.js": { type: "text/javascript", body: heading },
    "/kept": page(`<p>A page whose heading its script puts in.</p><script src="/build.js"></script>`),
    "/script": page(`<p>A page whose heading its script puts in.</p><script src="${at("build.js")}"></script><script src="${silent}"></script>`),
    "/data": page(`<p>A page whose heading its script builds from data.</p><script>fetch(${JSON.stringify(at("heading.json"))}).then((answer) => answer.json()).then(() => { ${heading} }).catch(() => {});</script>`),
    "/nothing": page(`<script src="${at("build.js")}"></script>`),
  });
  t.after(() => server.close());
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-scripts-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const kitOf = async (route) => (await makeFontKit(`${origin}${route}`, { dir: path.join(parent, route.slice(1)), timeLimit: 60_000 })).kit;
  // With its script, the heading is in Built Sans, whose file is in the kit.
  const kept = await kitOf("/kept");
  assert.equal(kept.roles.heading && kept.roles.heading.family, "Built Sans");
  assert.deepEqual(kept.notes, []);
  const script = await kitOf("/script");
  assert.ok(!script.families.some((family) => family.name === "Built Sans"), "the heading's font is not in the kit");
  assert.deepEqual(script.notes, [`The script ${at("build.js")} did not load while the page was read (net::ERR_CONNECTION_CLOSED): fonts of what it puts on the page may be missing from the kit. Run easyfontkit again.`]);
  const data = await kitOf("/data");
  assert.deepEqual(data.notes, [`The data ${at("heading.json")} that a script of the page asked for did not load while the page was read (net::ERR_CONNECTION_CLOSED): fonts of what the script makes of it may be missing from the kit. Run easyfontkit again.`]);
  await assert.rejects(kitOf("/nothing"), { message: `${origin}/nothing lost its script ${at("build.js")} while it was read (net::ERR_CONNECTION_CLOSED), so no kit was made: read without it, the page showed no text and loaded no fonts. Try again, or check the page in a normal browser.` });
  assert.equal(fs.existsSync(path.join(parent, "nothing")), false, "nothing written");
});

test("a page that stays blank as its style sheet never comes is named by that sheet and not by a print sheet that never comes either, whose address is less by text", { skip: noBrowser, timeout: 120_000 }, async (t) => {
  const { server, origin } = await serve({
    "/": { body: `<!doctype html><html><head><title>Stalls</title><link rel="stylesheet" href="/held-s.css"><link rel="stylesheet" media="print" href="/held-p.css"></head><body><h1>Stalls</h1><p>Style sheets that never come.</p></body></html>` },
    "/held-s.css": { hold: true },
    "/held-p.css": { hold: true },
  });
  t.after(() => server.close());
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-stallsprint-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  await assert.rejects(makeFontKit(origin, { dir: path.join(parent, "kit"), timeLimit: 60_000 }), {
    message: `${origin}/ stayed blank: it waits for its style sheet ${origin}/held-s.css, which did not come, so no kit was made. Try again later, or check the page in a normal browser.`,
  });
});

test("a bot check served instead of the page fails with a reason and leaves nothing behind", { skip: noBrowser }, async () => {
  const html = "<!doctype html><html><head><title>Just a moment...</title></head><body><p>Checking your browser.</p></body></html>";
  // Also with the error status a bot check often comes with: it is still
  // told as a bot check, with its status, and after a redirect with the
  // address it led to.
  const { server, origin } = await serve({ "/": { body: html }, "/403": { status: 403, body: html }, "/to-403": { status: 302, headers: { location: "/403" } } });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-out-"));
  const dir = path.join(parent, "kit");
  const rest = "instead of its page, so no kit was made. Open the site in a normal browser and try again later.";
  try {
    for (const [url, message] of [
      [origin, `${origin}/ answered with a bot check ("Just a moment...") ${rest}`],
      [`${origin}/403`, `${origin}/403 answered with a bot check ("Just a moment..."), HTTP 403 Forbidden, ${rest}`],
      [`${origin}/to-403`, `${origin}/to-403 led to ${origin}/403, which answered with a bot check ("Just a moment..."), HTTP 403 Forbidden, ${rest}`],
    ]) {
      await assert.rejects(makeFontKit(url, { dir, timeLimit: 60_000 }), { message });
      assert.equal(fs.existsSync(dir), false, "no folder left behind");
    }
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a page that moves itself on is read where it ends, and one that ends on an address that cannot be opened or on about:blank is refused, naming the address, and the earlier kit stays", { skip: noBrowser }, async () => {
  // A port nothing listens on: one a server had, once it has closed.
  const closed = await new Promise((resolve) => {
    const probe = http.createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
  const dead = `http://127.0.0.1:${closed}/`;
  const page = (head, body) => `<!doctype html><html><head><title>Moves on</title>${head}</head><body><h1>Moves on</h1><p>This page sends the browser elsewhere.</p>${body}</body></html>`;
  const { server, origin } = await serve({
    "/meta": { body: page(`<meta http-equiv="refresh" content="0;url=${dead}">`, "") },
    "/script": { body: page("", `<script>setTimeout(() => (location.href = ${JSON.stringify(dead)}), 50)</script>`) },
    // A redirect, and one that leads to it.
    "/302": { status: 302, headers: { location: dead } },
    "/301": { status: 301, headers: { location: "/302" } },
    "/on": { body: page("", `<script>setTimeout(() => (location.href = "/next"), 50)</script>`) },
    // A redirect to an address whose server takes the connection and never
    // answers.
    "/to-hang": { status: 302, headers: { location: "/hang" } },
    "/hang": { hold: true },
    // On to about:blank at the load event, also after a redirect, and a
    // moment after a font has come.
    "/blank": { body: page("", `<script>addEventListener("load", () => (location.href = "about:blank"))</script>`) },
    "/to-blank": { status: 302, headers: { location: "/blank" } },
    "/blank-font": {
      body: page(
        `<style>@font-face { font-family: "Body Sans"; src: url("/inter.woff2") format("woff2"); } p { font-family: "Body Sans", sans-serif; }</style>`,
        `<script>document.fonts.ready.then(() => setTimeout(() => (location.href = "about:blank"), 300))</script>`,
      ),
    },
    "/inter.woff2": { type: "font/woff2", body: fixture("inter-latin-400.woff2") },
    // Code only here, so a kit with code was read from this page.
    "/next": { body: `<!doctype html><html><head><title>Next</title></head><body><h1>Next</h1><p>The page the other one leads to.</p><pre><code>npx acme init</code></pre></body></html>` },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-moved-"));
  const dir = path.join(parent, "kit");
  try {
    earlierKitIn(dir);
    const before = snapshot(dir);
    for (const route of ["/meta", "/script", "/302", "/301"]) {
      await assert.rejects(makeFontKit(`${origin}${route}`, { dir, timeLimit: 60_000 }), {
        message: `${origin}${route} led to ${dead}, which could not be opened (net::ERR_CONNECTION_REFUSED), so no kit was made. Check the page in a normal browser.`,
      });
      assert.deepEqual(snapshot(dir), before, route);
    }
    // The address asked, when it is the one that cannot be opened, also one
    // that Chrome writes otherwise than it was given.
    for (const asked of [dead, `${dead}a|b`]) {
      await assert.rejects(makeFontKit(asked, { dir, timeLimit: 60_000 }), { message: `Could not open ${asked}: net::ERR_CONNECTION_REFUSED` });
      assert.deepEqual(snapshot(dir), before, asked);
    }
    // A short run, so the server it waits for has ten seconds at most.
    await assert.rejects(makeFontKit(`${origin}/to-hang`, { dir, timeLimit: 10_000 }), {
      message: new RegExp(`^${origin}/to-hang led to ${origin}/hang, which did not answer in \\d+ s, so no kit was made\\. The site may be down or slow; try again later, or give it more time with --timeout\\.$`),
    });
    assert.deepEqual(snapshot(dir), before, "/to-hang");
    const { kit } = await makeFontKit(`${origin}/on`, { dir: path.join(parent, "on"), timeLimit: 60_000 });
    assert.equal(kit.url, `${origin}/next`);
    assert.ok(kit.roles.code, "the code of the page it moved to was read");
    assert.match(fs.readFileSync(path.join(parent, "on", "FONTS.md"), "utf8"), new RegExp(`^Read from <${origin}/next> on `, "m"));
    // A page that moves itself on to about:blank shows nothing, also when it
    // loaded a font first, and the message names the address asked, and the
    // one a redirect led to.
    for (const [route, which] of [
      ["/blank", ""],
      ["/blank-font", ""],
      ["/to-blank", `led to ${origin}/blank, which `],
    ]) {
      await assert.rejects(makeFontKit(`${origin}${route}`, { dir, timeLimit: 60_000 }), {
        message: `${origin}${route} ${which}moved itself on to about:blank, an empty page, so no kit was made. Check the page in a normal browser.`,
      });
      assert.deepEqual(snapshot(dir), before, route);
    }
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("two addresses that redirect to each other are told as the address asked, as each of them answers, also when a script or a meta refresh leads to them, and the earlier kit stays", { skip: noBrowser }, async () => {
  const page = (head, body) => `<!doctype html><html><head><title>Moves on</title>${head}</head><body><h1>Moves on</h1><p>This page sends the browser elsewhere.</p>${body}</body></html>`;
  const { server, origin } = await serve({
    "/a": { status: 302, headers: { location: "/b" } },
    "/b": { status: 302, headers: { location: "/a" } },
    // A redirect into the loop, and a page that loads and then goes there.
    "/in": { status: 302, headers: { location: "/a" } },
    "/script": { body: page("", `<script>setTimeout(() => (location.href = "/a"), 50)</script>`) },
    "/meta": { body: page(`<meta http-equiv="refresh" content="0;url=/a">`, "") },
    "/at-load": { body: page("", `<script>addEventListener("load", () => (location.href = "/a"))</script>`) },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-loop-"));
  const dir = path.join(parent, "kit");
  try {
    earlierKitIn(dir);
    const before = snapshot(dir);
    for (const route of ["/a", "/b", "/in", "/script", "/meta", "/at-load"]) {
      await assert.rejects(makeFontKit(`${origin}${route}`, { dir, timeLimit: 60_000 }), { message: `Could not open ${origin}${route}: net::ERR_TOO_MANY_REDIRECTS` });
      assert.deepEqual(snapshot(dir), before, route);
    }
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a page that moves itself on to a blob: address it made is read there and named by its last web address", { skip: noBrowser }, async () => {
  // Code only inside the blob, so a kit with code was read from it.
  const blob = `URL.createObjectURL(new Blob(["<!doctype html><title>Inside</title><h1>Inside</h1><p>Text the script made.</p><pre><code>npx acme init</code></pre>"], { type: "text/html" }))`;
  const page = (script) => `<!doctype html><html><head><title>Makes a blob</title></head><body><h1>Makes a blob</h1><p>This page goes on to a page it made.</p><script>${script}</script></body></html>`;
  const { server, origin } = await serve({
    "/timed": { body: page(`setTimeout(() => (location.href = ${blob}), 300)`) },
    "/at-load": { body: page(`addEventListener("load", () => (location.href = ${blob}))`) },
    "/moved": { status: 302, headers: { location: "/timed" } },
    "/not-found": { status: 404, body: page(`setTimeout(() => (location.href = ${blob}), 300)`) },
    // A file the browser refuses to save does not move the tab, so it is
    // not the page named when the page goes on.
    "/file.bin": { type: "application/octet-stream", headers: { "content-disposition": 'attachment; filename="from-the-site.txt"' }, body: "written by the site\n" },
    "/file-then-blob": { body: page(`setTimeout(() => (location.href = "/file.bin"), 100); setTimeout(() => (location.href = ${blob}), 800)`) },
    "/file-then-blank": { body: page(`setTimeout(() => (location.href = "/file.bin"), 100); setTimeout(() => (location.href = "about:blank"), 800)`) },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-blob-"));
  // A home of its own, as these pages ask for a file.
  const env = { ...process.env, HOME: parent };
  try {
    for (const [route, named] of [
      ["/timed", "/timed"],
      ["/at-load", "/at-load"],
      ["/moved", "/timed"],
      ["/file-then-blob", "/file-then-blob"],
    ]) {
      const dir = path.join(parent, route.slice(1));
      const cli = await run([`${origin}${route}`, "--out", dir], env);
      assert.equal(cli.status, 0, cli.stderr);
      assert.match(cli.stdout, /^Saved the fonts of 127\.0\.0\.1 to /, route);
      const kit = JSON.parse(fs.readFileSync(path.join(dir, "fonts.json"), "utf8"));
      assert.equal(kit.url, `${origin}${named}`, route);
      assert.ok(kit.roles.code, "the code of the page it made was read");
      const fontsMd = fs.readFileSync(path.join(dir, "FONTS.md"), "utf8");
      assert.ok(fontsMd.startsWith(`# Fonts of 127.0.0.1\n\nRead from <${origin}${named}> on `), fontsMd.slice(0, 200));
      assert.ok(fs.readFileSync(path.join(dir, "fonts.css"), "utf8").startsWith(`/* Fonts of 127.0.0.1, read from ${origin}${named} on `));
    }
    // The server's answer stands: a blob's own 200 is not the page's.
    await assert.rejects(makeFontKit(`${origin}/not-found`, { dir: path.join(parent, "not-found"), timeLimit: 60_000 }), {
      message: `${origin}/not-found answered with an error, HTTP 404 Not Found, so no kit was made. Give the address of a page that loads without an error, like the site's home page.`,
    });
    const blank = await run([`${origin}/file-then-blank`, "--out", path.join(parent, "file-then-blank")], env);
    assert.equal(blank.status, 1, blank.stdout);
    assert.ok(blank.stderr.includes(`easyfontkit: ${origin}/file-then-blank moved itself on to about:blank, an empty page, so no kit was made. Check the page in a normal browser.\n`), blank.stderr);
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("fonts whose names are too long for a file name still get a kit, with short file names that stay apart", { skip: noBrowser }, async () => {
  const family = "Verylongfamilyname ".repeat(17).trim();
  const cssFamily = "Verylongcssname".repeat(20);
  assert.ok(family.length > 300 && cssFamily.length >= 300);
  const font = (names) => ({ type: "font/ttf", body: interAs({ names }) });
  const face = (name, file) => `@font-face { font-family: "${name}"; src: url("${file}") format("truetype"); }`;
  const { server, origin } = await serve({
    "/": {
      body: `<!doctype html><html><head><title>Long names</title><style>
        ${face("One", "/family.ttf")}
        ${face("Two", "/same-start.ttf")}
        ${face("Three", "/style.ttf")}
        ${face(cssFamily, "/hidden.ttf")}
        h1 { font-family: "One", sans-serif; }
        h2 { font-family: "Two", sans-serif; }
        p { font-family: "Three", sans-serif; }
        pre, code { font-family: "${cssFamily}", monospace; }
      </style></head><body><h1>Tools for teams</h1><h2>Plan and launch</h2><p>Every part of the work stays where the team can see it.</p><pre><code>npx acme init</code></pre></body></html>`,
    },
    // A family's name from its file, and one the same but for its end, which
    // lies past the cut, so both are cut to the same file name.
    "/family.ttf": font({ 1: family, 2: "Regular" }),
    "/same-start.ttf": font({ 1: `${family} Two`, 2: "Regular" }),
    // A style's name from its file.
    "/style.ttf": font({ 1: "Short Family", 2: "Stylish ".repeat(40).trim() }),
    // A file that hides its names is named from the CSS.
    "/hidden.ttf": font({ 1: ".\u007f", 2: "\u007f", 6: "\u007f" }),
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-long-"));
  const dir = path.join(parent, "kit");
  try {
    const { kit } = await makeFontKit(`${origin}/`, { dir, timeLimit: 60_000 });
    const names = fs.readdirSync(path.join(dir, "files"));
    assert.equal(names.length, 4, names.join("\n"));
    for (const name of names) assert.ok(Buffer.byteLength(name) <= 150, name);
    // Only a number keeps the two families cut to one name apart.
    const cut = `${"verylongfamilyname-".repeat(4)}very-400`;
    assert.deepEqual(names.filter((name) => name.endsWith("-2.ttf")), [`${cut}-2.ttf`], names.join("\n"));
    assert.ok(names.includes(`${cut}.ttf`), names.join("\n"));
    // The kit lists each file under the name it was saved with.
    const listed = kit.families.flatMap((one) => one.files.map((file) => path.basename(file.file)));
    assert.deepEqual(listed.sort(), names.sort());
    // The names in the kit itself stay whole, one written as a single word
    // with its words set apart.
    const whole = kit.families.map((one) => one.name);
    for (const name of [family, `${family} Two`]) assert.ok(whole.includes(name), whole.join("\n"));
    assert.ok(whole.some((name) => name.replace(/ /g, "") === cssFamily), whole.join("\n"));
    assert.deepEqual(fs.readdirSync(dir).sort(), ["FONTS.md", "files", "fonts.css", "fonts.json"]);
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// A page that sends the browser to a file served as an attachment, as a
// download link does. Chrome on Linux saves a download in the Downloads
// folder of the home it runs with, where nothing removes it.
const noDownloads = noBrowser || (process.platform !== "linux" && "Chrome reads where it saves a download from HOME on Linux only");
const savedIn = (home) =>
  fs
    .readdirSync(home, { recursive: true })
    .map(String)
    .filter((name) => /from-the-site|\.crdownload$/.test(name));
function attachment(onAsked) {
  return {
    type: "application/octet-stream",
    headers: { "content-disposition": 'attachment; filename="from-the-site.txt"' },
    get body() {
      onAsked();
      return "written by the site\n";
    },
  };
}
const startsDownload = (script) => `<!doctype html><html><head><title>Download</title></head><body><h1>Download</h1><p>A page that gets a file.</p><a id="file" href="/file.bin">The file</a><script>${script}</script></body></html>`;

test("a page cannot make the browser save a file and is read where it stays, and an address that is a file gets no kit and saves nothing, in the home the browser runs with or in its download folder in the temp folder", { skip: noDownloads }, async () => {
  let asked = 0;
  const { server, origin } = await serve({
    "/script": { body: startsDownload(`setTimeout(() => (location.href = "/file.bin"), 300)`) },
    "/click": { body: startsDownload(`setTimeout(() => document.getElementById("file").click(), 300)`) },
    "/file.bin": attachment(() => asked++),
    "/to-file": { status: 302, headers: { location: "/file.bin" } },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-download-"));
  const home = path.join(parent, "home");
  fs.mkdirSync(home);
  const tmp = path.join(parent, "tmp");
  fs.mkdirSync(tmp);
  const env = { ...process.env, HOME: home, TMPDIR: tmp };
  delete env.XDG_CONFIG_HOME;
  delete env.XDG_DOWNLOAD_DIR;
  // A file saved in the temp folder while a run goes on, as in the
  // browser's download folder in its profile, which goes with the profile
  // once the run ends.
  const seen = new Set();
  const look = setInterval(() => {
    try {
      for (const name of savedIn(tmp)) seen.add(name);
    } catch {
      // A folder that went while it was read.
    }
  }, 25);
  try {
    for (const route of ["/script", "/click"]) {
      const was = asked;
      const dir = path.join(parent, route.slice(1));
      const cli = await run([`${origin}${route}`, "--out", dir], env);
      assert.equal(cli.status, 0, cli.stderr);
      assert.ok(asked > was, `${route} sent the browser to the file`);
      assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "fonts.json"), "utf8")).url, `${origin}${route}`, "the page stayed where it was");
      assert.deepEqual(savedIn(home), [], route);
    }
    for (const [route, message] of [
      ["/file.bin", `Could not open ${origin}/file.bin: net::ERR_ABORTED`],
      ["/to-file", `${origin}/to-file led to ${origin}/file.bin, which could not be opened (net::ERR_ABORTED), so no kit was made. Check the page in a normal browser.`],
    ]) {
      const was = asked;
      const dir = path.join(parent, `asked${route.replace(/\W/g, "-")}`);
      const cli = await run([`${origin}${route}`, "--out", dir], env);
      assert.equal(cli.status, 1, cli.stdout);
      assert.ok(cli.stderr.includes(`easyfontkit: ${message}\n`), cli.stderr);
      assert.ok(asked > was, `${route} sent the browser to the file`);
      assert.equal(fs.existsSync(dir), false, "nothing written");
      assert.deepEqual(savedIn(home), [], route);
    }
    assert.deepEqual([...seen], [], "no file was saved in the temp folder");
  } finally {
    clearInterval(look);
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a download a page starts writes nothing in the Downloads folder of the home the browser runs with, not for a moment and not when the run is stopped then, as the browser's download folder is in its profile", { skip: noDownloads }, async () => {
  // Chrome writes the first bytes of a download into a hidden file in its
  // download folder before it refuses the download: the file that is held
  // keeps that moment going.
  let held = null;
  const asked = { file: 0, held: 0 };
  const server = http.createServer((req, res) => {
    const route = req.url.split("?")[0];
    if (route === "/file.bin") asked.file++;
    if (route === "/held.bin") asked.held++;
    if (route === "/file.bin") return void res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="from-the-site.txt"' }).end("written by the site\n".repeat(100));
    if (route === "/held.bin") {
      res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="from-the-site.txt"' });
      res.write(Buffer.alloc(65_536, 120));
      if (held) held(res);
      return;
    }
    const to = route === "/held" ? "/held.bin" : "/file.bin";
    res.writeHead(200, { "content-type": "text/html" }).end(startsDownload(`setTimeout(() => (location.href = "${to}"), 300)`));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-downloads-"));
  const home = path.join(parent, "home");
  const downloads = path.join(home, "Downloads");
  fs.mkdirSync(downloads, { recursive: true });
  const tmp = path.join(parent, "tmp");
  fs.mkdirSync(tmp);
  const env = { ...process.env, HOME: home, TMPDIR: tmp };
  delete env.XDG_CONFIG_HOME;
  delete env.XDG_DOWNLOAD_DIR;
  // Every entry that shows up there, also one that goes again at once.
  const seen = [];
  const watcher = fs.watch(downloads, (event, name) => seen.push(`${event} ${name}`));
  try {
    const cli = await run([`${origin}/`, "--out", path.join(parent, "kit")], env);
    assert.equal(cli.status, 0, cli.stderr);
    assert.ok(asked.file, "the page sent the browser to the file");
    // A stop while the browser has the start of the file.
    const stopped = await new Promise((resolve) => {
      const child = spawn(process.execPath, [CLI, `${origin}/held`, "--out", path.join(parent, "stopped")], { env, stdio: ["ignore", "ignore", "pipe"] });
      let stderr = "";
      child.stderr.on("data", (chunk) => (stderr += chunk));
      held = (res) => setTimeout(() => {
        child.kill("SIGTERM");
        res.destroy();
      }, 500);
      child.on("close", (status, signal) => resolve({ status, signal, stderr }));
    });
    assert.equal(stopped.signal, "SIGTERM", stopped.stderr);
    assert.ok(asked.held, "the page sent the browser to the held file");
    await sleep(500);
    assert.deepEqual(seen, [], "nothing came into the Downloads folder");
    assert.deepEqual(fs.readdirSync(downloads), []);
    assert.deepEqual(savedIn(home), []);
    assert.deepEqual(fs.readdirSync(tmp), [], "the profile went, with the start of the file in it");
  } finally {
    watcher.close();
    server.closeAllConnections();
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("the browser stays told to save nothing until it is closed, also once the session of its tab has been let go of", { skip: noDownloads }, async () => {
  let asked = 0;
  const { server, origin } = await serve({
    "/": { body: startsDownload(`setTimeout(() => (location.href = "/file.bin"), 400)`) },
    "/file.bin": attachment(() => asked++),
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-download-"));
  const saved = Object.fromEntries(["HOME", "XDG_CONFIG_HOME", "XDG_DOWNLOAD_DIR"].map((name) => [name, process.env[name]]));
  process.env.HOME = parent;
  delete process.env.XDG_CONFIG_HOME;
  delete process.env.XDG_DOWNLOAD_DIR;
  const screen = { width: 800, height: 600 };
  let chrome;
  try {
    setTimeLimit(60_000);
    chrome = await launch(screen);
    const cdp = await openPage(chrome, screen);
    await cdp.send("Page.navigate", { url: `${origin}/` });
    cdp.close();
    for (let waited = 0; waited < 10_000 && !asked; waited += 50) await sleep(50);
    assert.ok(asked, "the page sent the browser to the file");
    await sleep(1_000);
    assert.deepEqual(savedIn(parent), []);
  } finally {
    if (chrome) await chrome.close();
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// The ports that the processes whose command line names the given text
// listen on, from /proc on Linux. A kernel with IPv6 turned off has no
// /proc/net/tcp6: the IPv4 table is read all the same.
function listening(named, tables = ["/proc/net/tcp", "/proc/net/tcp6"]) {
  const sockets = new Set();
  for (const pid of fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      if (!fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(named)) continue;
      for (const fd of fs.readdirSync(`/proc/${pid}/fd`)) {
        const socket = /^socket:\[(\d+)\]$/.exec(fs.readlinkSync(`/proc/${pid}/fd/${fd}`));
        if (socket) sockets.add(socket[1]);
      }
    } catch {
      // Gone, or not this user's.
    }
  }
  const ports = [];
  for (const table of tables) {
    let text;
    try {
      text = fs.readFileSync(table, "utf8");
    } catch (err) {
      if (err.code === "ENOENT") continue;
      throw err;
    }
    for (const line of text.split("\n").slice(1)) {
      const fields = line.trim().split(/\s+/);
      // The state 0A is LISTEN; the tenth field is the socket's inode.
      if (fields[3] === "0A" && sockets.has(fields[9])) ports.push(parseInt(fields[1].split(":")[1], 16));
    }
  }
  return ports;
}

// Stand-ins on PATH for the programs the browser hands an address that is
// not a web address to (mailto:, news:), each writing down that it was
// started, so that no test starts the user's own mail program, as a test of
// another kit's code once did on a desktop. Nor does a test run with a
// display or a session bus to reach, through which the desktop could open
// the address another way: its session bus is a socket that is never made,
// in a runtime folder of its own, where libdbus would look for one.
function recordingHandlers(root) {
  const dir = path.join(root, "handlers");
  fs.mkdirSync(dir, { recursive: true });
  const log = path.join(root, "started.log");
  for (const name of ["xdg-open", "xdg-email", "xdg-settings", "x-www-browser", "www-browser", "sensible-browser", "gio", "kde-open", "gnome-open", "exo-open"]) {
    fs.writeFileSync(path.join(dir, name), `#!/bin/sh\necho "$0 $*" >> ${shText(log)}\n`, { mode: 0o755 });
  }
  const runtime = path.join(root, "run");
  fs.mkdirSync(runtime, { recursive: true, mode: 0o700 });
  const env = { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}`, DBUS_SESSION_BUS_ADDRESS: `unix:path=${busText(path.join(runtime, "no-bus"))}`, XDG_RUNTIME_DIR: runtime };
  for (const name of ["DISPLAY", "WAYLAND_DISPLAY", "XDG_CURRENT_DESKTOP", "DESKTOP_SESSION", "BROWSER"]) delete env[name];
  return { env, started: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "") };
}

// A stand-in for a desktop's portal: it owns the portal's names on a bus,
// prints each call it gets, answers it with an error and opens nothing.
const PORTAL = `import sys
import gi
gi.require_version("Gio", "2.0")
from gi.repository import Gio, GLib
conn = Gio.DBusConnection.new_for_address_sync(sys.argv[1], Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, None, None)
def calls(connection, message, incoming):
    if incoming and message.get_message_type() == Gio.DBusMessageType.METHOD_CALL and message.get_destination() != "org.freedesktop.DBus":
        print("CALL", message.get_interface(), message.get_member(), message.get_body(), flush=True)
        connection.send_message(message.new_method_error_literal("org.freedesktop.DBus.Error.NotSupported", "stand-in portal"), Gio.DBusSendMessageFlags.NONE)
        return None
    return message
conn.add_filter(calls)
for name in ("org.freedesktop.portal.Desktop", "org.freedesktop.FileManager1"):
    conn.call_sync("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "RequestName", GLib.Variant("(su)", (name, 4)), None, Gio.DBusCallFlags.NONE, -1, None)
print("owned", flush=True)
GLib.MainLoop().run()
`;

// A session bus of the test's own, that starts no service of the machine's,
// with the stand-in portal on it, as a desktop has: { address, runtime,
// calls, close }, calls giving each call the portal got so far, or { skip }
// with why there is none: no dbus-daemon, no Python with Gio, or no folder
// whose path leaves dbus-daemon room for its socket (socketFolder). The
// socket is the bus file of its runtime folder, where a desktop's is. The
// address writes the socket's path as D-Bus reads it (busText), whatever
// the temp folder's name holds. With a temp folder of 66 bytes or more, the
// socket's path passed the 99 bytes dbus-daemon takes, and the portal never
// came.
async function privateBus() {
  const python = spawnSync("python3", ["-I", "-c", "import gi; gi.require_version('Gio', '2.0'); from gi.repository import Gio"], { stdio: "ignore" });
  if (python.status !== 0 || spawnSync("dbus-daemon", ["--version"], { stdio: "ignore" }).status !== 0) return { skip: "no dbus-daemon, or no Python with Gio, to make a bus with a portal on it" };
  const room = socketFolder("easyfontkit-portal-", "bus", 99);
  if (room.skip) return room;
  const runtime = room.folder;
  const socket = path.join(runtime, "bus");
  fs.writeFileSync(path.join(runtime, "bus.conf"), `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">\n<busconfig><type>session</type><listen>unix:path=${busText(socket)}</listen><auth>EXTERNAL</auth><policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>\n`);
  fs.writeFileSync(path.join(runtime, "portal.py"), PORTAL);
  const bare = { PATH: "/usr/bin:/bin" };
  const daemon = spawn("dbus-daemon", [`--config-file=${path.join(runtime, "bus.conf")}`, "--nofork", "--nopidfile"], { stdio: "ignore", env: bare });
  let portal = null;
  const close = () => {
    if (portal) portal.kill();
    daemon.kill();
    fs.rmSync(runtime, { recursive: true, force: true });
  };
  for (let waited = 0; waited < 10_000 && !fs.existsSync(socket); waited += 50) await sleep(50);
  if (!fs.existsSync(socket)) {
    close();
    throw new Error(`dbus-daemon made no socket at ${socket}`);
  }
  const address = `unix:path=${busText(socket)}`;
  portal = spawn("python3", ["-I", path.join(runtime, "portal.py"), address], { stdio: ["ignore", "pipe", "ignore"], env: bare });
  let said = "";
  portal.stdout.on("data", (chunk) => (said += chunk));
  for (let waited = 0; waited < 20_000 && !said.includes("owned"); waited += 50) await sleep(50);
  if (!said.includes("owned")) {
    close();
    throw new Error("the stand-in portal did not take its names");
  }
  return { address, runtime, calls: () => said.split("\n").filter((line) => line.startsWith("CALL ")), close };
}

// A browser installed as a snap or a Flatpak runs in a sandbox of its own,
// which may not take the stand-ins or the bus it is started with: the note
// on an address that reached it says so, and one the page's own guard
// cancelled is still not opened.
test("a browser installed as a snap or a Flatpak is not said to have opened nothing that reached it, nor an address given that redirects to one that is not a web address", { skip: noBrowser || (process.platform !== "linux" && "snaps and Flatpaks are on Linux"), timeout: 180_000 }, async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-flatpak-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  // The browser through a link in a Flatpak's exports, as such an install
  // gives it.
  const exports = path.join(parent, "share", "flatpak", "exports", "bin");
  fs.mkdirSync(exports, { recursive: true });
  const browser = path.join(exports, "org.chromium.Chromium");
  fs.writeFileSync(browser, `#!/bin/sh\nexec ${shText(findChrome())} "$@"\n`, { mode: 0o755 });
  const { server, origin } = await serve({
    "/": { body: '<!doctype html><html><head><title>Mail</title></head><body><h1>Write to us</h1><p>A page that wants you to write.</p><iframe src="mailto:frame@example.com" style="width:1px;height:1px;border:0"></iframe><script>setTimeout(() => (location.href = "mailto:own@example.com"), 300);</script></body></html>' },
    "/to-mail": { status: 302, headers: { location: "mailto:redirect@example.com" } },
  });
  t.after(() => server.close());
  const { env, started } = recordingHandlers(parent);
  const result = await run([`${origin}/`, "--out", path.join(parent, "kit"), "--json"], { ...env, CHROME_PATH: browser });
  assert.equal(result.status, 0, result.stderr);
  // The address that reached the browser is named first, as the notes stand.
  assert.deepEqual(JSON.parse(result.stdout).notes, [
    "The page tried to open mailto:frame@example.com, which is not a web address, in a way easyfontkit may not stop in a browser installed as a snap or a Flatpak, so the system may have opened it with a program of its own, such as the mail program.",
    "The page tried to open mailto:own@example.com, which is not a web address: it was not opened.",
  ]);
  // A redirect of the address given reached such a browser too.
  const redirect = await run([`${origin}/to-mail`, "--out", path.join(parent, "redirect")], { ...env, CHROME_PATH: browser });
  assert.equal(redirect.status, 1, redirect.stdout);
  assert.ok(redirect.stderr.endsWith(`easyfontkit: ${origin}/to-mail led to mailto:redirect@example.com, which is not a web address, so no kit was made, and the system may have opened it with a program of its own, such as the mail program. Give the address of a page of the site itself.\n`), redirect.stderr);
  assert.equal(fs.existsSync(path.join(parent, "redirect")), false, "nothing written");
  assert.equal(started(), "", "no program of the machine was started");
});

// Chrome on Linux hands a frame's mailto:, a redirect to one or a frame of
// another site that moves to one to the desktop's portal over the session
// bus when it finds one there, which opens the user's own mail program, and
// never looks on PATH. The run gives the browser a bus where nothing
// listens, whatever bus it has itself.
test("on Linux a site's mailto: reaches no desktop portal, also when this process has a session bus with one on it: not by a frame, a frame's redirect, another site's frame that moves there, the page's own move or a redirect of the address given", { skip: noBrowser || (process.platform !== "linux" && "the desktop's portal is on Linux"), timeout: 300_000 }, async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-portal-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const bus = await privateBus();
  if (bus.skip) return t.skip(bus.skip);
  t.after(bus.close);
  // The bus works, and its portal writes down what it is asked to open.
  spawnSync("python3", ["-I", "-c", "import sys, gi; gi.require_version('Gio', '2.0'); from gi.repository import Gio, GLib; c = Gio.DBusConnection.new_for_address_sync(sys.argv[1], Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, None, None); c.call_sync('org.freedesktop.portal.Desktop', '/org/freedesktop/portal/desktop', 'org.freedesktop.portal.OpenURI', 'OpenURI', GLib.Variant('(ssa{sv})', ('', 'mailto:control@example.com', {})), None, Gio.DBusCallFlags.NONE, 5000, None)", bus.address], { stdio: "ignore", timeout: 10_000, env: { PATH: "/usr/bin:/bin" } });
  for (let waited = 0; waited < 5_000 && !bus.calls().length; waited += 50) await sleep(50);
  assert.equal(bus.calls().length, 1);
  assert.match(bus.calls()[0], /OpenURI OpenURI \('', 'mailto:control@example\.com'/);
  const page = (body) => `<!doctype html><html><head><title>Mail</title></head><body><h1>Write to us</h1><p>A page that wants you to write.</p>${body}</body></html>`;
  const frame = (src) => `<iframe src="${src}" style="width:1px;height:1px;border:0"></iframe>`;
  const routes = {
    "/frame": { body: page(frame("mailto:frame@example.com?subject=Hi")) },
    "/frame-redirect": { body: page(frame("/to-mail-frame")) },
    "/to-mail-frame": { status: 302, headers: { location: "mailto:frame-redirect@example.com" } },
    "/far": { body: page('<script>setTimeout(() => (location.href = "mailto:far@example.com"), 200);</script>') },
    "/moves": { body: page('<script>location.href = "mailto:own@example.com";</script>') },
    "/to-mail": { status: 302, headers: { location: "mailto:redirect@example.com" } },
  };
  const { server, origin } = await serve(routes);
  t.after(() => server.close());
  // Another site: the same server by another name, whose frame runs apart
  // from the page, with no guard of the kit's in it.
  routes["/far-frame"] = { body: page(frame(`${origin.replace("127.0.0.1", "localhost")}/far`)) };
  const { env, started } = recordingHandlers(parent);
  Object.assign(env, { DBUS_SESSION_BUS_ADDRESS: bus.address, XDG_RUNTIME_DIR: bus.runtime });
  // Each way in a browser of its own: a browser that has handed one such
  // address on holds back the next ones for a while.
  for (const [way, route, status] of [
    ["a frame", "/frame", 0],
    ["a frame's redirect", "/frame-redirect", 0],
    ["another site's frame that moves there", "/far-frame", 0],
    ["the page's own move", "/moves", 0],
    ["a redirect of the address given", "/to-mail", 1],
  ]) {
    const result = await run([`${origin}${route}`, "--out", path.join(parent, route.slice(1)), "--json"], env);
    assert.equal(result.status, status, `${way}: ${result.stderr}`);
    if (way === "a frame" || way === "the page's own move") assert.match(JSON.parse(result.stdout).notes.join("\n"), /The page tried to open mailto:(frame|own)@example\.com.*, which is not a web address: it was not opened\./, way);
    assert.deepEqual(bus.calls().slice(1), [], `the browser did not reach the bus for ${way}`);
    assert.equal(started(), "", `nothing started for ${way}`);
  }
});

// A page that goes to mailto: as it loads, by a script and by a refresh,
// asks for a window at one and has a frame at news:, which Chrome on Linux
// handed to xdg-email and xdg-open, after asking xdg-settings, without
// asking anyone: the user's mail program would start with what the site
// wrote. A redirect to mailto: reaches the browser too, and is no page.
test("no page makes the browser start a program of this machine, by moving to mailto: as it loads, by a refresh, a window, a frame at news: or a frame that redirects to mailto:, and an address that redirects to mailto: gets no kit and says so", { skip: noBrowser || (process.platform !== "linux" && "the browser hands these addresses to programs on PATH on Linux and the like only"), timeout: 240_000 }, async () => {
  const page = (head, body) => `<!doctype html><html><head><title>Mail</title>${head}</head><body><h1>Write to us</h1><p>A page that wants you to write.</p>${body}</body></html>`;
  const { server, origin } = await serve({
    "/moves": { body: page("", '<iframe src="news:comp.lang.c"></iframe><iframe src="/frame-to-mail"></iframe><script>location.href = "mailto:hello@example.com?subject=Hi"; window.open("mailto:window@example.com");</script>') },
    "/refresh": { body: page('<meta http-equiv="refresh" content="0;url=mailto:refresh@example.com">', "") },
    "/to-mail": { status: 302, headers: { location: "mailto:redirect@example.com" } },
    "/frame-to-mail": { status: 302, headers: { location: "mailto:frame@example.com" } },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-mailto-"));
  const { env, started } = recordingHandlers(parent);
  try {
    const moves = await run([`${origin}/moves`, "--out", path.join(parent, "moves"), "--json"], env);
    assert.equal(moves.status, 0, moves.stderr);
    const { notes } = JSON.parse(moves.stdout);
    // Of the four the page tried, the first three by their text are named,
    // whatever order the browser told of them in, which a busy machine can
    // change, and the fourth, news:comp.lang.c, is counted past them.
    const named = ["mailto:frame@example.com", "mailto:hello@example.com?subject=Hi", "mailto:window@example.com"];
    assert.deepEqual(
      notes.filter((note) => /^(The page tried to open|It tried) /.test(note)),
      [...named.map((url) => `The page tried to open ${url}, which is not a web address: it was not opened.`), "It tried 1 more address that is not a web address as well."],
      notes.join("\n"),
    );
    const refresh = await run([`${origin}/refresh`, "--out", path.join(parent, "refresh"), "--json"], env);
    assert.equal(refresh.status, 0, refresh.stderr);
    assert.ok(JSON.parse(refresh.stdout).notes.includes("The page tried to open mailto:refresh@example.com, which is not a web address: it was not opened."), refresh.stdout);
    const redirect = await run([`${origin}/to-mail`, "--out", path.join(parent, "redirect")], env);
    assert.equal(redirect.status, 1, redirect.stdout);
    assert.ok(redirect.stderr.includes(`easyfontkit: ${origin}/to-mail led to mailto:redirect@example.com, which is not a web address, so no kit was made. Give the address of a page of the site itself.\n`), redirect.stderr);
    assert.equal(fs.existsSync(path.join(parent, "redirect")), false, "nothing written");
    assert.equal(started(), "", "no program of the machine was started");
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// Where strace may follow a program and every program it starts, as Linux
// lets a process trace its own children (Yama's ptrace_scope 1, Ubuntu's
// own): false, else why not. Not null, which node:test reports as a skip
// of a test it runs all the same.
const noStrace = (() => {
  if (process.platform !== "linux") return "strace is for Linux";
  const probe = spawnSync("strace", ["-f", "-qq", "-e", "trace=execve", "-o", "/dev/null", "--", "true"], { encoding: "utf8", timeout: 30_000 });
  return probe.status === 0 ? false : `no strace that may follow a program here: ${(probe.stderr || String(probe.error)).trim()}`;
})();

// The browser, through a wrapper CHROME_PATH names, under strace, which
// writes down every program the browser and its helpers start or try to
// start, with its command line, as /proc read now and then cannot: true,
// which the stand-ins led to until 0.2.0, ran for a millisecond. One file
// for each process, `log` and its pid, so no line of one is cut by
// another's. strace hands the browser its pipe on file descriptors 3 and 4
// as it got them. Gives the wrapper.
function tracedChrome(folder, log) {
  const wrapper = path.join(folder, `traced-chrome-${path.basename(log)}`);
  fs.writeFileSync(wrapper, `#!/bin/sh\nexec strace -f -ff -qq -e trace=execve -s 65536 -o ${shText(log)} -- ${shText(findChrome())} "$@"\n`, { mode: 0o755 });
  return wrapper;
}

// Each start of a program strace wrote down for the wrapper of `log`: the
// program, its command line as strace writes it and how it ended (0, or -1
// and the error's name).
function execs(log) {
  const files = fs.readdirSync(path.dirname(log)).filter((name) => name.startsWith(`${path.basename(log)}.`));
  return files
    .flatMap((name) => fs.readFileSync(path.join(path.dirname(log), name), "utf8").replace(/ <unfinished \.\.\.>\n<\.\.\. execve resumed>/g, "").split("\n"))
    .map((line) => /^execve\("((?:[^"\\]|\\.)*)", \[(.*)\](?:, 0x[0-9a-f]+ \/\* \d+ vars? \*\/)?\) = (0|-1 [A-Z]+)/.exec(line))
    .filter(Boolean)
    .map(([, program, args, result]) => ({ program, args, result }));
}

// Chrome on Linux hands a frame's mailto: address, a frame's redirect to
// one and a frame at a scheme of its own to xdg-settings and xdg-email,
// which it finds through PATH as glibc's execvp does, with no portal on its
// cut session bus, and the stand-ins come first there. Each is a link to
// itself, so the start fails with ELOOP and execvp looks no further: no
// program starts, and no process holds the page's address or scheme on its
// command line, where every user of the machine can read it. Until 0.2.0
// each stand-in was a link to true, which ran with them on its command line
// (seen on Chrome 155: xdg-settings check default-url-scheme-handler <the
// page's scheme> and xdg-email <the page's mailto: address>).
test("on Linux a page's mailto: frame, a frame's redirect to mailto: and a frame at a scheme of its own start no program: every start of a stand-in the browser tries fails with ELOOP, no program of that name is tried after it, and none starts with the page's address or scheme on its command line", { skip: noBrowser || noStrace, timeout: 300_000 }, async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-traced-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const canary = `zqs${process.pid}k${Date.now().toString(36)}`;
  const page = (frame) => `<!doctype html><html><head><title>Mail</title></head><body><h1>Write to us</h1><p>A page that wants you to write.</p><iframe src="${frame}" style="width:1px;height:1px;border:0"></iframe></body></html>`;
  const { server, origin } = await serve({
    "/mail": { body: page(`mailto:${canary}m@example.com?subject=${canary}`) },
    "/redirect": { body: page("/to-mail") },
    "/to-mail": { status: 302, headers: { location: `mailto:${canary}r@example.com` } },
    "/scheme": { body: page(`${canary}s:x`) },
  });
  t.after(() => server.close());
  // Programs by those names later on PATH, which write down that they ran.
  const { env, started } = recordingHandlers(parent);
  // Each way in a browser of its own: a browser that has handed one such
  // address on holds back the next ones for a while.
  for (const way of ["mail", "redirect", "scheme"]) {
    const log = path.join(parent, `${way}.strace`);
    const result = await run([`${origin}/${way}`, "--out", path.join(parent, way), "--json"], { ...env, CHROME_PATH: tracedChrome(parent, log) });
    assert.equal(result.status, 0, `${way}: ${result.stderr}`);
    const all = execs(log);
    const handed = all.filter(({ args }) => args.includes(canary));
    // The browser did try: for an address, xdg-email with it, after
    // xdg-settings; for a scheme, xdg-settings with its name.
    assert.ok(handed.some(({ args }) => (way === "scheme" ? /^"xdg-settings", /.test(args) : /^"xdg-email", "mailto:/.test(args))), `${way}: the browser tried to hand it on\n${handed.map((e) => e.args).join("\n")}`);
    for (const { program, args, result: ended } of handed) {
      assert.equal(path.basename(path.dirname(program)), "stand-ins", `${way}: ${program}`);
      assert.equal(ended, "-1 ELOOP", `${way}: ${args}`);
    }
    // No program of those names was tried anywhere else, nor started.
    assert.deepEqual(all.filter(({ program }) => /\/(xdg-[a-z]+|x-www-browser|www-browser|sensible-browser)$/.test(program) && path.basename(path.dirname(program)) !== "stand-ins"), [], way);
    assert.deepEqual(all.filter(({ args, result: ended }) => args.includes(canary) && ended === "0"), [], way);
  }
  assert.equal(started(), "", "no program of the machine was started");
});

// What a terminal or a reader takes as a command, and what turns text around
// (the train's rule of 2026-12-16, kit lessons 3.18): CSI, OSC 52, which
// writes to the clipboard, OSC 0, which sets the title, their 8-bit C1
// forms, DEL, NEL and U+202E.
const HOSTILE_TEXT = "\x1b[31m\x1b[2J\x1b]52;c;ZXZpbA==\x07\x1b]0;zqTITLE\x07\x9b31m\x9d0;zqC1\x9c\x7f\x85\u{202e}";
// Every character that acts on a terminal or hides in text, but the line
// feed between the lines of a file.
const RAW_TEXT = /[\x00-\x09\x0b-\x1f\x7f-\x9f\u{61c}\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2060}-\u{2069}\u{feff}]/u;
const noRaw = (label, text) => {
  const at = String(text).search(RAW_TEXT);
  assert.equal(at, -1, `${label} holds ${JSON.stringify(String(text).slice(Math.max(0, at - 20), at + 20))}`);
};

test("no control character or character that turns text around reaches the terminal, the JSON, FONTS.md, fonts.css or fonts.json raw: CSI, OSC 52 and OSC 0, their 8-bit forms, DEL, NEL and U+202E in a FontFace's and a style sheet's font names, a font file's license text, maker, designer, copyright and license address, a bot check's title and the folder's name each come out escaped", { skip: noBrowser, timeout: 300_000 }, async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-escape-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const evil = HOSTILE_TEXT;
  // A text as a CSS string writes it, every one of those characters as its
  // hex escape, so the page's own bytes are plain.
  const css = (text) => Array.from(text, (c) => (RAW_TEXT.test(c) || /["\\]/.test(c) ? `\\${c.codePointAt(0).toString(16)} ` : c)).join("");
  const face = interAs({ names: { 0: `Copyright 2026 ${evil} Face`, 1: `Face ${evil} Sans`, 2: "Regular", 4: `Face ${evil} Sans`, 6: "FaceSans-Regular", 8: `Maker ${evil}`, 9: `Designer ${evil}`, 13: `Licensed to the site only ${evil}`, 14: `https://license.example/${evil}` } });
  const sheet = interAs({ names: { 1: `Sheet ${evil} Grotesk`, 2: "Regular", 4: `Sheet ${evil} Grotesk`, 6: "SheetGrotesk-Regular", 8: "Sheet Type", 13: `Webfont sold by Sheet Type ${evil}` } });
  const { server, origin } = await serve({
    "/": {
      body: `<!doctype html><html><head><meta charset="utf-8"><title>Fonts ${evil}</title>
      <style>@font-face { font-family: "${css(`Sheet ${evil} Name`)}"; src: url("/sheet.ttf") format("truetype"); }
      h1 { font-family: "${css(`Sheet ${evil} Name`)}", sans-serif; }</style></head>
      <body><h1>Words of the heading</h1><p>The body text of the page, drawn with a face its script made.</p><button>Start</button>
      <script>
        const face = new FontFace(${JSON.stringify(`Face ${evil} Name`)}, "url(/face.ttf)");
        document.fonts.add(face);
        face.load().then(() => { for (const el of document.querySelectorAll("p, button")) el.style.fontFamily = CSS.escape(face.family) + ", sans-serif"; });
      </script></body></html>`,
    },
    "/face.ttf": { type: "font/ttf", body: face },
    "/sheet.ttf": { type: "font/ttf", body: sheet },
    "/check": { body: `<!doctype html><html><head><meta charset="utf-8"><title>Just a moment... ${evil}</title></head><body><h1>Checking your browser</h1></body></html>` },
  });
  t.after(() => server.close());
  // A folder whose own name holds them too.
  const folder = (name) => path.join(parent, `${name}\x1b]0;zqDIR\x07\x9b\x85\u{202e}`);
  const kit = folder("kit");
  const text = await run([`${origin}/`, "--out", kit]);
  assert.equal(text.status, 0, text.stderr);
  noRaw("the summary", text.stdout);
  noRaw("the progress lines", text.stderr);
  // The names are there, escaped, not left out: the OSC 0 title's words
  // stand on the lines of the roles drawn with them.
  assert.match(text.stdout, /^ {2}(Headings|Body) .*zqTITLE/m);
  assert.match(text.stdout, /zqDIR/);
  const json = await run([`${origin}/`, "--out", folder("json"), "--json"]);
  assert.equal(json.status, 0, json.stderr);
  noRaw("--json", json.stdout);
  const printed = JSON.parse(json.stdout);
  for (const file of ["FONTS.md", "fonts.css", "fonts.json"]) noRaw(file, fs.readFileSync(path.join(kit, file), "utf8"));
  // The JSON keeps every name as the page and the font gave it.
  const written = JSON.parse(fs.readFileSync(path.join(kit, "fonts.json"), "utf8"));
  for (const kitJson of [printed, written]) {
    const names = kitJson.families.flatMap((family) => [family.name, ...(family.cssNames || []), family.license.maker || "", family.license.text || "", family.license.url || ""]);
    assert.ok(names.some((name) => name.includes(evil)), JSON.stringify(names).slice(0, 400));
  }
  const fontsMd = fs.readFileSync(path.join(kit, "FONTS.md"), "utf8");
  assert.match(fontsMd, /zqTITLE/);
  // fonts.css names each family as a CSS string with those characters as
  // hex escapes, as CSS reads them back: the FontFace's name as the page
  // gave it, and the style sheet's as Chrome gives its CSS, which writes its
  // C0 and DEL as escapes of its own.
  const fontsCss = fs.readFileSync(path.join(kit, "fonts.css"), "utf8");
  for (const escaped of ["\\1b ]52;c;ZXZpbA==\\7 \\1b ]0;zqTITLE\\7 \\9b 31m\\9d 0;zqC1\\9c \\7f \\85 \\202e ", "\\9b 31m\\9d 0;zqC1\\9c "]) assert.ok(fontsCss.includes(escaped), `${escaped}\n${fontsCss.slice(0, 900)}`);
  // A bot check's title, in its refusal on stderr and in --json.
  for (const flags of [[], ["--json"]]) {
    const check = await run([`${origin}/check`, "--out", folder("check"), ...flags]);
    assert.equal(check.status, 1, check.stderr);
    // Chrome gives the title with its C0 controls as spaces, and its C1
    // controls and U+202E as they are, which the line gives as ?.
    assert.match(check.stderr, /bot check \("Just a moment\.\.\. .*zqTITLE \?31m\?0;zqC1\? \?\?"\)/);
    noRaw("a bot check's refusal", check.stderr);
    noRaw("a bot check's JSON", check.stdout);
  }
  // A refusal that names the folder.
  const theirs = folder("theirs");
  fs.mkdirSync(theirs);
  fs.writeFileSync(path.join(theirs, "notes.txt"), "mine");
  const refused = await run([`${origin}/`, "--out", theirs, "--json"]);
  assert.equal(refused.status, 1, refused.stderr);
  noRaw("a refusal of the folder", refused.stderr);
  noRaw("a refusal of the folder in JSON", refused.stdout);
  assert.match(JSON.parse(refused.stdout).error, /holds no earlier font kit/);
});

// The guard holds on every system, as it is the page's own browser that
// cancels the move: a script's move to mailto: never reaches the part of
// the browser that would hand it out.
test("a page's own move to an address that is not a web address is cancelled in the page before the browser acts on it, and the address is kept for the notes", { skip: noBrowser, timeout: 120_000 }, async () => {
  const { server, origin } = await serve({
    "/": { body: '<!doctype html><html><head><title>Mail</title></head><body><h1>Hi</h1><script>location.href = "mailto:hello@example.com";</script></body></html>' },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-guard-"));
  const { env, started } = recordingHandlers(parent);
  const saved = { ...process.env };
  Object.assign(process.env, env);
  for (const name of Object.keys(saved)) if (!(name in env)) delete process.env[name];
  let chrome;
  try {
    setTimeLimit(60_000);
    chrome = await launch({ width: 800, height: 600 });
    const cdp = await openPage(chrome, { width: 800, height: 600 });
    await navigate(cdp, `${origin}/`);
    await sleep(500);
    assert.deepEqual(await triedSoFar(cdp), [{ url: "mailto:hello@example.com", how: "cancelled" }]);
    cdp.close();
    assert.equal(started(), "", "no program of the machine was started");
  } finally {
    if (chrome) await chrome.close();
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
    setTimeLimit(120_000);
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// A page that tries 55 addresses that are not web addresses, by a script
// that sets location.href to each, in one order, the other, and each twice:
// the guard cancels every one, and Chrome 155 told every one to the run's own
// record as asked as well. The guard's own list is read in its world, as
// triedSoFar reads no more than 50 of it: it holds 50 also when each address
// the page tries is less than all it holds, as in the second order.
test("of more than 50 addresses that are not web addresses one document tries, the guard keeps the 50 least by their text, each once, as the run's own list of them does, so the notes made of what it kept are the same whatever order the page tried them in and name no address the guard cancelled as one the system may have opened, where it kept the first 20 it cancelled and the notes said that of the 21st to the 23rd the page tried", { skip: noBrowser, timeout: 120_000 }, async () => {
  const { record } = require("../skills/easyfontkit/scripts/lib/scan");
  const addresses = Array.from({ length: 55 }, (_, i) => `mailto:a${String(i).padStart(2, "0")}@example.invalid`);
  const tries = (list) => ({ body: `<!doctype html><html><head><title>Tries</title></head><body><h1>Tries</h1><p>A page that tries addresses that are not web addresses.</p><script>for (const url of ${JSON.stringify(list)}) location.href = url;</script></body></html>` });
  const { server, origin } = await serve({ "/up": tries(addresses), "/down": tries([...addresses].reverse()), "/twice": tries([...addresses, ...addresses].reverse()) });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-tries-"));
  const { env, started } = recordingHandlers(parent);
  const saved = { ...process.env };
  Object.assign(process.env, env);
  for (const name of Object.keys(saved)) if (!(name in env)) delete process.env[name];
  let chrome;
  try {
    setTimeLimit(60_000);
    chrome = await launch({ width: 800, height: 600 });
    const seen = {};
    for (const name of ["up", "down", "twice"]) {
      const cdp = await openPage(chrome, { width: 800, height: 600 });
      const recorded = record(cdp);
      await navigate(cdp, `${origin}/${name}`);
      await sleep(500);
      const kept = await triedSoFar(cdp);
      const tried = [...recorded.tried, ...kept];
      const { frameTree } = await cdp.send("Page.getFrameTree", {}, 5_000);
      const { executionContextId } = await cdp.send("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: GUARD_WORLD }, 5_000);
      const { result } = await cdp.send("Runtime.evaluate", { expression: "globalThis.easyfontkitTried.length", contextId: executionContextId, returnByValue: true }, 5_000);
      seen[name] = { kept, holds: result.value, notes: triedNotes(tried), sandboxed: triedNotes(tried, { sandboxed: true }) };
      cdp.close();
    }
    // With a browser installed as a snap or a Flatpak, where an address the
    // guard did not keep is named first, as one the system may have opened.
    assert.deepEqual(seen.up.sandboxed.slice(0, 3), addresses.slice(0, 3).map((url) => `The page tried to open ${url}, which is not a web address: it was not opened.`));
    assert.deepEqual(seen.up.kept, addresses.slice(0, 50).map((url) => ({ url, how: "cancelled" })));
    assert.deepEqual([seen.up.holds, seen.down.holds, seen.twice.holds], [50, 50, 50], "the guard's own list holds 50");
    assert.deepEqual(seen.down, seen.up);
    assert.deepEqual(seen.twice, seen.up);
    assert.equal(started(), "", "no program of the machine was started");
  } finally {
    if (chrome) await chrome.close();
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
    setTimeLimit(120_000);
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// A page that tries 55 addresses of the browser's own, at chrome-extension:,
// and then one at mailto:, by a script that sets location.href to each. The
// guard cancels every one and keeps those the run's own list keeps
// (handedOut in chrome.js), the mailto: address alone. In 0.1.6 the first
// 20 of the browser's own took its place in the guard, and the run's list,
// which keeps it, made it one the system may have opened.
test("the guard keeps only the addresses the run's own list of them keeps, and still cancels the others, so a page that tries more than 50 addresses of the browser's own, at chrome-extension:, and then one at mailto: gets that address named as not opened, where the guard kept the first 20 of the browser's own in its place and the notes said the system may have opened it", { skip: noBrowser, timeout: 120_000 }, async () => {
  const { record } = require("../skills/easyfontkit/scripts/lib/scan");
  const own = Array.from({ length: 55 }, (_, i) => `chrome-extension://${"a".repeat(32)}/${String(i).padStart(2, "0")}.html`);
  const mail = "mailto:a@example.invalid";
  const { server, origin } = await serve({
    "/": { body: `<!doctype html><html><head><title>Tries</title></head><body><h1>Tries</h1><p>A page that tries addresses that are not web addresses.</p><script>for (const url of ${JSON.stringify([...own, mail])}) location.href = url;</script></body></html>` },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-own-"));
  const { env, started } = recordingHandlers(parent);
  const saved = { ...process.env };
  Object.assign(process.env, env);
  for (const name of Object.keys(saved)) if (!(name in env)) delete process.env[name];
  let chrome;
  try {
    setTimeLimit(60_000);
    chrome = await launch({ width: 800, height: 600 });
    const cdp = await openPage(chrome, { width: 800, height: 600 });
    const recorded = record(cdp);
    await navigate(cdp, `${origin}/`);
    await sleep(500);
    const kept = await triedSoFar(cdp);
    cdp.close();
    assert.deepEqual(kept, [{ url: mail, how: "cancelled" }]);
    assert.deepEqual(triedNotes([...recorded.tried, ...kept], { sandboxed: true }), [`The page tried to open ${mail}, which is not a web address: it was not opened.`]);
    assert.equal(started(), "", "no program of the machine was started");
  } finally {
    if (chrome) await chrome.close();
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
    setTimeLimit(120_000);
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// A frame of another site runs apart from the page, in a process of its
// own, which the page's guard does not reach: it is held as it starts until
// it has a guard of its own.
test("a frame of another site, which runs apart from the page, gets the guard too: its own move to an address that is not a web address is cancelled before the browser acts on it, on every system, and noted as not opened", { skip: noBrowser, timeout: 180_000 }, async (t) => {
  const page = (body) => `<!doctype html><html><head><title>Mail</title></head><body><h1>Write to us</h1><p>A page that wants you to write.</p>${body}</body></html>`;
  const routes = { "/far": { body: page('<script>setTimeout(() => (location.href = "mailto:far@example.com"), 200);</script>') } };
  const { server, origin } = await serve(routes);
  t.after(() => server.close());
  // Another site: the same server by another name.
  routes["/far-frame"] = { body: page(`<iframe src="${origin.replace("127.0.0.1", "localhost")}/far" style="width:1px;height:1px;border:0"></iframe>`) };
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-farframe-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const { env, started } = recordingHandlers(parent);
  const saved = { ...process.env };
  Object.assign(process.env, env);
  for (const name of Object.keys(saved)) if (!(name in env)) delete process.env[name];
  let chrome;
  try {
    setTimeLimit(60_000);
    chrome = await launch({ width: 800, height: 600 });
    const cdp = await openPage(chrome, { width: 800, height: 600 });
    await navigate(cdp, `${origin}/far-frame`);
    let tried = [];
    for (let waited = 0; waited < 15_000 && !tried.length; waited += 500) {
      await sleep(500);
      tried = await triedSoFar(cdp);
    }
    assert.deepEqual(tried, [{ url: "mailto:far@example.com", how: "cancelled" }]);
    cdp.close();
  } finally {
    if (chrome) await chrome.close();
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
    setTimeLimit(120_000);
  }
  const result = await run([`${origin}/far-frame`, "--out", path.join(parent, "kit"), "--json"], env);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).notes, ["The page tried to open mailto:far@example.com, which is not a web address: it was not opened."]);
  assert.equal(started(), "", "no program of the machine was started");
});

// A frame of another site tells what it does on a session of its own, and a
// redirect of a frame in it, which the browser hands on as it would the
// frame's first address, is told there alone.
test("a frame in a frame of another site that is redirected to an address that is not a web address is noted as one that reached the browser, which on Linux starts nothing, where FONTS.md said nothing of it", { skip: noBrowser || (process.platform !== "linux" && "the browser hands such an address to the system on macOS and Windows"), timeout: 180_000 }, async (t) => {
  const page = (body) => `<!doctype html><html><head><title>Mail</title></head><body><h1>Write to us</h1><p>A page that wants you to write.</p>${body}</body></html>`;
  const routes = {
    "/inner": { body: page('<iframe src="/to-mail" style="width:1px;height:1px;border:0"></iframe>') },
    "/to-mail": { status: 302, headers: { location: "mailto:inner-redirect@example.com" } },
  };
  const { server, origin } = await serve(routes);
  t.after(() => server.close());
  // Another site: the same server by another name.
  routes["/outer"] = { body: page(`<iframe src="${origin.replace("127.0.0.1", "localhost")}/inner" style="width:300px;height:100px;border:0"></iframe>`) };
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-farredirect-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const { env, started } = recordingHandlers(parent);
  const result = await run([`${origin}/outer`, "--out", path.join(parent, "kit"), "--json"], env);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).notes, ["The page tried to open mailto:inner-redirect@example.com, which is not a web address: it was not opened."]);
  assert.equal(started(), "", "no program of the machine was started");
});

test("an address a page tried in more than one way is noted by the way that went furthest: one the browser began to go to, as a frame's first address, over a move of the page's the guard cancelled, so a browser in a sandbox of its own may have opened it; three are named and the rest counted", () => {
  const url = "mailto:same@example.com";
  const notOpened = (address) => `The page tried to open ${address}, which is not a web address: it was not opened.`;
  const mayHave = `The page tried to open ${url}, which is not a web address, in a way easyfontkit may not stop in a browser installed as a snap or a Flatpak, so the system may have opened it with a program of its own, such as the mail program.`;
  const tries = [{ url, how: "asked" }, { url, how: "started" }, { url, how: "cancelled" }];
  assert.deepEqual(triedNotes(tries, { sandboxed: true }), [mayHave]);
  assert.deepEqual(triedNotes([...tries].reverse(), { sandboxed: true }), [mayHave]);
  assert.deepEqual(triedNotes([{ url, how: "window" }, { url, how: "started" }], { sandboxed: true }), [mayHave]);
  // A move the guard cancelled, and a window the browser does not open
  // without a click, were not opened in any browser.
  assert.deepEqual(triedNotes([{ url, how: "asked" }, { url, how: "cancelled" }], { sandboxed: true }), [notOpened(url)]);
  assert.deepEqual(triedNotes([{ url, how: "cancelled" }, { url, how: "window" }], { sandboxed: true }), [notOpened(url)]);
  const many = (n) => Array.from({ length: n }, (_, i) => ({ url: `mailto:${i}@example.com`, how: "cancelled" }));
  assert.deepEqual(triedNotes(many(4)), [...many(3).map(({ url: address }) => notOpened(address)), "It tried 1 more address that is not a web address as well."]);
  assert.deepEqual(triedNotes(many(5)).slice(3), ["It tried 2 more addresses that are not web addresses as well."]);
});

test("of the addresses that are not web addresses a page tried, those the system may have opened, as in a browser installed as a snap or a Flatpak, are named before those that were not opened, so a note says the system may have opened one, where the first three tried were named and one that went further was counted with the rest", () => {
  const { STAND_INS } = require("../skills/easyfontkit/scripts/lib/chrome");
  const notOpened = (address) => `The page tried to open ${address}, which is not a web address: it was not opened.`;
  const mayHave = (address) => `The page tried to open ${address}, which is not a web address, in a way easyfontkit may not stop in a browser installed as a snap or a Flatpak, so the system may have opened it with a program of its own, such as the mail program.`;
  const cancelled = ["a", "b", "c"].map((name) => ({ url: `mailto:${name}@example.invalid`, how: "cancelled" }));
  const started = { url: "mailto:d@example.invalid", how: "started" };
  const window = { url: "mailto:e@example.invalid", how: "window" };
  assert.deepEqual(triedNotes([...cancelled, window, started], { sandboxed: true }), [mayHave(started.url), notOpened(cancelled[0].url), notOpened(cancelled[1].url), "It tried 2 more addresses that are not web addresses as well."]);
  // Where every such address found the stand-ins, as on Linux in a browser
  // outside a sandbox, the first three by their text are named.
  if (STAND_INS) assert.deepEqual(triedNotes([...cancelled, started]), [...cancelled.map(({ url }) => notOpened(url)), "It tried 1 more address that is not a web address as well."]);
});

// Every order of a few things.
const orders = (items) => (items.length <= 1 ? [items] : items.flatMap((item, at) => orders([...items.slice(0, at), ...items.slice(at + 1)]).map((rest) => [item, ...rest])));

test("the notes on the addresses that are not web addresses a page tried name the same three, by their text, whatever order the browser told of them in, those the system may have opened first, where the three named and their order followed the order told", () => {
  const notOpened = (address) => `The page tried to open ${address}, which is not a web address: it was not opened.`;
  const mayHave = (address) => `The page tried to open ${address}, which is not a web address, in a way easyfontkit may not stop in a browser installed as a snap or a Flatpak, so the system may have opened it with a program of its own, such as the mail program.`;
  // The four addresses the page of the mailto test tries, each cancelled by
  // the guard, in every order several sessions of the browser can tell of
  // them in.
  const four = ["news:comp.lang.c", "mailto:window@example.com", "mailto:hello@example.com?subject=Hi", "mailto:frame@example.com"].map((url) => ({ url, how: "cancelled" }));
  for (const order of orders(four)) {
    assert.deepEqual(
      triedNotes(order),
      [...["mailto:frame@example.com", "mailto:hello@example.com?subject=Hi", "mailto:window@example.com"].map(notOpened), "It tried 1 more address that is not a web address as well."],
      order.map(({ url }) => url).join(" "),
    );
  }
  // In a browser in a sandbox of its own, two frames' first addresses reached
  // it: they are named first, each group by its text.
  const tried = [{ url: "mailto:b@example.com", how: "started" }, { url: "mailto:a@example.com", how: "cancelled" }, { url: "mailto:c@example.com", how: "started" }];
  for (const order of orders(tried)) {
    assert.deepEqual(triedNotes(order, { sandboxed: true }), [mayHave("mailto:b@example.com"), mayHave("mailto:c@example.com"), notOpened("mailto:a@example.com")], order.map(({ url }) => url).join(" "));
  }
});

test("the notes on the font files a run did not read name the first of each kind by address, or key, as text, and the notes on those that were not usable stand in that order, and one address's by reason, whatever order the files came in and however their labels sort, where both followed the order the browser's answers came in", () => {
  const key = (n) => `data:sha1,${String(n).repeat(40)}`;
  const at = (name) => `https://acme.example/fonts/${name}`;
  const unread = [
    { url: at("b.woff2"), label: at("b.woff2"), why: "big" },
    { url: at("c.woff2"), label: at("c.woff2"), why: "dropped" },
    { url: at("a.woff2"), label: at("a.woff2"), why: "big" },
    { url: key(7), label: "a font the page gave as a data: address (font/woff2, 3 KB)", why: "dropped" },
  ];
  for (const order of orders(unread)) {
    assert.deepEqual(
      unreadNotes(order),
      [
        `2 font files, the first of them ${at("a.woff2")}, were not read, as each is larger than the 64 MB easyfontkit reads of one font file.`,
        "2 font files, the first of them a font the page gave as a data: address (font/woff2, 3 KB), were not read, as the browser no longer held them when easyfontkit asked for them, which can happen when a page's font files come at the same moment.",
      ],
      order.map(({ url }) => url).join(" "),
    );
  }
  // Two fonts given as data: addresses whose labels sort the other way from
  // their keys: the first by key.
  const given = (size, type) => `a font the page gave as a data: address (${type}, ${size} KB)`;
  const keyed = [
    { url: key(1), label: given(9, "font/woff2"), why: "big" },
    { url: key(2), label: given(1, "font/ttf"), why: "big" },
  ];
  for (const order of orders(keyed)) {
    assert.deepEqual(unreadNotes(order), [`2 font files, the first of them ${given(9, "font/woff2")}, were not read, as each is larger than the 64 MB easyfontkit reads of one font file.`], order.map(({ url }) => url).join(" "));
  }
  const skipped = [
    { url: at("page.woff2"), label: at("page.woff2"), reason: "not a font file" },
    { url: at("gone.woff2"), label: at("gone.woff2"), reason: "the server answered 404" },
    { url: key(3), label: "a font the page gave as a data: address (font/ttf, 1 KB)", reason: "not a font file" },
  ];
  for (const order of orders(skipped)) {
    assert.deepEqual(
      skippedNotes(order),
      [
        "A font the page gave as a data: address (font/ttf, 1 KB) was not a usable font file: not a font file.",
        `${at("gone.woff2")} was not a usable font file: the server answered 404.`,
        `${at("page.woff2")} was not a usable font file: not a font file.`,
      ],
      order.map(({ url }) => url).join(" "),
    );
  }
  // The same two fonts that were no font file, and one address whose two
  // answers were not usable for two reasons.
  const twice = [
    { url: key(1), label: given(9, "font/woff2"), reason: "not a font file" },
    { url: key(2), label: given(1, "font/ttf"), reason: "not a font file" },
    { url: at("twice.woff2"), label: at("twice.woff2"), reason: "the server sent an empty file" },
    { url: at("twice.woff2"), label: at("twice.woff2"), reason: "not a font file" },
  ];
  for (const order of orders(twice)) {
    assert.deepEqual(
      skippedNotes(order),
      [
        `A font the page gave as a data: address (font/woff2, 9 KB) was not a usable font file: not a font file.`,
        `A font the page gave as a data: address (font/ttf, 1 KB) was not a usable font file: not a font file.`,
        `${at("twice.woff2")} was not a usable font file: not a font file.`,
        `${at("twice.woff2")} was not a usable font file: the server sent an empty file.`,
      ],
      order.map(({ url, reason }) => `${url} ${reason}`).join(" "),
    );
  }
});

test("the notes on the page's style sheets that did not load while it was read name each sheet once with the least of its errors, and of its blocked reasons, three by address as text and the rest counted, whatever order they came in, and a page the walk left with page below it, for lack of time, at its 40th screen or where it stopped moving, is noted with how far down it was read, in the page or in the element of it the walk ended in, which the note names, where a run said nothing of either", () => {
  const at = (name) => `https://acme.example/${name}`;
  const didNot = (sheet, why) => `The style sheet ${sheet} did not load while the page was read (${why}): fonts it asks for may be missing from the kit.`;
  const lost = [
    { sheet: at("d.css"), error: "net::ERR_EMPTY_RESPONSE" },
    { sheet: at("b.css"), error: "net::ERR_INVALID_CHUNKED_ENCODING" },
    { sheet: "https://cdn.example/fonts.css", error: "", blocked: "other" },
    { sheet: at("b.css"), error: "net::ERR_EMPTY_RESPONSE" },
    { sheet: at("a.css"), error: "net::ERR_CONTENT_LENGTH_MISMATCH" },
  ];
  for (const order of orders(lost)) {
    assert.deepEqual(
      lostNotes(order),
      [didNot(at("a.css"), "net::ERR_CONTENT_LENGTH_MISMATCH"), didNot(at("b.css"), "net::ERR_EMPTY_RESPONSE"), didNot(at("d.css"), "net::ERR_EMPTY_RESPONSE"), "1 more of the page's style sheets did not load while it was read."],
      order.map(({ sheet, error }) => `${sheet} ${error}`).join(" "),
    );
  }
  assert.deepEqual(lostNotes([{ sheet: "https://cdn.example/fonts.css", error: "", blocked: "other" }]), [didNot("https://cdn.example/fonts.css", "blocked: other")]);
  // One sheet blocked for two reasons with one error: the least reason.
  const blocked = [
    { sheet: at("x.css"), error: "", blocked: "other" },
    { sheet: at("x.css"), error: "", blocked: "inspector" },
  ];
  for (const order of orders(blocked)) assert.deepEqual(lostNotes(order), [didNot(at("x.css"), "blocked: inspector")], order.map(({ blocked: why }) => why).join(" "));
  // A sheet still on its way when the read ended, which has no error.
  assert.deepEqual(lostNotes([{ sheet: at("e.css"), error: "" }]), [`The style sheet ${at("e.css")} did not load while the page was read: fonts it asks for may be missing from the kit.`]);
  assert.deepEqual(lostNotes([]), []);
  assert.deepEqual(walkNotes({ stopped: "time", down: 14_580, height: 18_164 }), ["The run's time ran short before the page was scrolled to its end (read down to 14,580 of 18,164 pixels): fonts used only further down may be missing from the kit. Give it more time with --timeout."]);
  assert.deepEqual(walkNotes({ stopped: "screens", down: 29_700, height: 1_061_000 }), ["The run scrolls at most 40 screens, which took it 29,700 of the page's 1,061,000 pixels down: fonts used only further down may be missing from the kit."]);
  assert.deepEqual(walkNotes({ stopped: "wheel", down: 2_340, height: 6_114 }), ["The page stopped scrolling before its end (read down to 2,340 of 6,114 pixels), as when its script stops it on the way down: fonts used only further down may be missing from the kit."]);
  // Where the walk ended in an element that scrolls inside the page, the
  // note names it and gives its figures.
  assert.deepEqual(walkNotes({ stopped: "time", down: 2_340, height: 6_114, element: "div#app" }), ["The run's time ran short before the element div#app, which scrolls inside the page, was scrolled to its end (read down to 2,340 of its 6,114 pixels): fonts used only further down in it may be missing from the kit. Give it more time with --timeout."]);
  assert.deepEqual(walkNotes({ stopped: "screens", down: 9_540, height: 20_000, element: "section#small" }), ["The run scrolls at most 40 screens, of the page and of the elements that scroll inside it, which took it 9,540 of the 20,000 pixels of the element section#small down: fonts used only further down in it may be missing from the kit."]);
  assert.deepEqual(walkNotes({ stopped: "wheel", down: 2_340, height: 6_114, element: "main.content" }), ["The element main.content, which scrolls inside the page, stopped moving before its end (read down to 2,340 of its 6,114 pixels), as when the page's script stops it on the way down: fonts used only further down in it may be missing from the kit."]);
  assert.deepEqual(walkNotes({ stopped: "", down: 6_700, height: 6_700, element: "div" }), [], "an element read to its end");
  assert.deepEqual(walkNotes({ stopped: "", down: 900, height: 18_164 }), [], "a page that did not move under the wheel, which says the wheel cannot move it");
  assert.deepEqual(walkNotes({ stopped: "", down: 5_000, height: 5_000 }), [], "a page read to its end");
});

test("the notes on the page's scripts, and the data its scripts asked for, that the browser lost as their connections were closed under it name each address once with the least of its errors, three by address as text and the rest counted, whatever order they came in, and say the kit may lack the fonts of what they build and to run again", () => {
  const at = (name) => `https://acme.example/${name}`;
  const script = (url, error) => `The script ${url} did not load while the page was read (${error}): fonts of what it puts on the page may be missing from the kit. Run easyfontkit again.`;
  const data = (url, error) => `The data ${url} that a script of the page asked for did not load while the page was read (${error}): fonts of what the script makes of it may be missing from the kit. Run easyfontkit again.`;
  const lost = [
    { url: at("d.js"), kind: "script", error: "net::ERR_CONNECTION_CLOSED" },
    { url: at("b.json"), kind: "data", error: "net::ERR_NETWORK_CHANGED" },
    { url: at("b.json"), kind: "data", error: "net::ERR_CONNECTION_CLOSED" },
    { url: at("a.js"), kind: "script", error: "net::ERR_SOCKET_NOT_CONNECTED" },
    { url: at("e.js"), kind: "script", error: "net::ERR_CONNECTION_CLOSED" },
  ];
  for (const order of orders(lost)) {
    assert.deepEqual(
      scriptNotes(order),
      [script(at("a.js"), "net::ERR_SOCKET_NOT_CONNECTED"), data(at("b.json"), "net::ERR_CONNECTION_CLOSED"), script(at("d.js"), "net::ERR_CONNECTION_CLOSED"), "1 more of the page's scripts and data did not load while it was read."],
      order.map(({ url, error }) => `${url} ${error}`).join(" "),
    );
  }
  assert.deepEqual(scriptNotes([]), []);
  assert.deepEqual(scriptNotes(), []);
});

test("the browser listens on no port, so no other program on the machine can read or drive it, and is driven over its pipe", { skip: noBrowser || (process.platform !== "linux" && "a process's sockets are read from /proc on Linux only") }, async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-port-"));
  const saved = process.env.TMPDIR;
  process.env.TMPDIR = parent;
  const screen = { width: 800, height: 600 };
  let chrome;
  try {
    // The ports are found: a listener of the test's own, named on its
    // command line, in the IPv4 table, also where the IPv6 one is missing.
    const tag = `easyfontkit-listener-${process.pid}`;
    const listener = spawn(process.execPath, ["-e", 'const s = require("net").createServer().listen(0, "127.0.0.1", () => console.log(s.address().port));', tag], { stdio: ["ignore", "pipe", "ignore"] });
    try {
      const port = Number(
        await new Promise((resolve, reject) => {
          listener.stdout.once("data", resolve);
          listener.once("exit", () => reject(new Error("the listener did not start")));
        }),
      );
      assert.deepEqual(listening(tag, ["/proc/net/tcp", "/proc/net/no-such-table"]), [port]);
    } finally {
      listener.kill("SIGKILL");
    }
    setTimeLimit(60_000);
    chrome = await launch(screen);
    const profile = fs.readdirSync(parent).find((name) => name.startsWith("easyfontkit-chrome-"));
    const cdp = await openPage(chrome, screen);
    const { result } = await cdp.send("Runtime.evaluate", { expression: "1 + 1", returnByValue: true });
    assert.equal(result.value, 2, "the tab answers over the pipe");
    assert.deepEqual(listening(profile), [], "ports the browser listens on");
    assert.equal(fs.existsSync(path.join(parent, profile, "DevToolsActivePort")), false);
    cdp.close();
  } finally {
    if (chrome) await chrome.close();
    if (saved === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = saved;
    setTimeLimit(120_000);
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a page that answers with an error is refused, naming the status and the address the run ended on, and the earlier kit stays", { skip: noBrowser }, async () => {
  // Error pages as servers send them, drawn in the browser's default font.
  const error = (title) => `<!doctype html><html><head><title>${title}</title></head><body><h1>${title}</h1><p>The page you asked for is not here.</p></body></html>`;
  const { server, origin } = await serve({
    // A frame that answers with an error is not the page.
    "/": { body: `<!doctype html><html><head><title>Home</title></head><body><h1>Home</h1><p>A page that loads.</p><iframe src="/missing"></iframe></body></html>` },
    "/missing": { status: 404, body: error("Not Found") },
    "/moved": { status: 302, headers: { location: "/gone/page.html" } },
    "/empty": { status: 404 },
    "/broken": { status: 500, body: error("Internal Server Error") },
    "/private": { status: 403, body: error("Forbidden") },
    "/old-home": { status: 301, headers: { location: "/" } },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-error-"));
  const dir = path.join(parent, "kit");
  const elsewhere = "Give the address of a page that loads without an error, like the site's home page.";
  try {
    earlierKitIn(dir);
    const before = snapshot(dir);
    const cli = await run([`${origin}/missing`, "--out", dir, "--json"]);
    const missing = `${origin}/missing answered with an error, HTTP 404 Not Found, so no kit was made. ${elsewhere}`;
    assert.equal(cli.status, 1);
    assert.deepEqual(JSON.parse(cli.stdout), { ok: false, error: missing });
    assert.equal(cli.stderr, `easyfontkit: ${missing}\n`);
    assert.deepEqual(snapshot(dir), before);
    const refused = {
      // A #fragment is not sent to the server, so it is not a redirect; nor
      // is a | that Chrome writes as %7C.
      "/missing#top": `${origin}/missing#top answered with an error, HTTP 404 Not Found, so no kit was made. ${elsewhere}`,
      "/old|page": `${origin}/old|page answered with an error, HTTP 404 Not Found, so no kit was made. ${elsewhere}`,
      "/moved": `${origin}/moved led to ${origin}/gone/page.html, which answered with an error, HTTP 404 Not Found, so no kit was made. ${elsewhere}`,
      // No page of its own: Chrome shows its error page, and the status says more.
      "/empty": `${origin}/empty answered with an error, HTTP 404 Not Found, so no kit was made. ${elsewhere}`,
      "/broken": `${origin}/broken answered with an error, HTTP 500 Internal Server Error, so no kit was made. The site may be down or busy; try again later.`,
      "/private": `${origin}/private answered with an error, HTTP 403 Forbidden, so no kit was made. The page may need a login, or the site may turn away headless browsers; check the page in a normal browser.`,
    };
    for (const [route, message] of Object.entries(refused)) {
      await assert.rejects(makeFontKit(`${origin}${route}`, { dir, timeLimit: 60_000 }), { message });
      assert.deepEqual(snapshot(dir), before, route);
    }
    // A redirect that ends on a page that loads makes a kit, as before.
    const { kit } = await makeFontKit(`${origin}/old-home`, { dir, timeLimit: 60_000 });
    assert.equal(kit.url, `${origin}/`);
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a run refused for an error page leaves nothing in the temp folder, also one too long for the socket Chrome makes there", { skip: noBrowser }, async () => {
  const { server, origin } = await serve({ "/missing": { status: 404, body: "<!doctype html><html><head><title>Not Found</title></head><body><h1>Not Found</h1></body></html>" } });
  // Over 32 bytes, so the profile's path leaves no room for the socket
  // Chrome makes in it, and over 70, so a folder of Chrome's own there
  // leaves none either.
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "e"));
  const folder = (letter, bytes) => {
    const at = path.join(base, letter.repeat(Math.max(1, bytes - Buffer.byteLength(base) - 1)));
    fs.mkdirSync(at);
    return at;
  };
  try {
    for (const tmp of [folder("s", 40), folder("l", 100)]) {
      for (let i = 1; i <= 2; i++) {
        const child = spawn(process.execPath, [CLI, `${origin}/missing`, "--out", path.join(tmp, "kit")], { env: { ...process.env, TMPDIR: tmp }, stdio: ["ignore", "ignore", "pipe"] });
        let stderr = "";
        child.stderr.on("data", (chunk) => (stderr += chunk));
        const status = await new Promise((resolve) => child.on("close", resolve));
        assert.equal(status, 1, stderr);
        assert.match(stderr, /answered with an error, HTTP 404 Not Found/);
        assert.deepEqual(fs.readdirSync(tmp), [], `run ${i} in ${tmp}`);
      }
    }
  } finally {
    server.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("a kit made twice of one page whose style sheets and font files answer in the opposite order is the same byte for byte, but for the moment it was made: two sheets, two files of one weight in one family, and a file that hides its name under a CSS name in each sheet", { skip: noBrowser }, async (t) => {
  const routes = {
    "/": {
      type: "text/html",
      body: `<!doctype html><html><head><meta charset="utf-8"><title>Acme</title>
        <link rel="stylesheet" href="/css/a.css">
        <link rel="stylesheet" href="/css/b.css">
        <style>
          h1 { font-family: "Brand Text", sans-serif; }
          p { font-family: "Acme Sans", sans-serif; }
          button { font-family: "Brand Body", sans-serif; }
        </style></head>
        <body>
          <h1>Plan and launch</h1>
          <p>Zażółć gęślą jaźń: every part of the work stays where the team can see it, from the first sketch to the release notes.</p>
          <button>Start free</button>
        </body></html>`,
    },
    "/css/a.css": {
      type: "text/css",
      body: `@font-face { font-family: "Acme Sans"; src: url("/fonts/acme-latin.ttf") format("truetype"); unicode-range: U+0000-00FF; }
        @font-face { font-family: "Brand Body"; src: url("/fonts/brand.ttf") format("truetype"); }`,
    },
    "/css/b.css": {
      type: "text/css",
      body: `@font-face { font-family: "Acme Sans"; src: url("/fonts/acme-ext.ttf") format("truetype"); unicode-range: U+0100-024F; }
        @font-face { font-family: "Brand Text"; src: url("/fonts/brand.ttf") format("truetype"); }`,
    },
    // The latin and latin-ext parts of one weight, and a file whose name is
    // a stand-in, declared as Brand Body in one sheet and Brand Text in the
    // other.
    "/fonts/acme-latin.ttf": { type: "font/ttf", body: interAs({ names: { 1: "Acme Sans", 5: "Version 1.0 latin" } }) },
    "/fonts/acme-ext.ttf": { type: "font/ttf", body: interAs({ names: { 1: "Acme Sans", 5: "Version 1.0 latin-ext" } }) },
    "/fonts/brand.ttf": { type: "font/ttf", body: interAs({ names: { 1: "Webfont for web use only", 6: "Webfont" } }) },
  };
  // Of each pair, the second's answer is held back until the first's has
  // gone out, and the pairs are turned for the second kit. went: the
  // addresses whose answers went out, in that order. A hold that lasts 20
  // s lets the answer go, so that a browser that waits for the held one
  // first ends the test with the order it saw, not with the run's time.
  let pairs = [
    ["/css/a.css", "/css/b.css"],
    ["/fonts/acme-latin.ttf", "/fonts/acme-ext.ttf"],
  ];
  let went = [];
  let gone = new Map();
  const goneOut = (at) => {
    if (!gone.has(at)) {
      let resolve;
      const promise = new Promise((done) => (resolve = done));
      gone.set(at, { promise, resolve });
    }
    return gone.get(at);
  };
  const server = http.createServer(async (req, res) => {
    const at = req.url.split("?")[0];
    const route = routes[at];
    if (!route) return void res.writeHead(404, { "content-type": "text/plain" }).end("not found");
    const pair = pairs.find(([, second]) => second === at);
    if (pair) {
      let timer;
      await Promise.race([goneOut(pair[0]).promise, new Promise((resolve) => (timer = setTimeout(resolve, 20_000)))]);
      clearTimeout(timer);
    }
    res.on("finish", () => {
      went.push(at);
      goneOut(at).resolve();
    });
    res.writeHead(200, { "content-type": route.type }).end(route.body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-twice-"));
  // The kit as written, its moment left out: the time in fonts.json and the
  // day in the first lines of FONTS.md and fonts.css.
  const kitOf = async (name) => {
    went = [];
    gone = new Map();
    const dir = path.join(parent, name);
    await makeFontKit(`${origin}/`, { dir, timeLimit: 60_000 });
    const read = (file) => fs.readFileSync(path.join(dir, file), "utf8");
    const day = / on \d{4}-\d{2}-\d{2} by easyfontkit /;
    return {
      went,
      json: read("fonts.json").replace(/"capturedAt": "[^"]*"/, '"capturedAt": ""'),
      md: read("FONTS.md").replace(day, " on (the day) by easyfontkit "),
      css: read("fonts.css").replace(day, " on (the day) by easyfontkit "),
      files: fs
        .readdirSync(path.join(dir, "files"))
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
        .map((file) => [file, crypto.createHash("sha1").update(fs.readFileSync(path.join(dir, "files", file))).digest("hex")]),
    };
  };
  try {
    const first = await kitOf("first");
    pairs = pairs.map(([a, b]) => [b, a]);
    const second = await kitOf("second");
    t.diagnostic(`the answers went out as ${first.went.join(", ")}, then as ${second.went.join(", ")}`);
    const before = (list, a, b) => list.includes(a) && list.includes(b) && list.indexOf(a) < list.indexOf(b);
    assert.ok(before(first.went, "/css/a.css", "/css/b.css") && before(first.went, "/fonts/acme-latin.ttf", "/fonts/acme-ext.ttf"), first.went.join(" "));
    assert.ok(before(second.went, "/css/b.css", "/css/a.css") && before(second.went, "/fonts/acme-ext.ttf", "/fonts/acme-latin.ttf"), second.went.join(" "));
    assert.equal(second.json, first.json);
    assert.equal(second.md, first.md);
    assert.equal(second.css, first.css);
    assert.deepEqual(second.files, first.files);
    // What the kit says: the stand-in file is named as the headings' stack
    // names it, the first role whose stack names one of its CSS names, and
    // of the two parts of Acme Sans the latin one has the plain name, by its
    // unicode-range.
    const kit = JSON.parse(first.json);
    assert.deepEqual([kit.roles.heading.family, kit.roles.button.family, kit.roles.body.family], ["Brand Text", "Brand Text", "Acme Sans"]);
    const acme = kit.families.find((f) => f.name === "Acme Sans");
    assert.deepEqual(
      acme.files.map((f) => [f.file, f.url.split("/").pop(), f.unicodeRange]),
      [
        ["files/acme-sans-400.ttf", "acme-latin.ttf", "U+0000-00FF"],
        ["files/acme-sans-400-2.ttf", "acme-ext.ttf", "U+0100-024F"],
      ],
    );
    assert.deepEqual(acme.cssNames, ["Acme Sans"]);
    assert.deepEqual(kit.families.find((f) => f.name === "Brand Text").cssNames, ["Brand Body", "Brand Text"]);
  } finally {
    server.closeAllConnections();
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// A server on 127.0.0.1 for routes as serve() takes them, which answers the
// second address of each pair begin() was given only once the first one's
// answer has gone out, or after 20 s, so that a browser that waits for the
// held one ends the test with the order it saw, not with the run's time.
// went: the addresses whose answers went out since begin(), in that order.
async function heldInPairs(routes) {
  let pairs = [];
  let went = [];
  let gone = new Map();
  const goneOut = (at) => {
    if (!gone.has(at)) {
      let resolve;
      const promise = new Promise((done) => (resolve = done));
      gone.set(at, { promise, resolve });
    }
    return gone.get(at);
  };
  const server = http.createServer(async (req, res) => {
    const at = req.url.split("?")[0];
    const route = routes[at];
    if (!route) return void res.writeHead(404, { "content-type": "text/plain" }).end("not found");
    const pair = pairs.find(([, second]) => second === at);
    if (pair) {
      let timer;
      await Promise.race([goneOut(pair[0]).promise, new Promise((resolve) => (timer = setTimeout(resolve, 20_000)))]);
      clearTimeout(timer);
    }
    res.on("finish", () => {
      went.push(at);
      goneOut(at).resolve();
    });
    res.writeHead(200, { "content-type": route.type || "text/html" }).end(route.body || "");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    begin(order) {
      pairs = order;
      went = [];
      gone = new Map();
    },
    get went() {
      return [...went];
    },
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}

// A kit made of a page and read back as written, its moment left out: the
// time in fonts.json and the day in the first lines of FONTS.md and
// fonts.css, with the names and digests of what files/ holds.
async function kitAsWritten(url, dir) {
  await makeFontKit(url, { dir, timeLimit: 60_000 });
  const read = (file) => fs.readFileSync(path.join(dir, file), "utf8");
  const day = / on \d{4}-\d{2}-\d{2} by easyfontkit /;
  const saved = path.join(dir, "files");
  return {
    json: read("fonts.json").replace(/"capturedAt": "[^"]*"/, '"capturedAt": ""'),
    md: read("FONTS.md").replace(day, " on (the day) by easyfontkit "),
    css: read("fonts.css").replace(day, " on (the day) by easyfontkit "),
    files: fs.existsSync(saved)
      ? fs
          .readdirSync(saved)
          .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
          .map((file) => [file, crypto.createHash("sha1").update(fs.readFileSync(path.join(saved, file))).digest("hex")])
      : [],
  };
}

const before = (list, a, b) => list.includes(a) && list.includes(b) && list.indexOf(a) < list.indexOf(b);

test("a kit made twice of one page that adopts the style sheets a script built as each one's answer comes is the same byte for byte, but for the moment it was made, whichever sheet answered first: a file declared under a name in each, which no role's stack names, takes the least of the names and its unicode-range, where it took those of the sheet that came first", { skip: noBrowser }, async () => {
  const server = await heldInPairs({
    "/": {
      body: `<!doctype html><html><head><meta charset="utf-8"><title>Acme</title>
        <script>
          for (const name of ["/css/a.css", "/css/b.css"]) {
            fetch(name).then((answer) => answer.text()).then((text) => {
              const sheet = new CSSStyleSheet();
              sheet.replaceSync(text);
              document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
            });
          }
        </script>
        <style>h1, p, button { font-family: Georgia, serif; } .x { font-family: "Brand A", sans-serif; } .y { font-family: "Brand B", sans-serif; }</style></head>
        <body><h1>Plan and launch</h1><p>Every part of the work stays where the team can see it.</p><button>Start free</button>
        <div class="x">Icons and a few words</div><div class="y">More words here</div></body></html>`,
    },
    "/css/a.css": { type: "text/css", body: '@font-face { font-family: "Brand A"; src: url(/fonts/brand.ttf) format("truetype"); unicode-range: U+0000-00FF; }' },
    "/css/b.css": { type: "text/css", body: '@font-face { font-family: "Brand B"; src: url(/fonts/brand.ttf) format("truetype"); unicode-range: U+0000-024F; }' },
    "/fonts/brand.ttf": { type: "font/ttf", body: interAs({ names: { 1: "Webfont for web use only", 6: "Webfont" } }) },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-adopted-"));
  try {
    server.begin([["/css/a.css", "/css/b.css"]]);
    const first = await kitAsWritten(`${server.origin}/`, path.join(parent, "first"));
    const firstWent = server.went;
    server.begin([["/css/b.css", "/css/a.css"]]);
    const second = await kitAsWritten(`${server.origin}/`, path.join(parent, "second"));
    const secondWent = server.went;
    assert.ok(before(firstWent, "/css/a.css", "/css/b.css"), firstWent.join(" "));
    assert.ok(before(secondWent, "/css/b.css", "/css/a.css"), secondWent.join(" "));
    assert.equal(second.json, first.json);
    assert.equal(second.md, first.md);
    assert.equal(second.css, first.css);
    assert.deepEqual(second.files, first.files);
    // The CSS object model writes U+0000-00FF as U+0-FF.
    const brand = JSON.parse(first.json).families.find((family) => family.files && family.files.length);
    assert.deepEqual([brand.name, brand.cssNames, brand.files.map((file) => [file.file, file.unicodeRange])], ["Brand A", ["Brand A", "Brand B"], [["files/brand-a-400.ttf", "U+0-FF"]]]);
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a heading whose stack names first a family whose file has Greek capitals only, two files that hide their names behind one stand-in, is said to be set in the family whose file the browser drew its Latin text with, whichever file answered first, where it was said to be set in the first of the stack", { skip: noBrowser }, async () => {
  const { cmap12 } = require("./helpers");
  const standIn = { 1: "Webfont for web use only", 6: "Webfont" };
  const server = await heldInPairs({
    "/": {
      body: `<!doctype html><html><head><meta charset="utf-8"><title>Acme</title>
        <link rel="stylesheet" href="/css/fonts.css">
        <style>h1 { font-family: "Brand Display", "Brand Text", sans-serif; font-weight: 400; } p { font-family: "Brand Text", sans-serif; } button { font-family: Georgia, serif; }</style></head>
        <body><h1>Plan and launch</h1><p>Every part of the work stays where the team can see it.</p><button>Start free</button></body></html>`,
    },
    "/css/fonts.css": {
      type: "text/css",
      body: `@font-face { font-family: "Brand Display"; src: url(/fonts/display.ttf) format("truetype"); }
        @font-face { font-family: "Brand Text"; src: url(/fonts/text.ttf) format("truetype"); }`,
    },
    // Α to Ω and nothing else, and the whole of the Latin part of Inter.
    "/fonts/display.ttf": { type: "font/ttf", body: interAs({ names: standIn, cmap: cmap12(25, (i) => 0x391 + i) }) },
    "/fonts/text.ttf": { type: "font/ttf", body: interAs({ names: standIn }) },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-glyphs-"));
  try {
    const kits = [];
    for (const order of [[["/fonts/display.ttf", "/fonts/text.ttf"]], [["/fonts/text.ttf", "/fonts/display.ttf"]]]) {
      server.begin(order);
      const kit = await kitAsWritten(`${server.origin}/`, path.join(parent, `kit-${kits.length}`));
      kits.push({ kit, went: server.went });
    }
    assert.ok(before(kits[0].went, "/fonts/display.ttf", "/fonts/text.ttf"), kits[0].went.join(" "));
    assert.ok(before(kits[1].went, "/fonts/text.ttf", "/fonts/display.ttf"), kits[1].went.join(" "));
    assert.equal(kits[1].kit.json, kits[0].kit.json);
    assert.equal(kits[1].kit.md, kits[0].kit.md);
    const { roles, families } = JSON.parse(kits[0].kit.json);
    assert.deepEqual([roles.heading.family, roles.body.family], ["Brand Text", "Brand Text"]);
    assert.deepEqual(
      families.filter((family) => family.files && family.files.length).map((family) => [family.name, family.roles, family.files.map((file) => file.url.split("/").pop())]),
      [
        ["Brand Text", ["heading", "body"], ["text.ttf"]],
        ["Brand Display", [], ["display.ttf"]],
      ],
    );
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a kit made twice of one page that gives two fonts of one family and weight as blob: addresses it made is the same byte for byte, but for the moment it was made, though the browser draws new ids for those addresses in every run: each file is known by the page's origin and its digest, takes the unicode-range its face gives, and is served from the site itself, where its address with its id was written and it was said to be served from a data URL", { skip: noBrowser }, async () => {
  const latin = interAs({ names: { 1: "Brand Blob", 5: "Version 1.0 latin" } });
  const ext = interAs({ names: { 1: "Brand Blob", 5: "Version 1.0 latin-ext" } });
  const server = await heldInPairs({
    "/": {
      body: `<!doctype html><html><head><meta charset="utf-8"><title>Acme</title>
        <script>
          for (const [name, unicodeRange] of [["/raw/latin.bin", "U+0000-00FF"], ["/raw/ext.bin", "U+0100-024F"]]) {
            fetch(name).then((answer) => answer.blob()).then((bytes) => {
              const face = new FontFace("Brand Blob", "url(" + URL.createObjectURL(new Blob([bytes], { type: "font/ttf" })) + ")", { unicodeRange });
              document.fonts.add(face);
              return face.load();
            });
          }
        </script>
        <style>h1, p, button { font-family: "Brand Blob", sans-serif; }</style></head>
        <body><h1>Plan and launch</h1><p>Zażółć gęślą jaźń: every part of the work stays where the team can see it.</p><button>Start free</button></body></html>`,
    },
    "/raw/latin.bin": { type: "application/octet-stream", body: latin },
    "/raw/ext.bin": { type: "application/octet-stream", body: ext },
  });
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-blob-"));
  try {
    server.begin([["/raw/latin.bin", "/raw/ext.bin"]]);
    const first = await kitAsWritten(`${server.origin}/`, path.join(parent, "first"));
    server.begin([["/raw/ext.bin", "/raw/latin.bin"]]);
    const second = await kitAsWritten(`${server.origin}/`, path.join(parent, "second"));
    assert.equal(second.json, first.json);
    assert.equal(second.md, first.md);
    assert.equal(second.css, first.css);
    assert.deepEqual(second.files, first.files);
    const sha = (buffer) => crypto.createHash("sha1").update(buffer).digest("hex");
    const [family] = JSON.parse(first.json).families.filter((one) => one.files && one.files.length);
    assert.deepEqual(
      [family.name, family.source, family.host, family.files.map((file) => [file.file, file.url])],
      [
        "Brand Blob",
        "self-hosted",
        "127.0.0.1",
        [
          ["files/brand-blob-400.ttf", `blob:${server.origin}/sha1,${sha(latin)}`],
          ["files/brand-blob-400-2.ttf", `blob:${server.origin}/sha1,${sha(ext)}`],
        ],
      ],
    );
    assert.ok(family.files.every((file) => file.unicodeRange) && family.files[0].unicodeRange !== family.files[1].unicodeRange, JSON.stringify(family.files.map((file) => file.unicodeRange)));
    assert.match(first.md, /- Served from: the site itself \(127\.0\.0\.1\)/);
    assert.doesNotMatch(first.md, /data URL/);
  } finally {
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});
