"use strict";

// build(), as programs judge a run's parameters with it: makersmcp and
// MakersMCP-Api load the installed kit's main script as a module, not as a
// program, in a worker thread, and give readObject() and build() the
// parameters before any job. So build refuses every value the kit refuses
// before any work, from the values alone, in the kit's own words and with
// its exit code, the address's form and the folder by default's name too.
// pure.test.js holds that neither loading the script nor calling build
// reaches outside the values.

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");

const CLI = path.resolve(__dirname, "../skills/easyfontkit/scripts/easyfontkit.js");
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
    [() => readObject({ url: ftp, out: "o".repeat(3788) }), `--out takes a folder's path of up to 3787 bytes, as easyfontkit makes paths of up to 308 bytes more inside it and the system takes none longer than 4095; pick a folder with a shorter path, as this one has 3788 bytes: ${"o".repeat(100)}...`],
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

test("build refuses an --out that holds a name past the 255 characters of UTF-16 easyfontkit takes in one name, its last or one on the way, in the kit's words and with exit code 1, and takes one of 255, however many bytes: in ASCII, in an e with an accent and in an emoji, as NTFS takes it", () => {
  for (const [fits, over] of [
    ["o".repeat(255), "o".repeat(256)],
    ["\u00e9".repeat(255), "\u00e9".repeat(256)],
    [`${"\u{1f600}".repeat(127)}a`, "\u{1f600}".repeat(128)],
  ]) {
    assert.deepEqual([fits.length, over.length], [255, 256]);
    for (const out of [fits, `fonts/${fits}`, `/srv/${fits}/kit`]) {
      assert.ok(judged(() => readObject({ url: "acme.com", out })).taken, out);
      assert.ok(judged(() => readArgv(["acme.com", "--out", out])).taken, out);
    }
    const refused = { refused: `--out holds a name of 256 characters, ${cut(over)}, longer than the 255 a disk takes in one name. Pick another folder with --out.`, exitCode: 1 };
    for (const out of [over, `fonts/${over}`, `/srv/${over}/kit`, `${over}/`]) {
      assert.deepEqual(judged(() => readObject({ url: "acme.com", out })), refused, out);
      assert.deepEqual(judged(() => readArgv(["acme.com", "--out", out])), refused, out);
      assert.deepEqual(judged(() => readArgv(["acme.com", `--out=${out}`])), refused, out);
    }
  }
  // After the address's form, as the run judged the address before it
  // looked at the folder, and after the bound of the whole path, exit 2.
  assert.deepEqual(judged(() => readObject({ url: "ftp://acme.example/", out: "o".repeat(256) })), { refused: "Not a web address: ftp://acme.example/", exitCode: 1 });
  assert.deepEqual(judged(() => readObject({ url: "acme.com", out: `${"o".repeat(256)}/${"p".repeat(3900)}` })), { refused: `--out takes a folder's path of up to 3787 bytes, as easyfontkit makes paths of up to 308 bytes more inside it and the system takes none longer than 4095; pick a folder with a shorter path, as this one has 4157 bytes: ${"o".repeat(100)}...`, exitCode: 2 });
});

// Windows says of such a folder that it is not there, and refuses it as it is
// made: the run had read the page and its fonts by then, and ended in Node's
// own words, "ENOENT: no such file or directory, mkdir ...".
test("build refuses, on Windows, an --out that holds a character Windows takes in no name, in its last name or one on the way, in the kit's words and with exit code 1, but not what the path of a drive or a share starts with, nor a name such as CON or one that ends in a dot; Linux and macOS take each", (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  t.after(() => Object.defineProperty(process, "platform", platform));
  const taken = ["fonts", "C:\\Users\\ada\\fonts", "C:/fonts", "C:fonts", "\\\\?\\C:\\fonts", "\\\\files\\work\\fonts", "//files/work/fonts", "..\\fonts", "CON", "aux.txt", "fonts.", "my fonts ", "fon\u007fts"];
  const odd = [["<", "a <"], [">", "a >"], [":", "a :"], ['"', 'a "'], ["|", "a |"], ["?", "a ?"], ["*", "a *"], ["\u0001", "a control character"], ["\n", "a control character"], ["\u001f", "a control character"]];
  for (const system of ["win32", "linux", "darwin"]) {
    Object.defineProperty(process, "platform", { ...platform, value: system });
    for (const read of [(out) => readObject({ url: "acme.com", out }), (out) => readArgv(["acme.com", "--out", out])]) {
      for (const out of taken) assert.equal(build(read(out)).out, out, `${system}: ${out}`);
      for (const [sign, words] of odd) {
        for (const out of [`fon${sign}ts`, `fonts/${sign}`, `C:\\fon${sign}ts\\acme`, `\\\\files\\work\\fon${sign}ts`]) {
          if (system === "win32") assert.deepEqual(judged(() => read(out)), { refused: `--out holds a name with ${words} in it, which Windows takes in no name. Pick another folder with --out.`, exitCode: 1 }, out);
          else assert.equal(build(read(out)).out, out, `${system}: ${out}`);
        }
      }
    }
  }
});

// A folder's path of exactly `size` bytes, in names of `unit` repeated, of
// at most 255 bytes each, the last of ASCII letters to make up the count.
function pathOf(size, unit, head = "/srv") {
  const name = unit.repeat(Math.floor(200 / Buffer.byteLength(unit)));
  let at = head;
  while (Buffer.byteLength(at) + 1 + Buffer.byteLength(name) + 1 + 1 <= size) at = `${at}/${name}`;
  return `${at}/${"z".repeat(size - Buffer.byteLength(at) - 1)}`;
}

test("build takes an --out of up to 3787 bytes and refuses a longer one, as easyfontkit makes paths of up to 308 bytes more inside the kit's folder, its part folder with the earlier kit's files moved aside in it, and the system takes no path past 4095 bytes, in the kit's words, with exit code 2, from the parameters and from the flags, in ASCII, in an e with an accent and in an emoji, as a whole path and from the folder the run starts in", () => {
  for (const unit of ["o", "\u00e9", "\u{1f600}"]) {
    for (const head of ["/srv", "fonts"]) {
      const fits = pathOf(3787, unit, head);
      const over = pathOf(3788, unit, head);
      assert.deepEqual([Buffer.byteLength(fits), Buffer.byteLength(over)], [3787, 3788]);
      assert.ok(judged(() => readObject({ url: "acme.com", out: fits })).taken, `${unit} ${head}`);
      assert.ok(judged(() => readArgv(["acme.com", "--out", fits])).taken, `${unit} ${head}`);
      const refused = { refused: `--out takes a folder's path of up to 3787 bytes, as easyfontkit makes paths of up to 308 bytes more inside it and the system takes none longer than 4095; pick a folder with a shorter path, as this one has 3788 bytes: ${cut(over)}`, exitCode: 2 };
      assert.deepEqual(judged(() => readObject({ url: "acme.com", out: over })), refused, `${unit} ${head}`);
      assert.deepEqual(judged(() => readArgv(["acme.com", "--out", over])), refused, `${unit} ${head}`);
      assert.deepEqual(judged(() => readArgv(["acme.com", `--out=${over}`])), refused, `${unit} ${head}`);
    }
  }
  // The room, counted from what easyfontkit makes: a part folder with a
  // process id of up to 10 digits, earlier/files/ and a name of 255 bytes.
  assert.equal(1 + ".easyfontkit-part-".length + 10 + 1 + 8 + "/earlier/files/".length + 255, 308);
  assert.equal(require(CLI).PATH_MOST, 4095 - 308);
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
