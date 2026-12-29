"use strict";

// That the kit's main script loads, and its build() judges a call, with no
// act on anything outside the call: makersmcp and MakersMCP-Api load the
// script as a module, not as main, and judge each call with its readObject
// and build before any job. test/fixtures/pure.js watches every way out of
// the process; the first tests hold that it sees each of them, with small
// kits of its own made here, and the last holds the kit to it.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { spawnSync } = require("node:child_process");
const { readArgv, readObject, build } = require("../skills/easyfontkit/scripts/easyfontkit");

const CLI = path.resolve(__dirname, "../skills/easyfontkit/scripts/easyfontkit.js");
const PURE = path.join(__dirname, "fixtures", "pure.js");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-pure-"));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

// The fixture's report on `script` over `corpus`, run in a process of its
// own, with the flags `node` where a test gives any; its stderr is part of
// it.
function purity(script, corpus, node = []) {
  const file = path.join(dir, `${path.basename(script)}.corpus.json`);
  fs.writeFileSync(file, JSON.stringify(corpus));
  const run = spawnSync(process.execPath, [...node, PURE, script, file], { encoding: "utf8", timeout: 120000 });
  assert.equal(run.status, 0, run.stderr);
  return { ...JSON.parse(run.stdout), stderr: run.stderr };
}

// A kit of the fixture's own in a folder of its own, beside a JSON file and
// a module to load: `top` runs as it loads, and its build runs the act its
// call names.
function kitWith(name, top, acts = []) {
  const folder = path.join(dir, `kit-${name}`);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "data.json"), "{}");
  fs.writeFileSync(path.join(folder, "data.mjs"), "export default 1;\n");
  const script = path.join(folder, "kit.js");
  fs.writeFileSync(
    script,
    `"use strict";
const fs = require("node:fs");
const os = require("node:os");
const net = require("node:net");
const dns = require("node:dns");
const tty = require("node:tty");
const v8 = require("node:v8");
const path = require("node:path");
const crypto = require("node:crypto");
const child_process = require("node:child_process");
const worker_threads = require("node:worker_threads");
${top}
const ACTS = [${acts.map((code) => `() => ${code}`).join(",\n")}];
module.exports = {
  readObject: (object) => object,
  readArgv: (argv) => ({ act: Number(argv[0]) }),
  build: (record) => (record.act === undefined ? { pure: true } : ACTS[record.act]()),
};
`,
  );
  return script;
}

// Each act of a build, as the fixture names it, beside the code that makes
// it.
const BUILD_ACTS = [
  ["os.tmpdir()", /^build: os\.tmpdir\(\)$/],
  ["os.homedir()", /^build: os\.homedir\(\)$/],
  ["os.userInfo()", /^build: os\.userInfo\(\)$/],
  ['fetch("http://127.0.0.1:9/")', /^build: globalThis\.fetch\(http:\/\/127\.0\.0\.1:9\/\)$/],
  ['globalThis[Symbol.for("undici.globalDispatcher.1")].dispatch({ origin: "http://127.0.0.1:9", path: "/", method: "GET" }, {})', /^build: undici\.dispatch\(\)$/],
  ['require("./data.json")', /^build: module\._load\(\.\/data\.json\)$/],
  ['require("node:path")', /^build: module\._load\(node:path\)$/],
  // By the loader's own function in Node 22, by its hooks in Node 24.
  ['require.resolve("./data.json")', /^build: module(\._resolveFilename| resolved)\(\.\/data\.json\)$/],
  ['process.getBuiltinModule("node:fs")', /^build: process\.getBuiltinModule\(node:fs\)$/],
  ['import("./data.mjs")', /^build: module resolved\(\.\/data\.mjs\)$/],
  ["process.env.HOME", /^build: process\.env\.HOME read$/],
  ['"HOME" in process.env', /^build: process\.env\.HOME asked$/],
  ["Object.keys(process.env)", /^build: process\.env listed$/],
  ['(process.env.MUSICFIT_PURE = "1")', /^build: process\.env\.MUSICFIT_PURE set$/],
  ['child_process.execFileSync("true")', /^build: child_process\.execFileSync\(true\)$/],
  ['new worker_threads.Worker("0", { eval: true })', /^build: new worker_threads\.Worker\(0\)$/],
  ['net.connect(9, "127.0.0.1")', /^build: net\.connect\(9\)$/],
  ["fs.readFileSync(__filename)", /^build: fs\.readFileSync\(\//],
  ["fs.promises.readFile(__filename)", /^build: fs\/promises\.readFile\(\//],
  ['dns.lookup("localhost", () => {})', /^build: dns\.lookup\(localhost\)$/],
  ["tty.isatty(1)", /^build: tty\.isatty\(1\)$/],
  ["v8.getHeapStatistics()", /^build: v8\.getHeapStatistics\(\)$/],
  ['process.stdout.write("x")', /^build: process\.stdout\.write$/],
  // Node's console takes back any throw of the stream it writes to, so the
  // act shows and the call goes on.
  ['console.error("x")', /^build: process\.stderr\.write$/, "goes on"],
  ["setTimeout(() => {}, 1)", /^build: \w+\.setTimeout\(\)$/],
  ["queueMicrotask(() => {})", /^build: globalThis\.queueMicrotask\(\)$/],
  ["process.nextTick(() => {})", /^build: process\.nextTick\(\)$/],
  ['process.on("exit", () => {})', /^build: process\.on\(exit\)$/],
  ['process.emit("exit")', /^build: process\.emit\(exit\)$/],
  ["process.cwd()", /^build: process\.cwd\(\)$/],
  ['path.resolve("x")', /^build: process\.cwd\(\)$/],
  ['process.chdir("/")', /^build: process\.chdir\(\/\)$/],
  ["process.umask()", /^build: process\.umask\(\)$/],
  ['process.binding("util")', /^build: process\.binding\(util\)$/],
  ['process.emitWarning("x")', /^build: process\.emitWarning\(x\)$/],
  ["process.report.getReport()", /^build: process\.report\.getReport\(\)$/],
  ["process.memoryUsage()", /^build: process\.memoryUsage\(\)$/],
  ["process.exit(0)", /^build: process\.exit\(0\)$/],
  ["process.kill(1, 0)", /^build: process\.kill\(1\)$/],
  ["process.pid", /^build: process\.pid read$/],
  ["process.argv", /^build: process\.argv read$/],
  ["process.hrtime.bigint()", /^build: process\.hrtime\.bigint\(\)$/],
  ["Date.now()", /^build: Date\.now\(\)$/],
  ["new Date()", /^build: new Date\(\)$/],
  ["Date()", /^build: Date\(\)$/],
  ["new Date(2026, 0, 1)", /^build: new Date\(2026\)$/],
  ["new Date(0).getHours()", /^build: Date\.prototype\.getHours\(\)$/],
  ["performance.now()", /^build: performance\.now\(\)$/],
  ["Math.random()", /^build: Math\.random\(\)$/],
  ["crypto.randomBytes(4)", /^build: crypto\.randomBytes\(4\)$/],
  ["crypto.randomUUID()", /^build: crypto\.randomUUID\(\)$/],
  ["globalThis.crypto.getRandomValues(new Uint8Array(4))", /^build: crypto(\.webcrypto)?\.getRandomValues\(\)$/],
  ['"a".localeCompare("b")', /^build: String\.prototype\.localeCompare\(b\)$/],
  ["(1234.5).toLocaleString()", /^build: Number\.prototype\.toLocaleString\(\)$/],
  ["new Intl.DateTimeFormat()", /^build: new Intl\.DateTimeFormat\(\)$/],
  ["navigator.hardwareConcurrency", /^build: navigator\.hardwareConcurrency read$/],
  ["navigator.language", /^build: navigator\.language read$/],
  // Classes Node gives through a getter, and the old names of crypto's
  // random bytes.
  ["new fs.ReadStream(__filename)", /^build: new fs\.ReadStream\(\//],
  ['new fs.WriteStream("/dev/null")', /^build: new fs\.WriteStream\(\/dev\/null\)$/],
  ['new net.Socket().connect(9, "127.0.0.1")', /^build: new net\.Socket\(\)$/],
  ["new dns.Resolver()", /^build: new dns\.Resolver\(\)$/],
  // The old names give the very function of randomBytes.
  ["crypto.pseudoRandomBytes(4)", /^build: crypto\.(pseudoRandomBytes|randomBytes)\(4\)$/],
  ["crypto.prng(4)", /^build: crypto\.(prng|randomBytes)\(4\)$/],
  ["module.constructor._stat(__filename)", /^build: module\._stat\(\//],
  // An act the build leaves queued, which runs once it has returned.
  ["void Promise.resolve().then(() => os.hostname())", /^build: os\.hostname\(\)$/, "goes on"],
];

test("the purity fixture finds each act a build makes, through its own module or through Node's code, the environment, the clock, the machine's time zone and language, randomness and a module loaded, and stubs each to throw, so the call ends otherwise", () => {
  const script = kitWith("build", "", BUILD_ACTS.map(([code]) => code));
  const report = purity(script, BUILD_ACTS.map((each, at) => ({ argv: [String(at)] })));
  assert.equal(report.loadError, undefined);
  assert.deepEqual([report.load.acts, report.load.changed], [[], []]);
  for (const [at, [code, found, goesOn]] of BUILD_ACTS.entries()) {
    assert.ok(report.build.acts.some((each) => found.test(each)), `${code}: ${found} in ${JSON.stringify(report.build.acts)}`);
    if (!goesOn) assert.match(report.build.outcomes[at].refused || "", /^PURE STUB /, code);
  }
});

test("the purity fixture finds what a load changes or does: a global by its name or by a symbol, a property of a built-in prototype, Error's stack settings, the process's title, exit code, folder, umask, environment, listeners and handles, a module's function and a loader's extension, and an act of the load", () => {
  const top = `globalThis[Symbol("leak")] = 1;
globalThis.leak = 1;
Array.prototype.leak = function () {};
Object.defineProperty(Object.prototype, "leak", { value: 1, configurable: true });
Error.stackTraceLimit = 50;
process.title = "musicfit-pure";
process.exitCode = 3;
process.umask(0o077);
process.chdir(__dirname);
process.env.MUSICFIT_PURE = "1";
process.on("exit", () => {});
void process.stdin;
net.createServer().listen(0, "127.0.0.1");
require("node:timers").setTimeout(() => {}, 1000000);
Object.prototype.polluted = 1;
JSON.parse = (text) => text;
void Promise.resolve().then(() => os.hostname());
fs.readFileSync = function readFileSync() {};
require.extensions[".leak"] = function () {};
os.tmpdir();
void process.env.HOME;
Error.prepareStackTrace = (error, frames) => String(frames.length);`;
  const report = purity(kitWith("load", top), [{ object: {} }]);
  assert.equal(report.loadError, undefined);
  for (const changed of ["globalThis.Symbol(leak)", "globalThis.leak", "Array.prototype.leak", "Object.prototype.leak", "Object.prototype.polluted", "JSON.parse", "Error.stackTraceLimit", "Error.prepareStackTrace", "process.title", "process.exitCode", "process.cwd()", "process.umask()", "process.env", "listeners", "module fs.readFileSync", "Module._extensions..leak"]) {
    assert.ok(report.load.changed.includes(changed), `${changed} in ${JSON.stringify(report.load.changed)}`);
  }
  for (const act of [/^load: process\.umask\(63\)$/, /^load: process\.chdir\(\//, /^load: process\.env\.MUSICFIT_PURE set$/, /^load: process\.on\(exit\)$/, /^load: os\.tmpdir\(\)$/, /^load: process\.env\.HOME read$/, /^load: timers\.setTimeout\(\)$/, /^load: os\.hostname\(\)$/, /^load: new net\.Socket\(\)$/, /^load: net\.createServer\(\)$/]) {
    assert.ok(report.load.acts.some((each) => act.test(each)), `${act} in ${JSON.stringify(report.load.acts)}`);
  }
  // The server and the timer stay open; stdin's pipe may show as well.
  assert.match(report.load.changed.find((each) => each.startsWith("handles opened: ")) || "", /^handles opened: (PipeWrap, )?TCPServerWrap, Timeout$/);
  assert.match(report.stderr, /^pure\.js: the kit left [23] handles open \((PipeWrap, )?TCPServerWrap, Timeout\), so the fixture ends the process itself\n$/);
});

test("the purity fixture's own look at a property Node warns of, as fs.F_OK in Node 24, is no act of the load, and the script's look at one is", () => {
  // A property of os that warns in every version of Node.
  const old = path.join(dir, "old.js");
  fs.writeFileSync(
    old,
    `Object.defineProperty(require("node:os"), "OLD", {
  configurable: true,
  enumerable: true,
  get() {
    process.emitWarning("os.OLD is deprecated", "DeprecationWarning", "DEP_OLD");
    return 1;
  },
});
`,
  );
  const unread = purity(kitWith("old-unread", ""), [{ object: {} }], ["--require", old]);
  assert.deepEqual([unread.loadError, unread.load.acts, unread.load.changed, unread.build.acts, unread.stderr], [undefined, [], [], [], ""]);
  const read = purity(kitWith("old-read", "void os.OLD;"), [{ object: {} }], ["--require", old]);
  assert.equal(read.load.acts[0], "load: process.emitWarning(os.OLD is deprecated)");
});

test("the purity fixture ends on its own, with a clear word, where a kit leaves a handle open and a build waits on something outside the call, rather than wait for its caller's timeout", () => {
  const script = kitWith("waits", "setInterval(() => {}, 1000);", ["new Promise(() => {})", "Promise.resolve(1)"]);
  const report = purity(script, [{ argv: ["0"] }, { argv: ["1"] }]);
  assert.deepEqual(report.build.outcomes, [{ unsettled: true }, { taken: "1" }]);
  assert.deepEqual(report.build.acts, ["build: a promise not settled once the build's own work was done"]);
  assert.deepEqual([report.load.acts, report.load.changed], [["load: timers.setInterval()"], ["handles opened: Timeout"]]);
  assert.equal(report.stderr, "pure.js: the kit left a handle open (Timeout), so the fixture ends the process itself\n");
});

test("the fixture's report comes whole, however long it is", () => {
  const long = purity(kitWith("long", "", ['"x".repeat(600000)']), [{ argv: ["0"] }]);
  assert.equal(long.build.outcomes[0].taken.length, 600002);
});

test("the purity fixture outlives a load that ends the process, and says so, and finds nothing in a kit with no act", () => {
  const ends = purity(kitWith("ends", "process.exit(0);"), [{ object: {} }]);
  assert.match(ends.loadError, /^PURE STUB process\.exit\(0\)$/);
  assert.deepEqual(ends.load.acts, ["load: process.exit(0)"]);
  const clean = purity(kitWith("clean", "const leak = new Date(0).getTime() + Date.UTC(2026, 0, 1) + Number(\"1.5\");"), [{ object: {} }, { object: { a: 1 } }]);
  assert.deepEqual([clean.loadError, clean.load, clean.build.acts, clean.build.changed, clean.stderr], [undefined, { acts: [], changed: [] }, [], [], ""]);
  assert.deepEqual(clean.build.outcomes, [{ taken: '{"pure":true}' }, { taken: '{"pure":true}' }]);
});

// Parameters and command lines that take each way through readObject,
// readArgv and build: makersmcp's lines, the survey's corpus, every member
// and each kind of value, every refusal before any work, every form of the
// address the run refuses, the folder by default at its bound and the
// verify's cases.
const JOB = "/srv/jobs/easyfontkit-example.com";
const CORPUS = [
  { object: { url: "https://example.com", out: JOB } },
  { object: { url: "https://example.com", "no-files": true, out: JOB } },
  { object: { url: "https://example.com", timeout: 30, out: JOB } },
  { object: { url: "https://acme.com", out: JOB } },
  { object: { url: "http://127.0.0.1:8080/", out: JOB } },
  { object: { url: "https://:80", out: JOB } },
  { object: { url: "https://%00.com/", out: JOB } },
  { object: { url: "acme.com", out: "fonts/acme", timeout: "240", "no-files": false, json: true } },
  { object: { url: "acme.com", timeout: 600 } },
  { object: { url: "acme.com", timeout: "0x40" } },
  { object: { url: "" } },
  { object: { url: " \t" } },
  { object: { url: "ftp://acme.example/" } },
  { object: { url: "javascript:alert(1)" } },
  { object: { url: "acme .com" } },
  { object: {} },
  { object: { url: "acme.com", timeout: 5 } },
  { object: { url: "acme.com", timeout: "abc" } },
  { object: { url: "acme.com", out: "" } },
  { object: { url: "a".repeat(8193) } },
  { object: { url: "acme.com", out: "o".repeat(4097) } },
  { object: { url: "acme.com", wat: 1 } },
  { object: { "--out": "x" } },
  { object: { help: true } },
  { object: { version: false } },
  { object: { url: 5 } },
  { object: { url: ["acme.com"] } },
  { object: { url: "acme.com", json: "yes" } },
  { object: { url: "acme.com", timeout: true } },
  { object: { url: "acme.com", out: null } },
  { object: { url: "acme\u0000.com" } },
  { object: { url: "a".repeat(243) } },
  { object: { url: "a".repeat(244) } },
  { object: { url: "a".repeat(244), out: "fonts/a" } },
  { object: { url: `www.${"b".repeat(244)}` } },
  { object: { url: "\u00e9".repeat(237) } },
  { argv: ["acme.com"] },
  { argv: ["acme.com", "--out", "fonts/acme", "--timeout=240", "--no-files", "--json"] },
  { argv: ["--help"] },
  { argv: ["-v"] },
  { argv: ["ftp://acme.example/", "-h"] },
  { argv: ["https://:80"] },
  { argv: ["https://%00.com/"] },
  { argv: [""] },
  { argv: [] },
  { argv: ["a.example", "b.example"] },
  { argv: ["acme.com", "--wat"] },
  { argv: ["acme.com", "--out"] },
  { argv: ["acme.com", "--timeout", "-60"] },
  { argv: ["acme.com", "--out="] },
  { argv: ["acme.com", "--", "x"] },
  { argv: ["\u00e9".repeat(238)] },
  { argv: ["\u00e9".repeat(238), "--out", "fonts/e"] },
  // The verify's host of 300 letters, given with no folder and with one.
  { object: { url: "a".repeat(300) } },
  { argv: ["a".repeat(300)] },
  { object: { url: "a".repeat(300), out: "fonts/a" } },
  // An --out with a name past 255 characters, and one of 255 bytes.
  { object: { url: "acme.com", out: `fonts/${"\u{1f600}".repeat(128)}` } },
  { argv: ["acme.com", "--out", "o".repeat(256)] },
  { argv: ["acme.com", "--out", `${"\u00e9".repeat(127)}a`] },
  // One with a character Windows takes in no name.
  { object: { url: "acme.com", out: "fonts/a:b" } },
  // An --out at the most easyfontkit takes, 3787 bytes, and past it.
  { object: { url: "acme.com", out: `${"o".repeat(255)}/`.repeat(14) + "p".repeat(203) } },
  { argv: ["acme.com", "--out", `${"o".repeat(255)}/`.repeat(14) + "p".repeat(204)] },
];

test("easyfontkit's build stays pure: easyfontkit.js loaded in a process of its own, not as main, does no act and changes nothing, and its build over a corpus of calls, through both readers, does no act, with each way out stubbed to throw, and ends each call as it does here", () => {
  const report = purity(CLI, CORPUS);
  assert.equal(report.loadError, undefined);
  assert.deepEqual(report.exports.filter((name) => ["readArgv", "readObject", "build"].includes(name)).sort(), ["build", "readArgv", "readObject"]);
  assert.deepEqual([report.load, report.build.acts, report.build.changed, report.stderr], [{ acts: [], changed: [] }, [], [], ""]);
  // Each call ends there as here, where nothing is stubbed.
  const here = CORPUS.map(({ object, argv }) => {
    try {
      return { taken: JSON.stringify(build(object !== undefined ? readObject(object) : readArgv(argv))) };
    } catch (err) {
      return { refused: err.message };
    }
  });
  assert.deepEqual(report.build.outcomes, here);
  const refused = here.filter((outcome) => outcome.refused !== undefined).length;
  assert.ok(refused > 20 && here.length - refused > 15, `${refused} refused of ${here.length}`);
  // The survey's two, refused there in the run's words.
  const at = (url) => report.build.outcomes[CORPUS.findIndex(({ object }) => object && object.url === url)];
  assert.deepEqual(at("https://:80"), { refused: "Not a web address: https://:80" });
  assert.deepEqual(at("https://%00.com/"), { refused: "Not a web address: https://%00.com/" });
});
