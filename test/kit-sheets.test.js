"use strict";

// The kit end to end in a real headless browser (skipped when none is
// installed), against pages served from this process: a page whose process
// crashes, a run stopped or killed while it reads the page, and a page whose
// style sheet never comes or is lost as its connection is closed under the
// browser.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const test = require("node:test");
const { makeFontKit, normalizeUrl } = require("../skills/easyfontkit/scripts/lib/kit");
const { findChrome } = require("../skills/easyfontkit/scripts/lib/chrome");
const { CLI, serve, snapshot, earlierKitIn, sleep, onTheWeb, closingServer, PLAIN_RULES } = require("./kit-helpers");

// The folders made here are the temp folders of runs, and one the group may write
// in, as Ubuntu's own umask of 002 makes it, has the browser's profile lie in a
// folder of its own inside it (chrome.js), not where the tests look for it.
process.umask(0o022);

const noBrowser = !findChrome() && "no Chrome, Chromium, Edge or Brave installed";
const noSignals = process.platform === "win32" && "no POSIX signals or shell scripts on Windows";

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
    // two calls, the process kept going as the browser's pipe keeps it. It
    // says on descriptor 3 that the browser is being closed or, held, that
    // the page has crashed.
    const stub = path.join(parent, "stub.js");
    fs.writeFileSync(
      stub,
      `const chrome = require(${JSON.stringify(path.resolve(__dirname, "../skills/easyfontkit/scripts/lib/chrome.js"))});
const tell = () => require("fs").writeSync(3, "now");
chrome.launch = async () => ({ name: "chrome", sandboxed: false, close: () => (process.env.HELD || tell(), new Promise((resolve) => setTimeout(resolve, 3000))) });
chrome.openPage = async () => {
  const crashing = new Promise((resolve) => setTimeout(() => resolve(Object.assign(new Error("The browser's page crashed."), { crashed: true })), 100));
  if (process.env.HELD) crashing.then(() => setImmediate(tell));
  return { crashing, crashed: null, lost: null, on() {}, onFrame() {}, close() {}, send: () => (process.env.HELD ? new Promise(() => setInterval(() => {}, 1000)) : crashing.then((err) => Promise.reject(err))) };
};
`,
    );
    const said = "easyfontkit: The browser's page crashed while http://127.0.0.1:9/ was read, so no kit was made. A page can crash when it runs out of memory, as one that loads very large files on a machine or in a job held to a memory limit, or one whose own scripts use more than the browser gives a page, or when it holds more than the browser can handle.\n";
    // Stopped by SIGTERM once the stand-in says so, however long the process
    // took to get there, or, with stop false, left to end by itself. The user
    // name and the password of the address are in none of its words.
    const stopped = (env, stop = true) =>
      new Promise((resolve) => {
        const child = spawn(process.execPath, ["-r", stub, CLI, "http://ann:s3cret@127.0.0.1:9/", "--out", path.join(parent, "kit")], { env: { ...process.env, ...env }, stdio: ["ignore", "ignore", "pipe", "pipe"] });
        let stderr = "";
        child.stderr.on("data", (chunk) => (stderr += chunk));
        child.stdio[3].on("data", () => stop && child.kill("SIGTERM"));
        child.on("close", (status, signal) => resolve({ status, signal, stderr }));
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

test("a run stopped while it reads the page, by a stop or by Ctrl-\\ sent to its process group, leaves the earlier kit as it was, ends its browser with its crash handler, leaves no crash report and ends by the signal, or after Ctrl-\\ with its code", { skip: noBrowser || noSignals || (spawnSync("ps", ["-A", "-o", "args="]).status !== 0 && "no ps here that lists the processes") }, async () => {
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
      // Not by SIGQUIT itself, which would write a core file.
      assert.deepEqual(end, signal === "SIGQUIT" ? { code: 128 + os.constants.signals.SIGQUIT, signal: null } : { code: null, signal });
      assert.ok(stderr.endsWith(`\neasyfontkit: stopped by ${signal}, so no kit was made. The earlier kit in ${dir} is as it was.\n`), stderr);
      assert.deepEqual(snapshot(dir), before, signal);
      // Nothing that names the profile, as the browser's processes do, or the
      // home, as a crash handler that keeps its reports there does.
      const left = () => spawnSync("ps", ["-A", "-o", "args="], { encoding: "utf8" }).stdout.split("\n").filter((line) => line.includes(mine[0]) || line.includes(home));
      for (let i = 0; i < 150 && left().length; i++) await sleep(20);
      assert.deepEqual(left(), [], signal);
      assert.deepEqual(fs.readdirSync(tmp), [], `no browser profile left after ${signal}`);
      // Chrome on macOS makes it in the system's own temp folder for the user,
      // also where TMPDIR names another, and the system empties that one.
      if (process.platform === "linux") assert.equal(fs.existsSync(socket), false, "no socket folder left");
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
// ends every connection in its handshake, so a sheet at an https address of
// it fails with net::ERR_CONNECTION_CLOSED, one of the five errors a
// connection closed under it gives (CLOSED_UNDER in chrome.js), as when an
// address of the machine changes after the page came. The other reads the
// sheet's request and ends the connection with no answer, which Chrome 155
// tells as net::ERR_EMPTY_RESPONSE, which is not one of them. Either way
// Chrome 155 drew the page in its default fonts, and 0.1.6 named those with
// no note.
test("a page that lost a style sheet while it was read, its connection closed under it, gets no kit and the run names the least such sheet by address with its error, whatever order the page asked for them in, and one that lost a sheet with another error gets its kit with a note that names it, where both named the browser's default fonts and said nothing", { skip: noBrowser, timeout: 120_000 }, async (t) => {
  const { at } = await closingServer(t);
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
  const [a, b] = ["a.css", "b.css"].map(at);
  onTheWeb(t, { "empty.test:80": empty.address().port });
  const unanswered = "http://empty.test/site.css";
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

// Pages whose headings are in Arial and whose body text is in Georgia by the
// rules of a style element, with what more the given head and body hold.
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
  // A sheet of another origin, which the page links without leave to read
  // its rules.
  const other = await serve({ "/far.css": css(`@import url("${at("far-child.css")}");`) });
  t.after(() => other.server.close());
  onTheWeb(t, { "far.test:80": other.port });
  const { server, origin } = await serve({
    "/print": plainPage(link(at("print.css"), ' media="print"')),
    "/alternate": plainPage(`<link rel="alternate stylesheet" title="Other" href="${at("alternate.css")}">`),
    "/narrow": plainPage(link(at("narrow.css"), ' media="(max-width: 1px)"')),
    "/preload": plainPage(`<link rel="preload" as="style" id="pp" href="${at("preload.css")}"><script>document.getElementById("pp").onload = function () { this.rel = "stylesheet"; };</script>`),
    "/capture": plainPage(`<script>document.addEventListener("load", (event) => { const link = event.target; if (link.rel === "preload" && link.as === "style") link.rel = "stylesheet"; }, true);</script><link rel="preload" as="style" href="${at("capture.css")}">`),
    "/importprint": plainPage(link("/parent-print.css")),
    "/parent-print.css": css(`@import url("${at("child-print.css")}") print;`),
    "/farprint": plainPage(link("http://far.test/far.css", ' media="print"')),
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
  onTheWeb(t, { "far.test:80": other.port });
  const { server, origin } = await serve({
    "/plain": plainPage(),
    "/coming": plainPage("", '<script>addEventListener("load", () => { const link = document.createElement("link"); link.rel = "stylesheet"; link.media = "print"; link.href = "/held.css"; document.head.append(link); });</script>'),
    "/held.css": { hold: true },
    "/policy": plainPage(`<meta http-equiv="Content-Security-Policy" content="style-src 'self' 'unsafe-inline'"><link rel="stylesheet" href="http://far.test/kept-out.css">`),
    "/cors": plainPage(`<link rel="stylesheet" crossorigin href="http://far.test/no-cors.css">`),
    "/orb": plainPage(`<link rel="stylesheet" href="http://far.test/plain.css">`),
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
  onTheWeb(t, { "empty.test:80": empty.address().port });
  const unanswered = "http://empty.test/late.css";
  const page = await lateSheetSite(t, unanswered, () => empty.got || 0);
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-latesheet-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const { kit } = await makeFontKit(page, { dir: path.join(parent, "kit") });
  assert.deepEqual(
    kit.notes.filter((note) => note.startsWith("The style sheet")),
    [`The style sheet ${unanswered} did not load while the page was read (net::ERR_EMPTY_RESPONSE): fonts it asks for may be missing from the kit.`],
  );
});
