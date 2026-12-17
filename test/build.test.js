"use strict";

// build(), as programs judge a run's parameters with it: makersmcp and
// MakersMCP-Api load the installed kit's main script as a module, not as a
// program, in a worker thread, and give readObject() and build() the
// parameters before any job. So build refuses every value the kit refuses
// before any work, from the values alone, in the kit's own words and with
// its exit code, the address's form too, and neither loading the script nor
// calling build reaches outside the values: no file, no environment, no
// network, no program, no listener and no timer.

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { spawnSync } = require("node:child_process");

const CLI = path.resolve(__dirname, "../skills/easyfontkit/scripts/easyfontkit.js");
const PURE = path.join(__dirname, "fixtures", "pure.js");
const { readArgv, readObject, build } = require(CLI);
// The check of the address makeFontKit() makes for the address it opens.
const { normalizeUrl } = require("../skills/easyfontkit/scripts/lib/kit");
const { cut } = require("../skills/easyfontkit/scripts/lib/params");

// What build makes of a record: its options, or its refusal's words and the
// exit code the program gives that refusal, 1 where the error carries 1 and
// 2 for every other wrong argument.
function judged(read) {
  try {
    return { taken: build(read()) };
  } catch (err) {
    return { refused: err.message, exitCode: err.exitCode === 1 ? 1 : 2 };
  }
}

test("build refuses an address that is no web address as the run refuses it, in its words and with exit code 1, from the parameters as from the flags: the two the survey of 0.2.0 found build took and the run refused, https://:80 and https://%00.com/, and each form the run refuses, an address of nothing or white space, a text the URL standard does not read as an address and another scheme than http and https, while it takes what the run takes, as it is given", () => {
  const notOne = (text) => `Not a web address: ${text}`;
  const none = "Give a website address, such as acme.com";
  for (const [url, said] of [
    // The survey's two: an https address with no host, and one whose host
    // holds a NUL once its escapes are read, which the URL standard refuses.
    ["https://:80", notOne("https://:80")],
    ["https://%00.com/", notOne("https://%00.com/")],
    // Nothing, and nothing but white space, which is trimmed.
    ["", none],
    [" ", none],
    ["\t 　 ", none],
    // A text the URL standard refuses, read as an https address where it
    // names no scheme: a space in the host, a bracket with no end, a port
    // that is no number or past 65535, and the words cut after 100
    // characters.
    ["acme .com", notOne("acme .com")],
    ["http://[::1", notOne("http://[::1")],
    ["javascript:alert(1)", notOne("javascript:alert(1)")],
    ["https://acme.com:65536/", notOne("https://acme.com:65536/")],
    [`javascript:${"a".repeat(5000)}`, notOne(`javascript:${"a".repeat(89)}...`)],
    // Another scheme, named in the words as given, without the white space
    // around it.
    ["ftp://acme.example/", notOne("ftp://acme.example/")],
    ["file:///etc/passwd", notOne("file:///etc/passwd")],
    ["chrome://settings", notOne("chrome://settings")],
    ["javascript://%0aalert(1)", notOne("javascript://%0aalert(1)")],
    ["  ws://acme.example/  ", notOne("ws://acme.example/")],
    [`ftp://acme.example/${"p".repeat(5000)}`, notOne(`ftp://acme.example/${"p".repeat(81)}...`)],
  ]) {
    assert.deepEqual(judged(() => readObject({ url })), { refused: said, exitCode: 1 }, `${JSON.stringify(url)} from the parameters`);
    assert.deepEqual(judged(() => readArgv([url])), { refused: said, exitCode: 1 }, `${JSON.stringify(url)} from the flags`);
  }
  // What the run takes is taken, the two forms makersmcp's tests give the
  // kit among them, and given on as it came; the run reads it again with the
  // same check for the address it opens (lib/kit.js makeFontKit()).
  for (const [url, opened] of [
    ["acme.com", "https://acme.com/"],
    ["www.acme.com/pricing", "https://www.acme.com/pricing"],
    ["localhost:3000", "https://localhost:3000/"],
    ["https://acme.com", "https://acme.com/"],
    ["http://127.0.0.1:8080/", "http://127.0.0.1:8080/"],
    ["http://[::1]:8080/", "http://[::1]:8080/"],
    ["HTTPS://ACME.COM", "https://acme.com/"],
    [" acme.com ", "https://acme.com/"],
    ["-h", "https://-h/"],
  ]) {
    assert.equal(build(readObject({ url })).url, url, url);
    assert.equal(normalizeUrl(url), opened, url);
  }
  assert.equal(build(readArgv(["acme.com", "--timeout", "60"])).url, "acme.com");
  // makeFontKit() given no address at all, as a program that requires
  // lib/kit.js can call it, refuses it as an empty one.
  for (const raw of [undefined, null]) assert.throws(() => normalizeUrl(raw), { message: none });
});

test("the address's form comes after the other checks of the values, where the run made it until 0.2.1: --help and --version, the timeout's range, --out= with nothing after it, the bounds of the address and the folder and one address are each judged first, in their own words and with exit code 2", () => {
  const ftp = "ftp://acme.example/";
  for (const [read, said] of [
    [() => readArgv([ftp, "--timeout", "5"]), "--timeout takes 30 to 600 seconds"],
    [() => readObject({ url: ftp, timeout: 5 }), "--timeout takes 30 to 600 seconds"],
    [() => readArgv([ftp, "--out="]), "--out needs a value"],
    [() => readObject({ url: ftp, out: "" }), "--out needs a value"],
    [() => readObject({ url: `ftp://${"a".repeat(8187)}` }), `The website's address is 8193 bytes, longer than the 8192 bytes easyfontkit takes: ftp://${"a".repeat(94)}...`],
    [() => readObject({ url: ftp, out: "o".repeat(4097) }), `--out takes a folder's path, and was given 4097 bytes, longer than any folder's path: ${"o".repeat(100)}...`],
    [() => readArgv([ftp, "https://:80"]), "Give one website address, for example: easyfontkit acme.com"],
  ]) {
    assert.deepEqual(judged(read), { refused: said, exitCode: 2 }, said);
  }
  for (const argv of [[ftp, "--help"], ["https://:80", "-h"], ["--version", ""], ["-v", "https://%00.com/"]]) {
    const { taken } = judged(() => readArgv(argv));
    assert.ok(taken && (taken.help || taken.version), argv.join(" "));
  }
});

test("with no --out, build refuses an address whose host would give the folder by default, easyfontkit- and the host, a name past the 255 bytes a disk takes in one name, in the kit's words and with exit code 1, as the run refused that folder once its parameters were taken, and takes one of 255 bytes, the name counted as the run makes it: an ASCII host, one written with www., which the name leaves out, and hosts of another script, named in their xn-- form; with --out it takes each", () => {
  const { domainToASCII } = require("node:url");
  // The folder's name as the run makes it, counted apart from the kit's code.
  const named = (host) => `easyfontkit-${domainToASCII(host).replace(/^www\./, "").replace(/[^a-z0-9.-]/g, "-")}`;
  assert.equal(named("\u00e9".repeat(237)), `easyfontkit-xn--9ca${"a".repeat(236)}`);
  assert.equal(named(`${"b\u00fccher.".repeat(17)}abcde`), `easyfontkit-${"xn--bcher-kva.".repeat(17)}abcde`);
  for (const [host, size] of [
    ["a".repeat(243), 255],
    ["a".repeat(244), 256],
    [`www.${"b".repeat(243)}`, 255],
    [`www.${"b".repeat(244)}`, 256],
    ["\u00e9".repeat(237), 255],
    ["\u00e9".repeat(238), 256],
    [`${"b\u00fccher.".repeat(17)}abcde`, 255],
    [`${"b\u00fccher.".repeat(17)}abcdef`, 256],
  ]) {
    assert.equal(Buffer.byteLength(named(host)), size, host);
    const refused = { refused: `The folder by default, ${cut(named(host))}, would have a name of ${size} bytes, longer than the 255 a disk takes in one name. Pick a folder with --out.`, exitCode: 1 };
    for (const read of [() => readObject({ url: host }), () => readArgv([host]), () => readObject({ url: `https://${host}/fonts`, json: true })]) {
      const outcome = judged(read);
      if (size <= 255) assert.ok(outcome.taken, `${host}: ${JSON.stringify(outcome).slice(0, 300)}`);
      else assert.deepEqual(outcome, refused, host);
    }
    for (const read of [() => readObject({ url: host, out: "fonts" }), () => readArgv([host, "--out", "fonts"])]) assert.ok(judged(read).taken, host);
  }
});

// Parameters and command lines that take each way through readObject,
// readArgv and build: makersmcp's lines, the survey's corpus, every member
// and each kind of value, every refusal before any work and every form of
// the address the run refuses.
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
];

test("the main script, loaded in a fresh process as a module and not run, loads only modules that do nothing as they load, adds no listener, handle or timer, sets no exit code and touches no stream, reads no environment variable and calls no function of fs, net, child_process or the other modules that reach outside the process, and build, given the corpus with all of those made to throw, judges each item as it does here and reaches none of them", () => {
  const r = spawnSync(process.execPath, [PURE, CLI], { input: JSON.stringify(CORPUS), encoding: "utf8", timeout: 60000, env: { ...process.env, CHROME_PATH: path.join(__dirname, "no-such-browser") } });
  assert.equal(r.status, 0, r.stderr);
  const report = JSON.parse(r.stdout);
  assert.equal(report.loadError, null);
  // The modules the main script loads, each a module that defines what it
  // gives and does nothing else as it loads.
  assert.deepEqual(report.modules, ["easyfontkit.js", "lib/address.js", "lib/errors.js", "lib/params.js", "lib/text.js", "lib/version.js"]);
  assert.deepEqual(report.loadChanged, {});
  assert.deepEqual(report.reached, []);
  assert.deepEqual(report.modulesInBuild, []);
  assert.deepEqual(report.buildChanged, {});
  // Each item judged there as here, where nothing is made to throw, and
  // the survey's two refused there in the run's words.
  assert.deepEqual(
    report.judged,
    CORPUS.map(({ object, argv }) => JSON.parse(JSON.stringify(judged(() => (argv ? readArgv(argv) : readObject(object)))))),
  );
  const at = (url) => report.judged[CORPUS.findIndex(({ object }) => object && object.url === url)];
  assert.deepEqual(at("https://:80"), { refused: "Not a web address: https://:80", exitCode: 1 });
  assert.deepEqual(at("https://%00.com/"), { refused: "Not a web address: https://%00.com/", exitCode: 1 });
  assert.equal(at("http://127.0.0.1:8080/").taken.url, "http://127.0.0.1:8080/");
});

test("build judges an address at its bound of 8192 bytes within 250 ms of the thread's own time (kit lessons 8.17), the costliest shape tried among them, a host of 2,728 different ideographs, which punycode writes in a time that grows with the square of their count and which takes 12 ms here, as a program that judges parameters with build gives it a short time", () => {
  const BOUND = 8192;
  const filled = (head, unit) => {
    let text = head;
    while (Buffer.byteLength(text + unit) <= BOUND) text += unit;
    return text;
  };
  let ideographs = "https://";
  for (let code = 0x4e00; Buffer.byteLength(ideographs + String.fromCodePoint(code)) <= BOUND; code++) ideographs += String.fromCodePoint(code);
  assert.equal(Array.from(ideographs).length - "https://".length, 2728);
  for (const [name, url, taken] of [
    ["different ideographs", ideographs, true],
    ["one letter", filled("https://", "a"), true],
    ["labels of one letter", filled("https://", "a."), true],
    ["escapes", filled("https://", "%41"), true],
    ["e with an accent", filled("https://", "é"), true],
    ["letters and joiners", filled("https://", "ب‌"), true],
    ["an IPv6 address with no end", filled("https://[", "0:"), false],
    ["another scheme", filled("ftp://", "p"), false],
  ]) {
    assert.ok(Buffer.byteLength(url) <= BOUND, name);
    const before = process.threadCpuUsage();
    const outcome = judged(() => readObject({ url, out: "fonts" }));
    const spent = process.threadCpuUsage(before);
    const ms = (spent.user + spent.system) / 1000;
    assert.equal(Boolean(outcome.taken), taken, `${name}: ${JSON.stringify(outcome).slice(0, 200)}`);
    assert.ok(ms < 250, `${name}: ${ms} ms`);
  }
});
