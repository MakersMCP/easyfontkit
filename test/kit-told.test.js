"use strict";

// An address with a user name and a password in it, as a site not open to
// everybody is given: https://ann:pw@staging.acme.com. The page is read with
// both, and no file, no name and no line of the kit holds either
// (lib/signed.js), as it is written, percent coded, in small and in capital
// hex, inside another address and in a refusal. The browser opens the address
// without the two (see kit-signin.test.js), so a page has them only where its
// server writes them into it, as the servers here do.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { spawnSync } = require("node:child_process");
const { makeFontKit } = require("../skills/easyfontkit/scripts/lib/kit");
const { findChrome } = require("../skills/easyfontkit/scripts/lib/chrome");
const { normalizeUrl } = require("../skills/easyfontkit/scripts/lib/address");
const { withoutUser, line, unsigned, unsignedIn, told } = require("../skills/easyfontkit/scripts/lib/signed");
const { summary } = require("../skills/easyfontkit/scripts/easyfontkit");
const { fixture, interAs } = require("./helpers");
const { CLI } = require("./kit-helpers");

const noBrowser = !findChrome() && "no Chrome, Chromium, Edge or Brave installed";

test("an address is told without the user name and the password in it: as an address, in a line of the kit's own, where it was refused as it was written, and in what the kit read of the page, whose own words stay as they are but for the ones given", () => {
  for (const [given, gives] of [
    ["https://ann:s3cret@acme.example/a?b=c@d#e@f", "https://acme.example/a?b=c@d#e@f"],
    ["http://ann@127.0.0.1:8080", "http://127.0.0.1:8080/"],
    ["https://:s3cret@acme.example/", "https://acme.example/"],
    // An address with none stays as it is written.
    ["https://acme.example", "https://acme.example"],
    ["https://cdn.example/font@2x.woff2", "https://cdn.example/font@2x.woff2"],
    ["mailto:ann@acme.example", "mailto:ann@acme.example"],
    ["", ""],
  ]) assert.equal(withoutUser(given), gives, given);
  assert.equal(line("http://ann:s3cret@acme.example/a led to https://b@c@other.example/, which answered 404: write to ann@acme.example"), "http://acme.example/a led to https://other.example/, which answered 404: write to ann@acme.example");
  for (const [given, gives] of [
    ["https://ann:s3/cret@acme.example/x", "https://...@acme.example/x"],
    ["https:\\\\ann:s3cret@acme.example", "https:\\\\...@acme.example"],
    ["ann:s3cret@acme.example:x", "...@acme.example:x"],
    ["not an address", "not an address"],
    // The name before the @ of these is the address's own, and no one signs in with it.
    ["mailto:ann@acme.example", "mailto:ann@acme.example"],
  ]) assert.equal(unsigned(given), gives, given);
  for (const [given, gives] of [
    ["--url=https://ann:s3/cret@acme.example", "--url=https://...@acme.example"],
    ["--icon@2x", "--icon@2x"],
  ]) assert.equal(unsignedIn(given), gives, given);
  // One address in another, as it is and percent coded, once and more, in
  // capital hex and in small.
  const signed = "https://ann:s3%20cr%40t@acme.example/a";
  const bare = "https://acme.example/a";
  const small = (text) => text.replace(/%[0-9A-F]{2}/g, (hex) => hex.toLowerCase());
  const code = (text, times) => (times ? code(encodeURIComponent(text), times - 1) : text);
  for (const hex of [(text) => text, small]) {
    for (const times of [0, 1, 2, 3, 4]) {
      for (const before of ["https://img.example/make?u=", "it led to ", "/login?to=a%3D"]) {
        assert.equal(line(before + hex(code(signed, times))), before + hex(code(bare, times)), `${before}${times}`);
        assert.equal(told({ words: before + hex(code(signed, times)) }, signed).words, before + hex(code(bare, times)), `${before}${times}`);
      }
    }
  }
  // With no https: before the two, in the page's words, and never a mail address.
  assert.equal(told("//ann:s3%20cr%40t@acme.example, ann:s3 cr@t@acme.example or ann@acme.example", signed), "//acme.example, acme.example or ann@acme.example");
  // Of another site only in an address by itself: words that show how one is
  // written are the page's to say.
  assert.deepEqual(told(["https://bob:pw@api.example/a.woff2", "Run curl https://bob:pw@api.example/"], signed), ["https://api.example/a.woff2", "Run curl https://bob:pw@api.example/"]);
  assert.throws(() => normalizeUrl("https://ann:s3/cret@acme.example/"), { message: "Not a web address: https://...@acme.example/" });
  // One typed with a slash or its colon short is no page of a host named http.
  for (const [typed, quoted] of [["http:/ann:s3cret@acme.example/", "http:/...@acme.example/"], ["https:\\\\ann:s3cret@acme.example", "https:\\\\...@acme.example"], ["http//ann:s3cret@acme.example", "...@acme.example"], ["https/ann:s3cret@acme.example", "...@acme.example"], ["https:/acme.example", "https:/acme.example"]]) {
    assert.throws(() => normalizeUrl(typed), { message: `Not a web address: ${quoted}` });
  }
  for (const [typed, read] of [["http.example/a", "https://http.example/a"], ["https.example", "https://https.example/"], ["http://http/a", "http://http/a"]]) assert.equal(normalizeUrl(typed), read);
});

test("a call that is refused, by its flags or its parameters, is told without the user name and the password of an address in it, also where the words are cut before the @ that ends them", () => {
  const holds = /\bann\b|s3cret/;
  const refused = (args, input) => {
    const run = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", input, env: { ...process.env, CHROME_PATH: "/nowhere/chrome" }, timeout: 60_000 });
    assert.ok([1, 2].includes(run.status), run.stderr);
    assert.doesNotMatch(run.stdout + run.stderr, holds, JSON.stringify([args, input]).slice(0, 200));
    return run.stderr.split("\n")[0];
  };
  for (const user of ["ann:s3cret%2Fpw", `ann:${"s3cret".repeat(40)}`]) {
    const at = `https://${user}@acme.example`;
    for (const [args, said] of [
      [[`${at}:99999/`, "--json"], "Not a web address: https://...@acme.example:99999/"],
      [[`${at.replace("https:", "ftp:")}/`], "Not a web address: ftp://...@acme.example/"],
      [[`--url=${at}`], "Unknown option: --url=https://...@acme.example"],
      [[at, "--timeout", at], "--timeout takes 30 to 600 seconds"],
      [[at, "acme.example"], "Give one website address, for example: easyfontkit acme.com"],
      [[`https://${user}@update.googleapis.com/`], "https://update.googleapis.com/ is on update.googleapis.com, where"],
    ]) {
      const words = refused(args);
      assert.ok(words.startsWith(`easyfontkit: ${said}`), words);
    }
    assert.match(refused([`${at}/${"a".repeat(9000)}`]), /longer than the 8192 bytes easyfontkit takes: https:\/\/\.\.\.@acme\.example\/a+\.\.\.$/);
    // Given where a file's name is due, or beside one.
    assert.equal(refused([at.replace("https:", "https")]), "easyfontkit: Not a web address: ...@acme.example");
    for (const args of [["--params", at.replace("//", "/")], ["--params", at], ["--params-once", at], [`--params=${at}`], [at, "--params", "job.json"]]) refused(args);
    for (const [object, said] of [
      [{ url: [at] }, 'url takes the website\'s address as a text, not ["https://...@acme.example"]'],
      [{ url: "acme.example", json: at }, '--json takes true or false, not "https://...@acme.example"'],
      [{ url: "acme.example", timeout: { a: at } }, '--timeout takes a text or a finite number, not {"a":"https://...@acme.example"}'],
      [{ [at]: true }, "Unknown option: --https://...@acme.example"],
      [{ url: `${at}:99999` }, "Not a web address: https://...@acme.example:99999"],
    ]) assert.equal(refused(["--params", "-"], JSON.stringify(object)), `easyfontkit: ${said}`);
  }
  // One longer than what a refusal reads of a value, with a slash in it as a
  // password can be typed: all that was read of the address is left out.
  const at = `https://ann:pw/${"s3cret".repeat(90)}@acme.example`;
  for (const [object, said] of [
    [{ url: [at] }, 'url takes the website\'s address as a text, not ["https://...'],
    [{ url: "acme.example", json: at }, '--json takes true or false, not "https://...'],
  ]) assert.equal(refused(["--params", "-"], JSON.stringify(object)), `easyfontkit: ${said}`);
  assert.equal(refused(["--params-once", at]), "easyfontkit: Cannot read https://...: no such file");
  // With a space in the password, and with no scheme.
  assert.equal(refused(["--params", "https://ann:a,s3cret x@acme.example/"]), "easyfontkit: Cannot read https://acme.example/: no such file");
  assert.equal(refused(["--params-once", "ann:s3cret@acme.example/"]), "easyfontkit: Cannot read ...@acme.example/: no such file");
});

// The address of the page asked for with the two in it, as a browser writes
// it, by which its server names it.
const addressOf = (req, two) => new URL(req.url, `http://${two}@${req.headers.host}`).href;

// A page that hands the address its server gave it on wherever a kit can take
// a word of it from: its title, a font's name, a font file's address and a
// style sheet's, in capital hex and in small, a request the kit does not let
// through and an address of another kind, both cut in the notes after 300
// characters.
const home = (address) => `<!doctype html><html><head><meta charset="utf-8"><title>Acme</title><link rel="stylesheet" href="/site.css"></head>
<body><h1>Acme</h1><p>Body text of the page.</p><button>Buy</button><pre>const a = 1;</pre>
<iframe src="ftp://eve:key@files.example/"></iframe>
<script>
  const own = ${JSON.stringify(address)};
  const large = encodeURIComponent(own);
  const small = large.replace(/%[0-9A-F]{2}/g, (hex) => hex.toLowerCase());
  document.title = own;
  document.head.append(Object.assign(document.createElement("style"), { textContent: \`
    @font-face { font-family: "\${own}"; src: url("/named.ttf?of=\${large}"); }
    @font-face { font-family: Gone; src: url("/gone.woff2?of=\${small}"); }
    @font-face { font-family: "Bad of http://bob:pw@bad.example/"; src: url("/bad.woff2?of=\${large}"); }
    h1 { font-family: "\${own}", Arial; }
    p { font-family: Gone, "\${own.replace("http:", "")}", Georgia; }
    button { font-family: "Bad of http://bob:pw@bad.example/", Georgia; }
    pre { font-family: Site, monospace; }\` }));
  document.head.append(Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/lost.css?of=" + small }));
  for (const length of [240, 285]) {
    document.body.append(Object.assign(document.createElement("img"), { src: "http://10.0.0.1/" + "x".repeat(length - 16) + own + "&" + own.replace("http:", "") }));
    document.body.append(Object.assign(document.createElement("iframe"), { src: "mailto:?body=" + "y".repeat(length - 13) + own }));
  }
</script></body></html>`;

test("a site that asks for a user name and a password is read with those in the address given, and no file, no name and no line of the kit holds either, nor does a refusal of one of its pages", { skip: noBrowser, timeout: 240_000 }, async (t) => {
  const known = `Basic ${Buffer.from("ann:s3 cr@t").toString("base64")}`;
  // A font that hides its own name, so the kit names it, its key and its file
  // by the page's.
  const named = interAs({ names: { 1: "For use only on acme", 4: "For use only on acme", 6: "x" } });
  const routes = {
    "/": [200, "text/html", home],
    "/site.css": [200, "text/css", '@font-face { font-family: Site; src: url("/site.woff2"); }'],
    "/site.woff2": [200, "font/woff2", fixture("inter-latin-400.woff2")],
    "/named.ttf": [200, "font/ttf", named],
    "/bad.woff2": [200, "font/woff2", "no font"],
    "/check": [403, "text/html", (address) => `<title>Just a moment, ${address.slice(7)}${"x".repeat(90)}</title><h1>Wait</h1>`],
    "/blank": [200, "text/html", `<h1>Bye</h1><script>setTimeout(() => (location.href = "about:blank"), 200)</script>`],
  };
  const server = http.createServer((req, res) => {
    if (req.headers.authorization !== known) return res.writeHead(401, { "www-authenticate": 'Basic realm="Acme"' }).end("no");
    const at = req.url.split("?")[0];
    // No answer at all.
    if (at === "/lost.css") return res.destroy();
    const [status, type, body] = routes[at] || [404, "text/html", "<h1>None</h1>"];
    res.writeHead(status, { "content-type": type }).end(typeof body === "function" ? body(addressOf(req, "ann:s3%20cr%40t")) : body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-told-"));
  t.after(() => {
    server.closeAllConnections();
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  });
  const bare = `http://127.0.0.1:${server.address().port}`;
  const signed = bare.replace("//", "//ann:s3%20cr%40t@");
  // The two, in any of the ways, whole or the start of them, and the other
  // site's.
  const holds = /ann(?:\W|%|s3|$)|s3(?:\W|%|20|cr)|cr(?:@|%|40)|eve:|key@/i;
  const lines = [];
  const dir = path.join(parent, "kit");
  const made = await makeFontKit(`${signed}/`, { dir, log: (one) => lines.push(one) });
  const { kit } = made;
  assert.equal(kit.url, `${bare}/`);
  assert.ok(lines.includes(`Opening ${bare}/`), lines.join("\n"));
  const names = fs.readdirSync(dir, { recursive: true }).map(String);
  assert.equal(names.filter((name) => /^files[\\/]/.test(name)).length, 2, names.join(" "));
  const texts = [["the names", names.join("\n")], ["the lines", lines.join("\n")], ["the kit", JSON.stringify(kit)], ["the summary", summary(made)], ...["fonts.json", "FONTS.md", "fonts.css"].map((name) => [name, fs.readFileSync(path.join(dir, name), "utf8")])];
  for (const [what, text] of texts) assert.doesNotMatch(text, holds, what);

  // The rest of each is there: the font named by the page's address, with its
  // file, the files' addresses and what the notes say.
  const heading = kit.families.find((family) => family.roles.includes("heading"));
  assert.deepEqual([heading.cssNames, kit.roles.heading.stack, heading.files.length], [[`${bare}/`], `"${bare}/", Arial`, 1]);
  assert.equal(heading.files[0].url, `${bare}/named.ttf?of=${encodeURIComponent(`${bare}/`)}`);
  assert.match(kit.roles.body.stack, new RegExp(`^Gone, "//127\\.0\\.0\\.1:\\d+/", Georgia$`));
  const notes = kit.notes.join("\n");
  assert.ok(notes.includes(`${bare}/lost.css?of=http%3a%2f%2f127.0.0.1`), notes);
  // The page's own words stay in what the kit says the page has; a line of
  // the kit's own holds no address with the two, whoever's they are.
  assert.ok(kit.roles.button.stack.startsWith('"Bad of http://bob:pw@bad.example/"'), kit.roles.button.stack);
  assert.match(notes, /because Bad of http:\/\/bad.example\/'s file/);
  assert.ok(notes.includes("The page tried to open ftp://files.example/, which is not a web address"), notes);
  assert.ok(notes.includes(`${"y".repeat(227)}${bare}/, which`), notes);
  assert.ok(notes.includes(`${"y".repeat(272)}${bare}/`.slice(0, 287)), notes);
  assert.ok(notes.includes(`While easyfontkit read ${bare}/, the browser asked for http://10.0.0.1/${"x".repeat(224)}${bare}/&${bare.slice(5)}/, which`), notes);

  for (const [at, said] of [
    ["/none", `${bare}/none answered with an error, HTTP 404 Not Found, so no kit was made.`],
    ["/check", `${bare}/check answered with a bot check ("Just a moment, 127.0.0.1:`],
    ["/blank", `${bare}/blank moved itself on to about:blank`],
  ]) {
    await assert.rejects(makeFontKit(`${signed}${at}`, { dir: path.join(parent, "none") }), (err) => {
      assert.ok(err.message.startsWith(said), err.message);
      assert.doesNotMatch(`${err.message}${err.stack}`, holds);
      return true;
    });
  }
  // With another password the site does not let the browser in.
  await assert.rejects(makeFontKit(`${bare.replace("//", "//ann:other@")}/`, { dir: path.join(parent, "none") }), { message: new RegExp(`^${bare}/ answered with an error, HTTP 401 Unauthorized, so no kit was made\\.`) });
});

test("an address that shares another one is read, told and opened again as it was given, and a user name and a password with letters that end one there are told nowhere, however the page hands them on", { skip: noBrowser, timeout: 240_000 }, async (t) => {
  const asked = [];
  const known = `Basic ${Buffer.from("ann+x:p,w;a&b+c").toString("base64")}`;
  const server = http.createServer((req, res) => {
    if (req.headers.authorization !== known) return res.writeHead(401, { "www-authenticate": 'Basic realm="Acme"' }).end("no");
    asked.push(req.url);
    if (req.url.startsWith("/lost.css")) return res.destroy();
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><html><head><title>Acme</title></head><body><h1>Acme</h1><p>Body text of the page.</p>
      <script>
        const own = ${JSON.stringify(addressOf(req, "ann+x:p,w;a&b+c"))};
        document.title = "Acme at " + own;
        const form = new URLSearchParams({ of: own }).toString();
        for (const of of ["of=" + encodeURIComponent(own), form, "of=" + encodeURIComponent(encodeURIComponent(own))]) document.head.append(Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/lost.css?" + of }));
        document.body.append(Object.assign(document.createElement("img"), { src: "http://10.0.0.1/a.png?" + form }));
      </script></body></html>`);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-told-"));
  t.after(() => {
    server.closeAllConnections();
    server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  });
  const bare = `http://127.0.0.1:${server.address().port}`;
  const signed = bare.replace("//", "//ann+x:p,w;a&b+c@");
  const shared = "/share?text=https%3A%2F%2Facme.com%20by%20%40acme&via=@acme";
  for (const [name, given] of [["given", `${signed}${shared}`], ["again", ""]]) {
    const lines = [];
    const dir = path.join(parent, name);
    // Again from the address the first kit names, with the two put back.
    const from = given || JSON.parse(fs.readFileSync(path.join(parent, "given", "fonts.json"), "utf8")).url.replace("//", "//ann+x:p,w;a&b+c@");
    asked.length = 0;
    const { kit } = await makeFontKit(from, { dir, log: (one) => lines.push(one) });
    assert.equal(kit.url, `${bare}${shared}`);
    assert.ok(asked.includes(shared), asked.join("\n"));
    assert.ok(lines.includes(`Opening ${bare}${shared}`), lines.join("\n"));
    const notes = kit.notes.join("\n");
    for (const of of [encodeURIComponent(`${bare}${shared}`), encodeURIComponent(encodeURIComponent(`${bare}${shared}`))]) assert.ok(notes.includes(`/lost.css?of=${of}`), `${of}\n${notes}`);
    const names = fs.readdirSync(dir, { recursive: true }).map(String);
    for (const [what, text] of [["the names", names.join("\n")], ["the lines", lines.join("\n")], ["the kit", JSON.stringify(kit)], ...["fonts.json", "FONTS.md", "fonts.css"].map((file) => [file, fs.readFileSync(path.join(dir, file), "utf8")])]) assert.doesNotMatch(text, /ann(?:\+|%)|p(?:,|%(?:25)*2C)w|b(?:\+|%(?:25)*2B)c/i, `${name}: ${what}`);
  }
});
