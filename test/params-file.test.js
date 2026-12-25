"use strict";

// lib/params.js itself, which every kit of MakersMCP takes as it is but for
// KIT and HOW: how a --params-once file is removed only as it was read,
// whatever changes at its name or in it, on this disk and on an NTFS image;
// the rules of a file of parameters for the file opened; the bounds of a
// text before JSON.parse reads it; how the last words reach a reader that
// reads slowly, one that never reads and one that went away; and what the
// file says at its top that a kit gives it. Ported from reframekit 0.2.0's
// test/params.test.js (2367f18), a run that makes a kit of no fonts at once
// (fixtures/made.js) standing for its dry run, and easyfontkit's own files
// as the mistakes.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { spawn, spawnSync } = require("node:child_process");
const { cut } = require("../skills/easyfontkit/scripts/lib/params");
const { ownMs, plainPass } = require("./fixtures/plain-pass");

const CLI = path.resolve(__dirname, "../skills/easyfontkit/scripts/easyfontkit.js");
const PARAMS_JS = path.resolve(__dirname, "../skills/easyfontkit/scripts/lib/params.js");
// The kit's library, which a stand-in in the require cache takes the place of.
const KIT_LIB = path.resolve(__dirname, "../skills/easyfontkit/scripts/lib/kit.js");
// A stand-in for lib/kit.js whose run makes a kit of no fonts at once and
// ends with 0, and the preload that changes a --params-once file while the
// run reads it or removes it.
const MADE = path.join(__dirname, "fixtures", "made.js");
const SWAP = path.join(__dirname, "fixtures", "swap.js");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-params-file-"));
process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
// A browser that is not there, so no run here starts one.
const ENV = { ...process.env, CHROME_PATH: path.join(dir, "no-chrome") };
const HOW = 'give the parameters as one JSON object, like {"url": "acme.com", "out": "fonts/acme"}';
// The summary of the kit made.js makes, from the folder the run started in.
const MADE_SAID = /^Saved the fonts of acme\.example to \.\/easyfontkit-acme\.example\n/;

const first = (text) => String(text).split("\n")[0];
const write = (name, value) => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  return file;
};
// The kit, and the kit with made.js and the preloads after it.
const kit = (argv, options = {}) => spawnSync(process.execPath, [CLI, ...argv], { cwd: dir, encoding: "utf8", timeout: 120000, env: ENV, ...options });
const made = (argv, { preload = [], ...options } = {}) => spawnSync(process.execPath, ["--require", MADE, ...preload.flatMap((p) => ["--require", p]), CLI, ...argv], { cwd: dir, encoding: "utf8", timeout: 120000, env: ENV, ...options });
const params = (object, options = {}) => kit(["--params", "-"], { input: typeof object === "string" ? object : JSON.stringify(object), ...options });
const escapedRe = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
// A file of parameters as the kit's words name it: its path cut after 100
// characters, as lib/params.js cuts it, which a long TMPDIR makes a test's
// paths reach.
const asNamed = (file) => cut(file);
// A stand-in for lib/kit.js, written to `name`, whose run fails with
// `message`, as a page that leads to an address that long and fails would.
function failing(name, message) {
  const stub = path.join(dir, name);
  fs.writeFileSync(stub, `require.cache[${JSON.stringify(KIT_LIB)}] = { id: ${JSON.stringify(KIT_LIB)}, filename: ${JSON.stringify(KIT_LIB)}, loaded: true, children: [], exports: { stopRuns: () => [], makeFontKit: async () => { throw new Error(${JSON.stringify(message)}); } } };\n`);
  return stub;
}

// Runs the kit with its stdout read slowly: nothing is read until the run
// has said its refusal on stderr and half a second more, then a chunk every
// 20 ms, as a reader busy with other work takes it. Resolves { status,
// signal, stdout, stderr }.
function readSlowly(argv, preload = []) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [...preload.flatMap((p) => ["--require", p]), CLI, ...argv], { cwd: dir, env: ENV, stdio: ["ignore", "pipe", "pipe"] });
    const chunks = [];
    let stderr = "";
    let reading = false;
    child.stdout.pause();
    const read = () => {
      if (reading) return;
      reading = true;
      setTimeout(() => {
        child.stdout.on("data", (chunk) => {
          chunks.push(chunk);
          child.stdout.pause();
          setTimeout(() => child.stdout.resume(), 20);
        });
        child.stdout.resume();
      }, 500);
    };
    child.stderr.on("data", (d) => {
      stderr += d;
      if (stderr.includes("\n")) read();
    });
    child.on("exit", read);
    child.on("close", (status, signal) => resolve({ status, signal, stdout: Buffer.concat(chunks).toString("utf8"), stderr }));
  });
}

test("a failure of 500 KB asked for as JSON reaches a reader that reads stdout slowly whole, where an exit right after the write cut it at 64 KiB, and says the --params-once file was removed", async () => {
  const long = `https://acme.example/led-on/${"p".repeat(500 * 1024)} did not answer in 29 s`;
  const stub = failing("late-failure.js", long);
  const file = write("late-failure.json", { url: "acme.example", json: true });
  const r = await readSlowly(["--params-once", file], [stub]);
  assert.equal(r.status, 1, r.stderr.slice(0, 600));
  const { ok, error } = JSON.parse(r.stdout);
  assert.equal(ok, false);
  assert.ok(Buffer.byteLength(r.stdout) > 500000, `${Buffer.byteLength(r.stdout)} bytes`);
  assert.equal(error, `${long}, and ${asNamed(file)} was removed`);
  assert.equal(r.stderr, `easyfontkit: ${error}\n`);
  assert.ok(!fs.existsSync(file));
});

// A reader of stdin, a pipe that does not wait, in a process of its own: it
// prints a line once it runs, starts after the ms of its first argument,
// then takes 4 KiB each time the ms of its second have passed, and prints how
// much it took and the longest, in ms, that it took nothing.
const SLOW_READER = `
const fs = require("node:fs");
const [start, every] = process.argv.slice(1).map(Number);
const buf = Buffer.alloc(4096);
const pause = new Int32Array(new SharedArrayBuffer(4));
let got = 0;
let longest = 0;
let last = Date.now();
fs.writeSync(1, "reading\\n");
Atomics.wait(pause, 0, 0, start);
for (;;) {
  const asked = Date.now();
  let n;
  try {
    n = fs.readSync(0, buf, 0, buf.length, null);
  } catch (err) {
    if (err.code !== "EAGAIN") throw err;
    Atomics.wait(pause, 0, 0, every);
    continue;
  }
  if (!n) break;
  got += n;
  longest = Math.max(longest, Date.now() - last);
  last = asked;
  Atomics.wait(pause, 0, 0, every);
}
process.stdout.write(got + " " + longest);
`;

// A named pipe of its own, full, as a reader busy elsewhere leaves it.
let pipes = 0;
function fullPipe() {
  pipes += 1;
  const fifo = path.join(dir, `write-all-fifo-${pipes}`);
  assert.equal(spawnSync("mkfifo", [fifo]).status, 0);
  const { O_RDONLY, O_WRONLY, O_NONBLOCK } = fs.constants;
  const reader = fs.openSync(fifo, O_RDONLY | O_NONBLOCK);
  const writer = fs.openSync(fifo, O_WRONLY | O_NONBLOCK);
  let filled = 0;
  for (;;) {
    try {
      filled += fs.writeSync(writer, Buffer.alloc(4096, 0x2e));
    } catch (err) {
      if (err.code !== "EAGAIN") throw err;
      return { reader, writer, filled };
    }
  }
}

// What writeAll made of `text` and a full pipe whose reader takes 4 KiB every
// `every` ms.
async function slowly(writeAll, text, wait, every) {
  const { reader, writer, filled } = fullPipe();
  const child = spawn(process.execPath, ["-e", SLOW_READER, "100", String(every)], { stdio: [reader, "pipe", "inherit"] });
  fs.closeSync(reader);
  let said = "";
  const ended = new Promise((resolve) => child.on("close", resolve));
  // Its start is no part of the wait: on a busy machine it took longer than that.
  await new Promise((resolve, reject) => {
    child.stdout.on("data", (d) => {
      said += d;
      if (said.startsWith("reading\n")) resolve();
    });
    child.on("close", () => reject(new Error("the reader ended before it read")));
  });
  const began = Date.now();
  let wrote;
  let spent;
  try {
    wrote = writeAll(writer, text, wait);
    spent = Date.now() - began;
  } finally {
    // The reader ends once the pipe is closed, whatever writeAll did.
    fs.closeSync(writer);
  }
  const code = await ended;
  const [got, longest] = said.slice("reading\n".length).split(" ").map(Number);
  return { wrote, spent, code, got, longest, filled };
}

test("writeAll, which the last words before a signal ends the run go through, writes all of a text into a pipe that is full while its reader takes what is there, and gives up once the reader has taken nothing for its wait", { skip: process.platform === "win32" && "named pipes" }, async () => {
  const { writeAll } = require("../skills/easyfontkit/scripts/lib/params");
  // Nobody reads: it gives up once its wait is over, and holds no longer.
  const alone = fullPipe();
  const started = Date.now();
  assert.equal(writeAll(alone.writer, "words", 300), false);
  assert.ok(Date.now() - started < 5000, `${Date.now() - started} ms`);
  fs.closeSync(alone.reader);
  fs.closeSync(alone.writer);
  // A reader that reads slowly gets every byte, though it takes it longer
  // than the wait, as the wait starts again with each write that went: 4 KiB
  // every 20 ms take it about 2.5 s, where the wait is 1 s. On a machine with
  // far more to do than it has cores the reader itself takes nothing for that
  // long now and then, and is given up rightly: such a try says nothing, and
  // the next one has twice the time.
  const text = "w".repeat(400000);
  for (let times = 1; ; times *= 2) {
    const wait = 1000 * times;
    const r = await slowly(writeAll, text, wait, 20 * times);
    if (!r.wrote && r.longest >= wait && times < 8) continue;
    assert.equal(r.wrote, true, `given up after ${r.spent} ms, where the reader took nothing for ${r.longest} ms at most and the wait is ${wait} ms`);
    assert.ok(r.spent > wait, `${r.spent} ms`);
    assert.equal(r.code, 0);
    assert.equal(r.got, r.filled + text.length);
    break;
  }
});

// What becomes of a --params-once file, and of what takes its name, when it
// changes at each moment of a run: after the read, after take(), before
// the run renames it aside, once it is aside, and right before the private
// name is removed. Each case is a change (test/fixtures/swap.js SWAP_HOW)
// at a moment (SWAP_AT), and what the run then does: its exit code, the
// words of its refusal after the file's name, where it refuses, and what
// the name holds after.
const REMOVAL = (() => {
  // The file as the kit's words name it, cut past 100 characters, which a
  // long TMPDIR makes a test's paths reach.
  const left = (file) => `, and ${asNamed(file)} was left as it was`;
  const changed = "changed while it was read, so the run is refused";
  const linked = "has another name too, a hard link or the short DOS name Windows gives a long name on NTFS, which would keep the parameters once this name went, so the run is refused";
  const anew = ": write the parameters to a new file, or keep this one with --params";
  const rewritten = "was changed while it was read, so the run is refused";
  const gone = "was taken away while it was read, so the run is refused";
  const cases = [];
  for (const at of ["close", "take", "aside", "look", "unlink"]) {
    const before = ["close", "take", "aside"].includes(at);
    for (const how of ["rename", "recreate", "fifo", "link", "folder"]) {
      // What a change at the name makes of it after: once the file is
      // aside, the name is free, and the run removes the file it read.
      if (!before) cases.push([at, how, 0, null, how]);
      else if (how === "folder" && at === "aside") cases.push([at, how, 2, (file) => new RegExp(`^${escapedRe(changed)}, and what was at its name was left under the name \\.${escapedRe(path.basename(file))}\\.params-[0-9a-f]{32} beside it, as it could not be linked back \\(permission denied\\)$`), "aside"]);
      else cases.push([at, how, 2, (file) => `${changed}${left(file)}`, how]);
    }
    if (at !== "unlink") {
      cases.push([at, "hardlink", 2, (file) => `${linked}${left(file)}${anew}`, "kept"]);
      cases.push([at, "rewrite", 2, (file) => `${rewritten}${left(file)}`, "rewritten"]);
      cases.push([at, "remove", 2, () => gone, "nothing"]);
    }
  }
  // A change of mode, which changes the file's change time and no byte of
  // it, before the removal looks at it.
  for (const at of ["close", "take"]) cases.push([at, "chmod", 2, (file) => `${rewritten}${left(file)}`, "original"]);
  // A disk that will not let the run look at the file aside, or remove it:
  // the refusal says so, and what is aside is left there, or put back.
  cases.push(["look", "fail:EACCES", 2, (file) => new RegExp(`^could not be looked at once moved aside \\(permission denied\\), so the run is refused, and what was at its name was left under the name \\.${escapedRe(path.basename(file))}\\.params-[0-9a-f]{32} beside it$`), "aside-file"]);
  cases.push(["unlink", "fail:EBUSY", 2, (file) => `could not be removed (it is in use), so the run is refused${left(file)}: --params-once removes its file once it takes the parameters, so give one in a folder you may write to, or keep the file with --params`, "original"]);
  // A name taken again while the file was aside, which the file read cannot
  // be put back over: left at its private name, which the refusal gives.
  cases.push(["look", "rewrite,take", 2, (file) => new RegExp(`^${escapedRe(rewritten)}, and what was at its name was left under the name \\.${escapedRe(path.basename(file))}\\.params-[0-9a-f]{32} beside it, as the name was taken again meanwhile$`), "taken"]);
  // Out of reach of any look: a change to the private name in the instant
  // between the look and the removal, as a rewrite, goes with the file.
  cases.push(["unlink", "rewrite", 0, null, "nothing"]);
  // The file aside taken away in the instant before its removal, or
  // before its link back: no word of a file left there.
  cases.push(["unlink", "remove", 2, () => gone, "nothing"]);
  cases.push(["look,link", "rewrite;remove", 2, () => gone, "nothing"]);
  // A disk without hard links, FAT or exFAT, which refuses the link back
  // (EPERM on Linux; Windows's ERROR_INVALID_FUNCTION comes as EISDIR):
  // the file left at its private name, in words true there.
  for (const code of ["EPERM", "EISDIR"]) cases.push(["look,link", `rewrite;fail:${code}`, 2, (file) => new RegExp(`^${escapedRe(rewritten)}, and what was at its name was left under the name \\.${escapedRe(path.basename(file))}\\.params-[0-9a-f]{32} beside it, as it could not be linked back \\(the disk takes no hard links, as FAT and exFAT disks do not\\)$`), "aside-text"]);
  // A signal in the instant of the removal, as Ctrl-C or a supervisor
  // sends one: the removal ends first, then the run ends by the signal,
  // with nothing left under a private name.
  for (const at of ["aside", "look", "unlink"]) cases.push([at, "signal", "SIGTERM", null, "nothing"]);
  return cases;
})();

// Each case of REMOVAL in `folder`, given what that disk can make (`can`, a
// Set of the changes it takes), each checked as it says. A run the removal
// lets go on makes its kit through made.js, so it ends with 0.
function removals(folder, can) {
  const object = { url: "acme.example" };
  const text = '{"url": "new.example"}';
  let n = 0;
  for (const [at, kind, status, words, after] of REMOVAL) {
    const [how, code = ""] = kind.split(":");
    if (!how.split(/[;,]/).every((h) => can.has(h))) continue;
    const file = path.join(folder, `job-${++n}.json`);
    fs.writeFileSync(file, JSON.stringify(object));
    const other = path.join(folder, `other-${n}.json`);
    if (how === "rename") fs.writeFileSync(other, JSON.stringify({ url: "other.example" }));
    if (how === "link") fs.writeFileSync(other, "{}");
    const label = `${at} ${kind}`;
    const r = made(["--params-once", file], { preload: [SWAP], cwd: folder, timeout: 60000, killSignal: "SIGKILL", env: { ...ENV, SWAP_AT: at, SWAP_HOW: how, SWAP_CODE: code, SWAP_FROM: other, SWAP_TO: file, SWAP_TEXT: text } });
    if (status === "SIGTERM") assert.deepEqual([r.status, r.signal], [null, "SIGTERM"], `${label}: ${r.stderr}`);
    else {
      assert.equal(r.signal, null, `${label}: held`);
      assert.equal(r.status, status, `${label}: ${r.stderr}`);
    }
    if (status === 0) assert.match(r.stdout, MADE_SAID, label);
    else assert.equal(r.stdout, "", label);
    if (words) {
      const said = words(file);
      const line = r.stderr.replace(/\n$/, "");
      const prefix = `easyfontkit: --params-once ${asNamed(file)} `;
      assert.ok(line.startsWith(prefix), `${label}: ${line}`);
      if (said instanceof RegExp) assert.match(line.slice(prefix.length), said, label);
      else assert.equal(line.slice(prefix.length), said, label);
    }
    // What the name holds after, and what is left aside.
    const st = fs.lstatSync(file, { throwIfNoEntry: false });
    const asides = fs.readdirSync(folder).filter((name) => name.startsWith(`.${path.basename(file)}.params-`));
    if (["nothing", "aside", "aside-file", "aside-text"].includes(after)) assert.equal(st, undefined, `${label}: the name holds something`);
    else if (after === "original") assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), object, label);
    else if (after === "rename") assert.match(fs.readFileSync(file, "utf8"), /other\.example/, label);
    else if (after === "recreate" || after === "rewritten" || after === "taken") assert.equal(fs.readFileSync(file, "utf8"), text, label);
    else if (after === "fifo") assert.ok(st.isFIFO(), label);
    else if (after === "link") assert.ok(st.isSymbolicLink(), label);
    else if (after === "folder") assert.ok(st.isDirectory(), label);
    else if (after === "kept") {
      assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), object, label);
      assert.deepEqual(JSON.parse(fs.readFileSync(other, "utf8")), object, label);
    }
    // Aside: a folder that takes no link, or a file whose name was taken
    // again; else nothing is left at a private name.
    assert.equal(asides.length, ["aside", "aside-file", "aside-text", "taken"].includes(after) ? 1 : 0, `${label}: ${asides.join(", ")}`);
    if (after === "taken" || after === "aside-text") assert.equal(fs.readFileSync(path.join(folder, asides[0]), "utf8"), text, label);
    if (after === "aside-file") assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, asides[0]), "utf8")), object, label);
  }
  return n;
}

test("a --params-once file is removed only as it was read, whatever changes at its name or in it, at each moment of the run, on this disk: before the run moves it aside, what took the name is left and the run refused in true words, and a second name or a rewrite in place refuses it too; once it is aside, what is put at the free name is left alone and the file read removed; what cannot be put back is left aside under the private name the refusal gives; and two runs given one file remove it once", () => {
  const folder = path.join(dir, "removals");
  fs.mkdirSync(folder);
  const n = removals(folder, new Set(["rename", "recreate", "fifo", "link", "folder", "hardlink", "rewrite", "remove", "take", "chmod", "fail", "signal"]));
  assert.equal(n, REMOVAL.length);
  // Two runs given one file, at once: one removes it, the other finds it
  // gone, and nothing is left aside.
  const both = path.join(folder, "both.json");
  fs.writeFileSync(both, JSON.stringify({ url: "acme.example" }));
  const runs = [0, 1].map(() => spawn(process.execPath, ["--require", MADE, CLI, "--params-once", both], { cwd: folder, env: ENV, stdio: ["ignore", "ignore", "pipe"] }));
  return Promise.all(runs.map((child) => new Promise((resolve) => {
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (status) => resolve({ status, stderr }));
  }))).then((results) => {
    assert.deepEqual(results.map((x) => x.status).sort(), [0, 2], JSON.stringify(results));
    const refused = results.find((x) => x.status === 2).stderr;
    assert.ok([`easyfontkit: --params-once ${asNamed(both)} was taken away while it was read, so the run is refused\n`, `easyfontkit: Cannot read ${asNamed(both)}: no such file\n`].includes(refused), refused);
    assert.ok(!fs.existsSync(both));
    assert.deepEqual(fs.readdirSync(folder).filter((name) => name.startsWith(".both.json.params-")), []);
  });
});

test("the private name a --params-once file is moved aside to is drawn again while a file has it, as rename() would replace that file, and where every draw meets one the run is refused and the file left", () => {
  const random = path.join(__dirname, "fixtures", "random.js");
  const hex = "ab".repeat(16);
  for (const [times, status] of [[1, 0], [99, 2]]) {
    const folder = path.join(dir, `drawn-${times}`);
    fs.mkdirSync(folder);
    const job = path.join(folder, "job.json");
    fs.writeFileSync(job, JSON.stringify({ url: "acme.example" }));
    // A file of someone's at the first name drawn.
    const theirs = path.join(folder, `.job.json.params-${hex}`);
    fs.writeFileSync(theirs, "theirs");
    const r = made(["--params-once", job], { preload: [random], cwd: folder, env: { ...ENV, RANDOM_HEX: hex, RANDOM_TIMES: String(times) } });
    assert.equal(r.status, status, r.stderr);
    assert.equal(fs.readFileSync(theirs, "utf8"), "theirs");
    if (status === 0) assert.ok(!fs.existsSync(job));
    else {
      assert.equal(r.stderr, `easyfontkit: --params-once ${asNamed(job)} could not be moved aside to be removed, so the run is refused, and ${asNamed(job)} was left as it was\n`);
      assert.ok(fs.existsSync(job));
    }
  }
});

test("the private name a --params-once file is moved aside to stays within every disk's bound of a name, the file's own name in it cut to 32 bytes of UTF-8 at a character: a name of 217 bytes and one of 253 are removed, and the private name of each, left aside where the name was taken again, holds the start of the name, 73 bytes at most", () => {
  const folder = path.join(dir, "long-names");
  fs.mkdirSync(folder);
  const object = { url: "acme.example" };
  // 53 and 62 clapper boards of 4 bytes each, and 20 characters of 3.
  for (const [name, start] of [[`${"\u{1F3AC}".repeat(53)}.json`, "\u{1F3AC}".repeat(8)], [`${"\u{1F3AC}".repeat(62)}.json`, "\u{1F3AC}".repeat(8)], [`${"\u{5b57}".repeat(20)}.json`, "\u{5b57}".repeat(10)]]) {
    const job = path.join(folder, name);
    fs.writeFileSync(job, JSON.stringify(object));
    const r = made(["--params-once", job], { cwd: folder });
    assert.equal(r.status, 0, `${Buffer.byteLength(name)} bytes: ${r.stderr}`);
    assert.deepEqual(fs.readdirSync(folder), []);
    // Left aside, as where the name was taken again meanwhile.
    fs.writeFileSync(job, JSON.stringify(object));
    const kept = made(["--params-once", job], { preload: [SWAP], cwd: folder, env: { ...ENV, SWAP_AT: "look", SWAP_HOW: "rewrite,take", SWAP_TO: job } });
    assert.equal(kept.status, 2, kept.stderr);
    const asides = fs.readdirSync(folder).filter((x) => x !== name);
    assert.equal(asides.length, 1, asides.join(", "));
    assert.match(asides[0], new RegExp(`^\\.${start}\\.params-[0-9a-f]{32}$`, "u"));
    assert.ok(Buffer.byteLength(asides[0]) <= 73, asides[0]);
    assert.ok(kept.stderr.includes(`under the name ${asides[0]} beside it, as the name was taken again meanwhile`), kept.stderr);
    for (const x of fs.readdirSync(folder)) fs.rmSync(path.join(folder, x));
  }
});

test("on an NTFS disk by ntfs-3g, which keeps a removed open file under a hidden name until it is closed, a --params-once file is removed as on any other, with nothing left behind once the run is over, and each change at each moment of the run is met as there", { skip: ["mkntfs", "ntfs-3g", "fusermount"].some((tool) => spawnSync("sh", ["-c", `command -v ${tool}`]).status !== 0) && "mkntfs, ntfs-3g or fusermount is not on this system" }, (t) => {
  const image = path.join(dir, "ntfs.img");
  const mount = path.join(dir, "ntfs");
  fs.mkdirSync(mount);
  fs.closeSync(fs.openSync(image, "w"));
  fs.truncateSync(image, 24 * 1048576);
  const formatted = spawnSync("mkntfs", ["-F", "-f", "-Q", image], { encoding: "utf8" });
  assert.equal(formatted.status, 0, formatted.stderr);
  const mounted = spawnSync("ntfs-3g", ["-o", `uid=${process.getuid()},gid=${process.getgid()}`, image, mount], { encoding: "utf8" });
  if (mounted.status !== 0) {
    t.skip(`ntfs-3g could not mount the image here: ${mounted.stderr.trim()}`);
    return;
  }
  // Whether the image is mounted at `mount`, as the system's table says.
  const isMounted = () => fs.readFileSync("/proc/self/mountinfo", "utf8").split("\n").some((line) => (line.split(" ")[4] || "").replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8))) === mount);
  try {
    // A plain run: the file removed, and no hidden name left after.
    const job = path.join(mount, "job.json");
    fs.writeFileSync(job, JSON.stringify({ url: "acme.example" }));
    const r = made(["--params-once", job], { cwd: mount });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(fs.readdirSync(mount), []);
    // Each change at each moment, of those this disk can make: ntfs-3g
    // mounted without its permissions keeps no mode, so a chmod changes
    // nothing there, and it may make no named pipe.
    const can = new Set(["rename", "recreate", "link", "folder", "hardlink", "rewrite", "remove", "take", "fail", "signal"]);
    const fifo = path.join(mount, "fifo-probe");
    if (spawnSync("mkfifo", [fifo]).status === 0) {
      can.add("fifo");
      fs.rmSync(fifo);
    }
    const n = removals(mount, can);
    assert.ok(n >= REMOVAL.length - 7, `${n} cases`);
    assert.deepEqual(fs.readdirSync(mount).filter((name) => name.startsWith(".fuse_hidden")), []);
    // A long name with the short DOS name Windows gives one, which ntfs-3g
    // counts as a second name: refused in words true there, and left.
    const python = spawnSync("python3", ["-c", "import os; os.setxattr"]).status === 0;
    if (python) {
      const long = path.join(mount, "jobparameters.json");
      fs.writeFileSync(long, JSON.stringify({ url: "acme.example" }));
      const named = spawnSync("python3", ["-c", "import os, sys; os.setxattr(sys.argv[1], 'system.ntfs_dos_name', b'JOBPAR~1.JSO', follow_symlinks=False)", long], { encoding: "utf8" });
      assert.equal(named.status, 0, named.stderr);
      const dos = made(["--params-once", long], { cwd: mount });
      assert.equal(dos.status, 2, dos.stderr);
      assert.equal(dos.stderr, `easyfontkit: --params-once ${asNamed(long)} has another name too, a hard link or the short DOS name Windows gives a long name on NTFS, which would keep the parameters once this name went, so the run is refused, and ${asNamed(long)} was left as it was: write the parameters to a new file, or keep this one with --params\n`);
      assert.ok(fs.existsSync(long));
    } else t.diagnostic("no python3 with os.setxattr here: the short DOS name is not tried");
  } finally {
    const off = spawnSync("fusermount", ["-u", mount], { encoding: "utf8" });
    // Unmounted, or the test fails saying so, as a mount left would hold
    // the test's folder.
    assert.ok(!isMounted(), `the NTFS image is still mounted at ${mount}: ${off.stderr.trim()}`);
  }
});

// A regular file of another user that this user may read: one of the
// system's, or, for root, one root gives to user 1; null where none is.
function otherUsersFile() {
  if (typeof process.getuid !== "function") return null;
  if (process.getuid() === 0) {
    const file = path.join(dir, "root-gave.json");
    fs.writeFileSync(file, "{}");
    fs.chownSync(file, 1, 1);
    return file;
  }
  return ["/etc/passwd", "/etc/hosts", "/etc/hostname"].find((file) => {
    try {
      fs.accessSync(file, fs.constants.R_OK);
      const st = fs.lstatSync(file);
      return st.isFile() && st.uid !== process.getuid();
    } catch {
      return false;
    }
  }) || null;
}

test("the rules a file of parameters keeps hold for the descriptor opened on every run, as where a disk hands a new file a removed one's inode number: a named pipe and another user's file opened at the name in place of the file looked at, given its dev and ino by a preload, are refused for their kind and their owner, and the name is left as it was", { skip: process.platform === "win32" && "named pipes and owners as POSIX has them" }, (t) => {
  const same = path.join(__dirname, "fixtures", "same-ino.js");
  const run = (job, as) => spawnSync(process.execPath, ["--require", MADE, "--require", same, CLI, "--params-once", job], { cwd: dir, encoding: "utf8", timeout: 60000, killSignal: "SIGKILL", env: { ...ENV, SAME_INO_NAME: job, SAME_INO_AS: as } });
  // A named pipe made at the name.
  const piped = write("same-ino-fifo.json", { url: "acme.example" });
  const r = run(piped, "fifo");
  assert.equal(r.status, 2, r.stderr);
  assert.equal(r.stderr, `easyfontkit: --params-once ${asNamed(piped)} is a named pipe, not a file, and ${asNamed(piped)} was left as it was\n`);
  assert.ok(fs.lstatSync(piped).isFIFO());
  // Another user's file, opened in the place of the one looked at.
  const theirs = otherUsersFile();
  if (!theirs) {
    t.diagnostic("no file of another user that this user may read here: the owner is not tried");
    return;
  }
  const job = write("same-ino-owner.json", { url: "acme.example" });
  const before = fs.readFileSync(job);
  const o = run(job, theirs);
  assert.equal(o.status, 2, o.stderr);
  assert.equal(o.stderr, `easyfontkit: --params-once ${asNamed(job)} belongs to another user: easyfontkit reads parameters only from a file of the user it runs as, and ${asNamed(job)} was left as it was\n`);
  assert.ok(fs.readFileSync(job).equals(before));
});

// Why no user namespace can be made here in which root gives a file to
// another user, or null where one can: unshare --map-auto maps this user's
// subordinate ids, and root there needs CAP_CHOWN, which Ubuntu 24.04's
// AppArmor rule for unprivileged user namespaces takes away, as on
// GitHub's ubuntu-24.04 runners, where the chown failed with EPERM.
function noOtherUser() {
  if (process.platform !== "linux") return "user namespaces are Linux's";
  const probe = path.join(dir, "userns-probe");
  const r = spawnSync("unshare", ["--user", "--map-auto", "--map-root-user", process.execPath, "-e", "const fs = require('node:fs'); const f = process.argv[1]; fs.writeFileSync(f, ''); try { fs.chownSync(f, 1, 1); } finally { fs.rmSync(f); }", probe], { encoding: "utf8", timeout: 60000, killSignal: "SIGKILL" });
  fs.rmSync(probe, { force: true });
  if (r.error) return `unshare could not be run here (${r.error.code})`;
  if (r.status === 0) return null;
  const said = r.stderr.split("\n").map((line) => line.trim()).find((line) => /^(unshare|Error):/.test(line)) || `exit ${r.status}`;
  return `no user namespace here in which root may give a file to another user: ${said.replace(` '${probe}'`, "").slice(0, 160)}`;
}

test("the rules a file of parameters keeps, a regular file of this user's of 64 MiB at most, hold for the file opened, not only the name looked at: a file of another user, readable to all, put at the name between the look and the open, which ext4 gives the inode number of the one removed, is refused for its owner and left, in a user namespace where root inside may give a file to another user", { skip: noOtherUser() || false }, (t) => {
  const folder = path.join(dir, "other-user");
  fs.mkdirSync(folder);
  const job = path.join(folder, "job.json");
  fs.writeFileSync(job, JSON.stringify({ url: "acme.example" }));
  // Before the run opens the name: the file removed and made again, until
  // the new one has the number of the one removed, given to user 1.
  const hook = path.join(folder, "hook.js");
  const marks = path.join(folder, "reused");
  fs.writeFileSync(hook, `"use strict";
const fs = require("node:fs");
const open = fs.openSync;
let done = false;
fs.openSync = function (name, ...rest) {
  if (!done && String(name) === ${JSON.stringify(job)}) {
    done = true;
    const ino = fs.lstatSync(name).ino;
    fs.unlinkSync(name);
    for (let i = 0; i < 200; i++) {
      fs.writeFileSync(name, '{"url": "theirs.example"}');
      if (fs.lstatSync(name).ino === ino) {
        fs.writeFileSync(${JSON.stringify(marks)}, "yes");
        break;
      }
      fs.renameSync(name, name + "." + i);
    }
    // Readable to all, whatever the umask there, so the kit opens it and
    // the rule of the owner on the descriptor opened is what refuses it.
    fs.chmodSync(name, 0o644);
    fs.chownSync(name, 1, 1);
  }
  return open.call(this, name, ...rest);
};
`);
  const r = spawnSync("unshare", ["--user", "--map-auto", "--map-root-user", process.execPath, "--require", MADE, "--require", hook, CLI, "--params-once", job], { cwd: folder, encoding: "utf8", env: ENV, timeout: 60000, killSignal: "SIGKILL" });
  if (!fs.existsSync(marks)) {
    t.skip("this disk gave the new file another inode number, as tmpfs can: the case is not reached");
    return;
  }
  assert.equal(r.status, 2, r.stderr);
  assert.equal(r.stderr, `easyfontkit: --params-once ${asNamed(job)} belongs to another user: easyfontkit reads parameters only from a file of the user it runs as, and ${asNamed(job)} was left as it was\n`);
  assert.ok(fs.existsSync(job));
});

test("a read that fails is said in words, never in Node's own, a text that is not UTF-8 is refused before any removal, and the stats a file is tied by are bigints, so two file ids that differ past 2 ** 53 are told apart", { skip: process.platform !== "linux" && "reads /proc" }, () => {
  // /proc's files, which the system will not read as files.
  for (const [file, said] of [["/proc/self/mem", "it gave an input or output error"], ["/proc/self/pagemap", "it cannot be read as a file"]]) {
    const r = kit(["--params", file]);
    assert.equal(r.status, 2, r.stderr);
    assert.equal(r.stderr, `easyfontkit: Cannot read ${file}: ${said}\n`);
  }
  // Latin-1, as an address typed on another system: no address read in
  // its place.
  const latin = path.join(dir, "latin.json");
  fs.writeFileSync(latin, Buffer.from('{"url": "caf\xe9.example"}', "latin1"));
  const r = made(["--params-once", latin]);
  assert.equal(r.status, 2, r.stderr);
  assert.equal(r.stderr, `easyfontkit: --params-once ${asNamed(latin)} is not UTF-8 text: ${HOW}, and ${asNamed(latin)} was left as it was\n`);
  assert.ok(fs.existsSync(latin));
  const stdin = made(["--params", "-"], { input: Buffer.from('{"url": "caf\xe9.example"}', "latin1") });
  assert.equal(stdin.stderr, `easyfontkit: What --params - read on stdin is not UTF-8 text: ${HOW}\n`);
  // File ids past 2 ** 53, as NTFS gives, that differ only in their low
  // bits: one for the name looked at, the next for the file opened.
  const lie = path.join(dir, "ino-lie.js");
  const job = write("ino.json", { url: "acme.example" });
  fs.writeFileSync(lie, `"use strict";
const fs = require("node:fs");
const { lstatSync, fstatSync, openSync } = fs;
let fd = null;
const big = (st, ino) => { st.ino = typeof st.ino === "bigint" ? ino : Number(ino); return st; };
fs.openSync = function (name, ...rest) { const got = openSync.call(this, name, ...rest); if (String(name) === ${JSON.stringify(job)}) fd = got; return got; };
fs.lstatSync = function (name, ...rest) { const st = lstatSync.call(this, name, ...rest); return String(name) === ${JSON.stringify(job)} && st ? big(st, 2n ** 60n + 1n) : st; };
fs.fstatSync = function (of, ...rest) { const st = fstatSync.call(this, of, ...rest); return of === fd ? big(st, 2n ** 60n + 2n) : st; };
`);
  const told = made(["--params-once", job], { preload: [lie] });
  assert.equal(told.status, 2, told.stderr);
  assert.equal(told.stderr, `easyfontkit: --params-once ${asNamed(job)} changed while it was opened, so it is not read, and ${asNamed(job)} was left as it was\n`);
});

test("a refusal or a run whose reader went away ends with the kit's own exit code and no trace of Node's, stdout's reader or stderr's, as into | true: a refusal of the parameters asked for as JSON, one after flags, the help, the version, a run that makes its kit and one that fails", async () => {
  const job = write("pipe-gone.json", { json: true, url: "acme.example", wat: 1 });
  const fails = failing("pipe-gone-fails.js", "The page did not answer in 29 s");
  const gone = (argv, closing, preload) => new Promise((resolve) => {
    const child = spawn(process.execPath, [...preload.flatMap((p) => ["--require", p]), CLI, ...argv], { cwd: dir, env: ENV, stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    if (closing === "stdout") {
      child.stdout.destroy();
      child.stderr.on("data", (d) => (stderr += d));
    } else {
      child.stderr.destroy();
      child.stdout.on("data", () => {});
    }
    child.on("close", (status) => resolve({ status, stderr }));
  });
  for (const [argv, status, preload = []] of [[["--params-once", job], 2], [["acme.example", "--wat", "--json"], 2], [["--help"], 0], [["--version"], 0], [["acme.example"], 0, [MADE]], [["acme.example", "--json"], 0, [MADE]], [["acme.example", "--json"], 1, [fails]]]) {
    for (const closing of ["stdout", "stderr"]) {
      const r = await gone(argv, closing, preload);
      assert.equal(r.status, status, `${argv.join(" ")} with ${closing} gone: ${r.stderr}`);
      assert.doesNotMatch(r.stderr, /Unhandled 'error' event|EPIPE|node:internal/, `${argv.join(" ")} with ${closing} gone`);
    }
  }
});

test("a run that ends by its exit code with words still held for a reader that takes none of them ends anyway once the reader has taken nothing for 10 s, as writeAll gives up, with its own exit code", async () => {
  // A failure of 500 KB, asked for as JSON, into a stdout nobody reads.
  const stub = failing("held-words.js", `https://acme.example/led-on/${"p".repeat(500 * 1024)} did not answer in 29 s`);
  const job = write("held-words.json", { url: "acme.example", json: true });
  const child = spawn(process.execPath, ["--require", stub, CLI, "--params", job], { cwd: dir, env: ENV, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.pause();
  child.stderr.on("data", () => {});
  const began = Date.now();
  const bound = setTimeout(() => child.kill("SIGKILL"), 40000);
  const [status, signal] = await new Promise((resolve) => child.on("exit", (code, sig) => resolve([code, sig])));
  clearTimeout(bound);
  child.stdout.destroy();
  assert.deepEqual([status, signal], [1, null]);
  const spent = Date.now() - began;
  assert.ok(spent >= 9000 && spent < 30000, `${spent} ms`);
});

test("a write to stdout that fails ends the run with its own exit code and no trace of Node's: a terminal gone (EIO), as a pty closed on its other side gives, for a refusal, the help and the version, and a full disk (ENOSPC), as /dev/full gives, for the same", { skip: (process.platform !== "linux" && "/dev/full and a pty") || (spawnSync("python3", ["-c", "import os; os.openpty"]).status !== 0 && "no python3 to open a pty") }, () => {
  const job = write("write-fails.json", { json: true, url: "acme.example", wat: 1 });
  // A pty whose other side is closed before the kit starts: every write
  // to it fails with EIO.
  const GONE = "import os, subprocess, sys\nm, s = os.openpty()\nos.close(m)\np = subprocess.Popen(sys.argv[1:], stdin=subprocess.DEVNULL, stdout=s, stderr=subprocess.PIPE)\nos.close(s)\nerr = p.stderr.read()\nsys.stderr.buffer.write(err)\nsys.exit(p.wait() & 255)\n";
  const cases = [[["--params", job], 2, "easyfontkit: Unknown option: --wat\n"], [["--help"], 0, ""], [["--version"], 0, ""]];
  for (const [argv, status, said] of cases) {
    const r = spawnSync("python3", ["-c", GONE, process.execPath, CLI, ...argv], { cwd: dir, encoding: "utf8", env: ENV, timeout: 60000 });
    assert.equal(r.status, status, `${argv.join(" ")} on a terminal gone: ${r.stderr}`);
    assert.equal(r.stderr, said, `${argv.join(" ")} on a terminal gone`);
  }
  // /dev/full, where every write fails with ENOSPC.
  for (const [argv, status, said] of cases) {
    const full = fs.openSync("/dev/full", "w");
    try {
      const r = spawnSync(process.execPath, [CLI, ...argv], { cwd: dir, encoding: "utf8", env: ENV, stdio: ["ignore", full, "pipe"], timeout: 60000 });
      assert.equal(r.status, status, `${argv.join(" ")} into /dev/full: ${r.stderr}`);
      assert.equal(r.stderr, said, `${argv.join(" ")} into /dev/full`);
    } finally {
      fs.closeSync(full);
    }
  }
});

test("a close of the file of parameters that fails, as on a disk gone, never takes the place of the run's own words: a run with --params and with --params-once goes on, and a refusal keeps its words and what became of the file", () => {
  const hook = path.join(dir, "close-fails.js");
  fs.writeFileSync(hook, `"use strict";
const fs = require("node:fs");
const { openSync, closeSync } = fs;
const held = new Set();
fs.openSync = function (name, ...rest) {
  const fd = openSync.call(this, name, ...rest);
  if (/close-fails-[a-z-]+\\.json$/.test(String(name))) held.add(fd);
  return fd;
};
fs.closeSync = function (fd) {
  closeSync.call(this, fd);
  if (held.delete(fd)) throw Object.assign(new Error("EIO: i/o error, close"), { code: "EIO", errno: -5, syscall: "close" });
};
`);
  const run = (argv) => made(argv, { preload: [hook] });
  for (const flag of ["--params", "--params-once"]) {
    const job = write(`close-fails-${flag.slice(2)}.json`, { url: "acme.example" });
    const r = run([flag, job]);
    assert.equal(r.status, 0, `${flag}: ${r.stderr}`);
    assert.equal(r.stderr, "", flag);
    assert.match(r.stdout, MADE_SAID, flag);
    assert.equal(fs.existsSync(job), flag === "--params", flag);
    const wat = write(`close-fails-wat-${flag.slice(2)}.json`, { url: "acme.example", wat: 1 });
    const refused = run([flag, wat]);
    assert.equal(refused.status, 2, refused.stderr);
    assert.equal(refused.stderr, `easyfontkit: Unknown option: --wat${flag === "--params-once" ? `, and ${asNamed(wat)} was left as it was` : ""}\n`);
    assert.ok(fs.existsSync(wat));
  }
});

test("a value cut() cut that ends a sentence keeps its dots, and the sentence its one period after the words of what became of a --params-once file: removed, and left as it was", async () => {
  const { removedWords, takeParams, paramsForm } = require(PARAMS_JS);
  const form = { flag: "--params-once", value: "job.json" };
  assert.equal(removedWords("Not taken: 999....", form), "Not taken: 999..., and job.json was removed.");
  assert.equal(removedWords("Not taken: 999...", form), "Not taken: 999..., and job.json was removed");
  assert.equal(removedWords("Not taken.", form), "Not taken, and job.json was removed.");
  assert.equal(removedWords("Not taken", form), "Not taken, and job.json was removed");
  const job = write("cut-period.json", { url: "acme.example" });
  await assert.rejects(takeParams(paramsForm(["--params-once", job], new Set()), () => {
    throw new Error(`Not taken: ${"9".repeat(100)}....`);
  }), { message: `Not taken: ${"9".repeat(100)}..., and ${asNamed(job)} was left as it was.` });
  assert.ok(fs.existsSync(job));
});

test("params.js says at its top what a kit gives it, (a) to (h), so another kit takes the file as it is but for KIT and HOW: notFile() is given a stat of bigints, spellingAt() keeps the usage from a refusal of the parameters, the kit's own signal listeners come once the parameters are taken, every write error is quiet, writeAll() cannot give up on a blocking descriptor, and main ends by its exit code, never by process.exit() after writing", () => {
  const source = fs.readFileSync(PARAMS_JS, "utf8");
  const head = source.slice(0, source.indexOf('const fs = require("node:fs");'));
  // The comment's lines as one text.
  const flat = head.replace(/\s*\n\/\/\s*/g, " ");
  for (const item of [
    "(a) ./errors, exporting ArgumentError(message)",
    "notFile(stat), what a file is that is no regular file or folder in words, for a stat of bigints (its methods, as isFIFO(), work on one; arithmetic on stat.mode throws)",
    "(b) paramsForm(argv, valued)",
    "spellingAt(argv, valued), which tells a run of the parameters even where paramsForm() threw, so its refusal comes without the usage of the flags.",
    "(c) to takeParams(), a take() that is synchronous",
    "(d) once takeParams() resolves",
    "and the kit's own listeners for SIGINT, SIGTERM and SIGHUP, as takeParams() holds those signals across the removal and sends the first that came again once it is over",
    "(e) every message printed with its control characters escaped",
    "(f) first thing in main, before any write: listeners for 'error' on process.stdout and process.stderr that throw nothing, so a reader gone (EPIPE), a terminal gone (EIO) or a full disk (ENOSPC) ends the run with its own exit code and no trace of Node's;",
    "writeAll() cannot give up on a descriptor that stays blocking: a terminal (one stopped by Ctrl-S holds it), a file and a pipe on Windows.",
    "(g) none of the old API",
    "(h) main ends by process.exitCode and return, never by process.exit() after writing, which cuts what a pipe has not taken yet (64 KiB);",
  ]) assert.ok(flat.includes(item), item);
  assert.ok(flat.indexOf("(g) ") < flat.indexOf("(h) "), "(g) before (h)");
  // Nothing of easyfontkit's but its name and its example, and nothing of
  // reframekit's, whose file this is.
  const rest = source.replace(/^const KIT = .*$/m, "").replace(/^const HOW = .*$/m, "");
  assert.doesNotMatch(rest, /easyfontkit|font|acme|reframe|crop|formats\.json|tiktok/i);
  // (a) The kit's ./errors: ArgumentError with the kit's exit code for a
  // wrong argument, 2, and notFile() given a stat of bigints.
  const { ArgumentError, notFile } = require("../skills/easyfontkit/scripts/lib/errors");
  const err = new ArgumentError("x");
  assert.deepEqual([err.message, err.exitCode, err instanceof Error], ["x", 2, true]);
  assert.equal(notFile(fs.lstatSync(dir, { bigint: true })), null);
  const fifo = path.join(dir, "not-file-fifo");
  assert.equal(spawnSync("mkfifo", [fifo]).status, 0);
  assert.equal(notFile(fs.lstatSync(fifo, { bigint: true })), "a named pipe");
  // (g) main uses none of the old API.
  const main = fs.readFileSync(CLI, "utf8");
  assert.doesNotMatch(main, /\b(readParams|fileFate|refusalWords)\b|err\.(form|once)\b/);
});

// The most of its main thread's own time a kit may take to refuse 60 MB of
// parameters before JSON.parse meets them, counted in plain passes over a
// text of the same length, which the kit's own process makes right after
// (test/fixtures/used.js and plain-pass.js). No number of seconds holds on
// every machine (kit lessons 8.17): in a container on a loaded host, whose
// virtual processors' waits for the host count as the thread's own time, a
// refusal that takes half a second here took 11.8 s, while JSON.parse of
// such a text takes 5 s to 23 s here. The pass is lengthened as the refusal
// is, so the count of passes stays.
//
// Measured on 2026-12-22 on an AMD EPYC 7453 of 24 virtual processors with
// Node 22.22, beside other suites at a load of 60 and with 40 spinning
// processes more at one of 110, which came to the same, and with Node 24.22
// at one of 110. A plain pass over 60 million characters takes 0.17 s, 0.13
// s with Node 24. In such passes:
//
//                                    the refusal   JSON.parse   with Node 24
//   60 million nested brackets       2.5 to 2.9    62 to 63     2.3 and 45
//   5.2 million members              2.6 to 2.7    26 to 40     1.8 and 40
//   as many in an object inside      2.8 to 3.3    39 to 47     2.3 and 49
//   20 million empty objects         2.3 to 3.1    125 to 135   2.5 and 49
//   30 million numbers               2.4 to 3.0    7
//   60 million brackets in a string  3.0 to 3.6    0.5
//   30 million escaped quotes        3.7 to 4.3    0.9
//
// So 12: nearly three times the longest refusal, and less than half of the
// fastest JSON.parse of the shapes the pass before it is there for. For the
// last three the time tells nothing, as JSON.parse reads them quickly too:
// the lists of numbers are held by the memory, the heap of 256 MB and the
// 512 MB in all, which the values JSON.parse makes of them, 0.9 GB, do not
// fit in, as those of the shapes above them do not either; and the pass
// over the quotes by its count of calls of indexOf (the test of anything
// but an object at the top). A parse of a string alone, of 60 MB, costs
// little and is held by nothing here. The 60 s are only a guard against a
// refusal that never ends.
const REFUSAL_PASSES = 12;
const HANG_MS = 60000;

// The kit given `length` characters of parameters it refuses with exit code
// 2, in a process of its own with a heap of 256 MB, held to REFUSAL_PASSES
// and to 512 MB of memory in all. A run over the passes is made again, three
// at most, and one within them is enough: a machine with more to do than
// processors can hold one run up, as it did one of 30 million numbers to 27
// passes in a container, where the runs before and after took 2 to 3, but
// not a refusal that JSON.parse comes before, which is over them each time.
// Gives the run back.
function refusedInTime(name, length, argv, options = {}, runs = 3) {
  const log = path.join(dir, "used.json");
  fs.rmSync(log, { force: true });
  const r = spawnSync(process.execPath, ["--max-old-space-size=256", "--require", path.join(__dirname, "fixtures", "used.js"), CLI, ...argv], { cwd: dir, encoding: "utf8", timeout: 300000, killSignal: "SIGKILL", ...options, env: { ...ENV, USED_LOG: log, USED_LENGTH: String(length) } });
  assert.equal(r.signal, null, `${name}\n${r.stderr.slice(0, 600)}`);
  assert.equal(r.status, 2, `${name}\n${r.stderr.slice(0, 600)}`);
  const { ms, rss, pass } = JSON.parse(fs.readFileSync(log, "utf8"));
  assert.ok(rss < 512 * 1048576, `${name}: ${rss} bytes`);
  const within = ms < Math.min(HANG_MS, REFUSAL_PASSES * pass);
  if (!within && runs > 1) return refusedInTime(name, length, argv, options, runs - 1);
  assert.ok(within, `${name}: ${Math.round(ms)} ms, ${(ms / pass).toFixed(1)} plain passes of ${Math.round(pass)} ms`);
  return r;
}

test("a text nested more than 8 levels deep is refused before JSON.parse meets it, by one pass that skips each string with its escapes: 60 MB of brackets is refused in the time of a few plain passes over the text and a heap of 256 MB, where JSON.parse took 62 of them and 3.2 GB, after 1024 characters of white space too, and as much inside a string passes that pass", () => {
  const { outOfBounds, DEEPEST } = require(PARAMS_JS);
  assert.equal(DEEPEST, 8);
  for (const [text, deep] of [
    // Eight levels are taken, nine are not.
    [`{"a": ${"[".repeat(7)}1${"]".repeat(7)}}`, false],
    [`{"a": ${"[".repeat(8)}1${"]".repeat(8)}}`, true],
    // A bracket inside a string, as after an escaped quote or an escaped
    // backslash, or in a member's name, is no level.
    [`{"a": "${"[".repeat(20)}"}`, false],
    [`{"a": "\\\\\\"${"[".repeat(20)}"}`, false],
    [`{"a\\"${"[".repeat(20)}": 1}`, false],
    // A string that ends after an escaped backslash, or two, ends there.
    [`{"a": "\\\\", "b": ${"[".repeat(8)}1${"]".repeat(8)}}`, true],
    [`{"a": "x\\\\\\\\", "b": ${"[".repeat(8)}1${"]".repeat(8)}}`, true],
    // Many on one level are one level.
    [`[${"{}, ".repeat(100)}{}]`, false],
    // A string with no end, which JSON.parse refuses.
    [`{"a": "${"[".repeat(20)}`, false],
  ]) assert.equal(outOfBounds(text), deep ? "nested" : null, text);
  // Through the kit.
  const nested = "What --params - read on stdin is nested more than 8 levels deep, deeper than any parameters go";
  const brackets = `{"url": ${"[".repeat(30e6)}${"]".repeat(30e6)}}`;
  for (const [text, said] of [
    [brackets, nested],
    // White space before them, a byte order mark too, as an editor or a
    // program can write it: the pass reads the whole text, where the first
    // build's scan began only on a bracket in its first 1024 characters,
    // and these took 12.8 s and 3 GB (the verify's should 1).
    [`${" ".repeat(1024)}${brackets}`, nested],
    [`\u{feff}${" ".repeat(1023)}${brackets}`, nested],
    [`${"\n".repeat(1024)}${brackets}`, nested],
    [JSON.stringify({ url: `${"[".repeat(30e6)}${"]".repeat(30e6)}` }), `The website's address is 60000000 bytes, longer than the 8192 bytes easyfontkit takes: ${"[".repeat(100)}...`],
  ]) {
    const r = refusedInTime(said, text.length, ["--params", "-"], { input: text });
    assert.equal(first(r.stderr), `easyfontkit: ${said}`);
  }
});

test("an object of more than 64 members is refused before JSON.parse meets it, by the same pass, which counts the colons on its first level: 5.2 million members in 60 MB are refused in the time of a few plain passes over the text and a heap of 256 MB, where JSON.parse alone took 26 of them or more, and with the check of each member 27 s and 1.56 GB, and an object of 64 members is still read", () => {
  const { outOfBounds, MEMBERS } = require(PARAMS_JS);
  assert.equal(MEMBERS, 64);
  const object = (n) => `{${Array.from({ length: n }, (_, i) => `"m${i}": {"a": 1, "b": [1, 2], "c": "x:y"}`).join(", ")}}`;
  assert.equal(outOfBounds(object(64)), null);
  assert.equal(outOfBounds(object(65)), "members");
  // A list's members, the members of an object inside, and a colon in a
  // string or a name are not counted.
  assert.equal(outOfBounds(`[${Array.from({ length: 100 }, () => '{"a": 1}').join(", ")}]`), null);
  assert.equal(outOfBounds(`{"a": "${":".repeat(100)}", "b": {${Array.from({ length: 100 }, (_, i) => `"n${i}": 1`).join(", ")}}, "c\\":${":".repeat(100)}": 1}`), null);
  // Through the kit.
  const file = path.join(dir, "members.json");
  const parts = [];
  for (let i = 0; i < 5.2e6; i++) parts.push(`"${i.toString(36).padStart(5, "0")}":123`);
  fs.writeFileSync(file, `{${parts.join(",")}}`);
  parts.length = 0;
  try {
    const r = refusedInTime("5.2 million members", fs.statSync(file).size, ["--params", file]);
    assert.equal(first(r.stderr), `easyfontkit: --params ${asNamed(file)} holds more than 64 members, more than any parameters have`);
  } finally {
    fs.rmSync(file, { force: true });
  }
  // 64 members are read, here one member given again and again, as
  // JSON.parse keeps the last; 65 are not.
  const many = (n) => `{"url": "acme.example"${', "no-files": true'.repeat(n - 1)}}`;
  const at = made(["--params", "-"], { input: many(64) });
  assert.equal(at.status, 0, at.stderr);
  assert.match(at.stdout, MADE_SAID);
  const over = made(["--params", "-"], { input: many(65) });
  assert.equal(over.status, 2, over.stderr);
  assert.equal(over.stderr, "easyfontkit: What --params - read on stdin holds more than 64 members, more than any parameters have\n");
});

test("anything but an object at the top of the parameters is refused at once, and the whole text holds at most 65,536 values, before JSON.parse: the verify's five shapes of 60 MB, a list of 20 million empty objects, an object holding 5.2 million members, one holding such a list, a list of 30 million numbers and an object holding one, and a string of 30 million escaped quotes, are each refused in words in the time of a few plain passes over the text and a heap of 256 MB, where they took up to 22 s and 1.9 GB, and the pass over the quotes walks them with a handful of calls of indexOf", () => {
  const { outOfBounds, VALUES } = require(PARAMS_JS);
  assert.equal(VALUES, 65536);
  // The values JSON.parse makes: 65,536 are taken, one more is not.
  assert.equal(outOfBounds(`{"a": [${Array(65534).fill(1).join(",")}]}`), null);
  assert.equal(outOfBounds(`{"a": [${Array(65535).fill(1).join(",")}]}`), "values");
  assert.equal(outOfBounds(`{"a": [${Array(32766).fill("{}").join(",")}]}`), null);
  assert.equal(outOfBounds(`{"a": [${Array(32767).fill("[1]").join(",")}]}`), null);
  assert.equal(outOfBounds(`{"a": [${Array(32768).fill("[1]").join(",")}]}`), "values");
  // A comma or a bracket in a string is none.
  assert.equal(outOfBounds(`{"a": "${",".repeat(70000)}", "b": "${"[{".repeat(40000)}"}`), null);
  const stdin = "What --params - read on stdin";
  const list = `holds a list, not one JSON object: ${HOW}`;
  const values = "holds more than 65,536 values, more than any parameters have";
  for (const [name, make, words] of [
    ["a list of 20 million empty objects", () => `[${"{},".repeat(20e6 - 1)}{}]`, list],
    ["an object holding 5.2 million members", () => `{"url": {${Array.from({ length: 5.2e6 }, (_, i) => `"${i.toString(36)}":1`).join(",")}}}`, values],
    ["an object holding a list of 20 million empty objects", () => `{"url": [${"{},".repeat(20e6 - 1)}{}]}`, values],
    ["a list of 30 million numbers", () => `[${"1,".repeat(30e6 - 1)}1]`, list],
    ["an object holding a list of 30 million numbers", () => `{"timeout": [${"1,".repeat(30e6 - 1)}1]}`, values],
  ]) {
    const text = make();
    const r = refusedInTime(name, text.length, ["--params", "-"], { input: text });
    assert.equal(r.stderr, `easyfontkit: ${stdin} ${words}\n`, name);
  }
  // The pass itself over 30 million escaped quotes, in this process. It
  // walks the string from its first backslash, where going from quote to
  // quote by indexOf took a call for each quote and two to three times as
  // long: the calls are counted, as that work does not change with the
  // machine, and the pass is held to the same number of plain passes as a
  // refusal, in one of three runs too. It takes about one.
  const quotes = `{"url": "${'\\"'.repeat(30e6)}"}`;
  let passes = Infinity;
  for (let runs = 0; runs < 3 && passes >= REFUSAL_PASSES; runs++) {
    const before = ownMs();
    assert.equal(outOfBounds(quotes), null);
    passes = (ownMs() - before) / plainPass(quotes.length);
  }
  assert.ok(passes < REFUSAL_PASSES, `the pass over the quotes: ${passes.toFixed(1)} plain passes`);
  const { indexOf } = String.prototype;
  let calls = 0;
  String.prototype.indexOf = function (...args) {
    calls++;
    return indexOf.apply(this, args);
  };
  try {
    assert.equal(outOfBounds(quotes), null);
  } finally {
    String.prototype.indexOf = indexOf;
  }
  assert.ok(calls < 10, `the pass called indexOf ${calls} times`);
  // 30 million escaped quotes in a string: passed over within the bound,
  // and the value then refused as the address it cannot be.
  const r = refusedInTime("escaped quotes", quotes.length, ["--params", "-"], { input: quotes });
  assert.equal(first(r.stderr), `easyfontkit: The website's address is 30000000 bytes, longer than the 8192 bytes easyfontkit takes: ${'"'.repeat(100)}...`);
});

test("what the system said of a file is told in words, never as a bare code, and a loop of links on a name's way is told from a link at the name", () => {
  const { why } = require(PARAMS_JS);
  for (const [code, words] of [
    ["ENOENT", "no such file"],
    ["ENOTDIR", "no such file"],
    ["ENAMETOOLONG", "its path or a name in it is too long"],
    ["EACCES", "permission denied"],
    ["EPERM", "permission denied"],
    ["EISDIR", "it is a folder"],
    ["EROFS", "the disk is read-only"],
    ["EBUSY", "it is in use"],
    ["EIO", "it gave an input or output error"],
    ["EMFILE", "too many files are open"],
    ["ENOSPC", "no space is left on the disk"],
    ["EXDEV", "the system refused it (EXDEV)"],
  ]) assert.equal(why(Object.assign(new Error("x"), { code })), words, code);
  assert.equal(why(Object.assign(new Error("x"), { code: "ELOOP" })), "it is a link");
  assert.equal(why(Object.assign(new Error("x"), { code: "ELOOP" }), true), "its path goes round through links");
});

test("a refusal of the file of parameters or of its text, made before the object is read, goes to stderr only, json true or not, and README and SKILL.md tell each refusal of the parameters as it is: what became of a --params-once file where one was there, and nothing where none was", () => {
  for (const text of [`{"json": true, "url": ${"[".repeat(9)}1${"]".repeat(9)}}`, `{"json": true, ${Array.from({ length: 65 }, (_, i) => `"m${i}": 1`).join(", ")}}`, '[{"json": true}]', '{"json": true,']) {
    const r = params(text);
    assert.equal(r.status, 2, r.stderr);
    assert.equal(r.stdout, "", text.slice(0, 40));
    assert.match(r.stderr, /^easyfontkit: What --params - read on stdin /);
  }
  // Once the object is read, json true sends a refusal to stdout too.
  const after = params({ json: true, url: "acme.example", wat: 1 });
  assert.deepEqual(JSON.parse(after.stdout), { ok: false, error: "Unknown option: --wat" });
  const readme = fs.readFileSync(path.join(__dirname, "..", "README.md"), "utf8").replace(/\s+/g, " ");
  for (const words of [
    "which `--params-once` reads and, once easyfontkit takes the parameters, removes before any other work (a file it refuses, as a font file or a fonts.json given there by mistake, stays as it was, and the refusal says so),",
    "and leaves as it was when it refuses them, as the refusal then says wherever a file was there to leave,",
    "as are, before the text is parsed, a text that is not UTF-8, a list at its top, an object nested more than 8 levels deep, one of more than 64 members and one of more than 65,536 values in all, which no parameters reach, and, right after it is parsed, a text, a number, true, false or null at its top; each with exit code 2, where an address that is no web address exits with 1, from the parameters as from the flags.",
    "Asked for JSON (`\"json\": true`), a refusal goes to stdout as JSON too, but a refusal of the file of parameters or of its text, made before the object is read, goes to stderr only, as its `json` is not read then.",
    "and a `--params-once` file that has a second name (a hard link), that is replaced or written anew while it is read, or that cannot be removed refuses the run, and is left as it was, or, where its name was taken again meanwhile, or on a disk without hard links (FAT, exFAT), where it cannot be linked back, beside it under the private name the refusal gives.",
    "As the run removes it, a `--params-once` file is taken through no folder that is a link which leads out of the folder easyfontkit runs in, that another user made in a folder that is not theirs, or that cannot be followed to its end, and by no name with a `..` after a link, where that is another file than the name reads as: give the file by its real path, or keep it with `--params`, which takes it through any link.",
    "Once the run has its parameters and the file is gone, a failure later, as of the folder or the browser, says that the file was removed.",
    "A file named `.<name>.params-` and 32 hex digits beside a file of parameters, `<name>` its name or the start of a long one, that no refusal named holds the parameters of a run killed in the instant of their removal, and is safe to remove; one that a refusal named can hold another file, put at that name in the instant of the removal, so look at it first;",
    "\"has another name too\" means the file has a second name, a hard link elsewhere or, on NTFS, the short DOS name Windows gives a long name: write the parameters to a new file, or keep this one with `--params`.",
  ]) assert.ok(readme.includes(words), words);
  assert.doesNotMatch(readme, /once it has taken the parameters|Parameters nested more than 8 levels deep are refused before they are read as JSON/);
  const skill = fs.readFileSync(path.join(__dirname, "..", "skills", "easyfontkit", "SKILL.md"), "utf8").replace(/\s+/g, " ");
  for (const words of [
    "easyfontkit reads the file and removes it once it takes the parameters, before any other work, so write a new one for each run; a file it refuses stays as it was, and the refusal says so.",
    '"is not JSON", "is not UTF-8 text", "holds a list", "is nested more than 8 levels deep", "holds more than 64 members" or "holds more than 65,536 values" means its text, to write again;',
    '"is a link", "belongs to another user", "has another name too", "changed while it was read" or "could not be removed" means the file itself',
    '"is not read, as the flag removes the file it takes" means that a folder on the way to it is a link, named in the refusal, which can have come with the project and leads elsewhere, or that a `..` after such a link makes it another file than its name reads as: give the file by its real path where that is the one you wrote, or write a new one in a folder no link leads to.',
    'Where a refusal of a `--params-once` run says the file "was left as it was" or "was removed", at its end or within it, that is what became of it; one that says neither, as "no such file" or "was taken away while it was read", found no file there to leave, and one that says what was at its name "was left under the name" of a hidden file beside it gives where that is: tell the user.',
    "A file named `.<name>.params-` and 32 hex digits beside a parameters file (`<name>` its name, or the start of a long one) that no refusal named holds the parameters of a run killed in the instant of their removal: it is safe to remove. One that a refusal named can hold a file of the user's, put at that name in the instant of the removal: never remove it, and tell the user where it is.",
    '"has another name too" means the parameters file has a second name, a hard link elsewhere or, on NTFS, its short DOS name: write the parameters to a new file.',
    "A file left that you did not write, as the user's font file or fonts.json given there by mistake, is the user's: never remove it.",
  ]) assert.ok(skill.includes(words), words);
  assert.doesNotMatch(skill, /changed since it was read|once it has taken the parameters/);
  // Each refusal the texts quote is one the kit gives, in those words: the
  // texts, then the files, each refused here.
  const said = [];
  const run = (argv, options = {}) => said.push(made(argv, options).stderr);
  for (const text of ["{", "[1]", `{"url": ${"[".repeat(9)}1${"]".repeat(9)}}`, `{${Array.from({ length: 65 }, (_, i) => `"m${i}": 1`).join(", ")}}`, `{"a": [${Array(65536).fill(1).join(",")}]}`]) run(["--params", "-"], { input: text });
  run(["--params", "-"], { input: Buffer.from('{"url": "caf\xe9.example"}', "latin1") });
  const job = (name) => write(`quoted-${name}.json`, { url: "acme.example" });
  const link = path.join(dir, "quoted-link.json");
  fs.symlinkSync(job("target"), link);
  run(["--params-once", link]);
  // Below a folder that is a link out of the one the run is started in.
  const project = path.join(dir, "quoted-project");
  fs.mkdirSync(project);
  fs.symlinkSync(dir, path.join(project, "media"));
  run(["--params-once", `media/${path.basename(job("below"))}`], { cwd: project });
  if (typeof process.getuid === "function") run(["--params-once", job("mine")], { preload: [write("quoted-other.js", "process.getuid = () => Number(process.env.OTHER_UID);\n")], env: { ...ENV, OTHER_UID: String(process.getuid() + 1) } });
  const linked = job("linked");
  fs.linkSync(linked, path.join(dir, "quoted-second-name.json"));
  run(["--params-once", linked]);
  for (const [name, at, how, code = ""] of [["changed", "close", "recreate"], ["busy", "unlink", "fail", "EBUSY"], ["taken", "close", "remove"], ["aside", "look", "rewrite,take"]]) {
    const file = job(name);
    run(["--params-once", file], { preload: [SWAP], env: { ...ENV, SWAP_AT: at, SWAP_HOW: how, SWAP_CODE: code, SWAP_TO: file, SWAP_TEXT: '{"url": "new.example"}' } });
  }
  run(["--params-once", path.join(dir, "quoted-missing.json")]);
  const removed = job("removed");
  said.push(spawnSync(process.execPath, ["--require", failing("quoted-fails.js", "The page did not answer in 29 s"), CLI, "--params-once", removed], { cwd: dir, encoding: "utf8", env: ENV }).stderr);
  const all = said.join("\n");
  for (const quoted of ["is not JSON", "is not UTF-8 text", "holds a list", "is nested more than 8 levels deep", "holds more than 64 members", "holds more than 65,536 values", "is a link", "is not read, as the flag removes the file it takes", ...(typeof process.getuid === "function" ? ["belongs to another user"] : []), "has another name too", "changed while it was read", "could not be removed", "was left as it was", "was removed", "no such file", "was taken away while it was read", "was left under the name"]) assert.ok(all.includes(quoted), `${quoted}\n${all}`);
});
