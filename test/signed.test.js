"use strict";

// The kit's signed.js: an address with a user name and a password in it is
// told without the two, and an address with neither stays as it is, to the
// letter, as a run writes it into its files and opens it again. The file is
// the same in easybrandkit, easyfontkit and easyscreenshotkit, as signed.js is:
// a change to one is a change to all.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const { withoutUser, line, told, unsigned, mistyped, refusalTold, runWith } = require(path.join(__dirname, "..", "skills", require("../package.json").name, "scripts", "lib", "signed.js"));

const code = (text, times) => (times ? code(encodeURIComponent(text), times - 1) : text);

// Addresses that share another one, or hand one on, with an @ behind it that
// is somebody's name or mail address.
const SHARED = [
  "http://127.0.0.1:8/share?text=https%3A%2F%2Facme.com%20by%20%40acme",
  "http://127.0.0.1:8/share?text=https%3A%2F%2Facme.com+by+%40acme",
  "http://127.0.0.1:8/share?text=Read+https://acme.com+by+@acme",
  "http://127.0.0.1:8/s?u=https%3A%2F%2Facme.com&via=@acme",
  "http://127.0.0.1:8/s?u=https://acme.com&via=@acme",
  "http://127.0.0.1:8/s?u=https://acme.com,me@acme.com",
  "http://127.0.0.1:8/s?u=https%3A%2F%2Facme.com;me%40acme.com",
  "http://127.0.0.1:8/s?u=https%3A%2F%2Facme.com%2C%40b",
  "http://127.0.0.1:8/s?u=https%3A%2F%2Facme.com%3B%40b",
  "http://127.0.0.1:8/s?u=https%3A%2F%2Facme.com%0A%40acme",
  "https://a.com/x?m=mailto://me@acme.com",
  "https://a.com/x?m=mailto%3A%2F%2Fme%40acme.com",
  "https://acme.com/@me",
  "https://acme.com?u=@me",
  "/share?u=https://acme.com&via=@acme",
  // A space in a query is coded by whatever reads the address.
  "http://127.0.0.1:8/share?text=https://acme.com%20by%20@acme",
  "http://127.0.0.1:8/share?text=https://acme.com:8080%20by%20@acme",
  "http://127.0.0.1:8/share?text=https%3A%2F%2Facme.com%3A8080%20by%20%40acme",
];

test("an address with no user name and no password stays as it is where another address in it is followed by an @, as a share link has it, also handed on in a third, percent coded", () => {
  for (const url of SHARED) {
    for (const text of [url, `http://127.0.0.1:8/login?next=${code(url, 1)}`, `http://127.0.0.1:8/login?next=${code(url, 2)}`]) {
      assert.equal(withoutUser(text), text);
      assert.equal(line(`Opening ${text}`), `Opening ${text}`);
      assert.equal(told({ url: text }).url, text);
      assert.equal(told({ url: text }, "https://ann:s3cret@acme.example/").url, text);
    }
  }
});

test("the user name and the password of an address inside another go whether an @ follows it or not", () => {
  const share = (inner) => `http://127.0.0.1:8/share?text=${inner}`;
  for (const [given, gives] of [
    ["https%3A%2F%2Fann%3As3cret%40acme.com%20by%20%40acme", "https%3A%2F%2Facme.com%20by%20%40acme"],
    ["https%3A%2F%2Fann%3As3%2520cr%2540t%40acme.com+by+%40acme", "https%3A%2F%2Facme.com+by+%40acme"],
    ["https://ann:s3%20cr%40t@acme.com&via=@acme", "https://acme.com&via=@acme"],
    ["https%3A%2F%2Fann%40acme.com", "https%3A%2F%2Facme.com"],
  ]) assert.equal(withoutUser(share(given)), share(gives));
  // By itself, an address ends its user's part at a slash alone.
  assert.equal(line("Opening https://ann:p,w;x&y+z@acme.example/a"), "Opening https://acme.example/a");
});

test("the user name and the password of the address given are found with any letter in them, however often each is coded, in what a page says and, while its run goes on, in the run's own words", async () => {
  const signed = "https://ann%2Bx:p,w;a&b+c%20d%2Fe%40f@acme.example/";
  const bare = "https://acme.example/";
  const typed = "https://ann+x:p,w;a&b+c d/e@f@acme.example/";
  const forms = [0, 1, 2, 3].map((times) => [`/icon.png?of=${code(signed, times)}`, `/icon.png?of=${code(bare, times)}`]);
  forms.push(
    [`/icon.png?${new URLSearchParams({ of: signed })}`, `/icon.png?${new URLSearchParams({ of: bare })}`],
    [`/icon.png?${new URLSearchParams({ of: typed })}`, `/icon.png?${new URLSearchParams({ of: bare })}`],
    [`Read at ${typed}`, `Read at ${bare}`],
    [`Read at ${typed.slice(6)} or ${typed.slice(8)}`, `Read at ${bare.slice(6)} or ${bare.slice(8)}`],
  );
  for (const [text, gives] of forms) {
    assert.equal(told({ words: text }, signed).words, gives);
    assert.equal(withoutUser(`${signed.slice(0, -1)}${text.startsWith("/") ? text : "/"}`), `${bare.slice(0, -1)}${text.startsWith("/") ? gives : "/"}`);
  }
  // As it was given: with a scheme or without one, or read later in the run.
  for (const given of [[signed], [signed.slice(8)], []]) {
    await runWith(given, async (know) => {
      if (!given.length) know(signed);
      for (const [text, gives] of forms) assert.equal(line(`It asked for ${text}`), `It asked for ${gives}`);
    });
  }
  const [coded] = forms[1];
  assert.equal(line(coded), coded, "the run is over");
  await assert.rejects(runWith([signed], async () => Promise.reject(new Error(`No answer from ${coded}`))), (err) => err.message === `No answer from ${forms[1][1]}` && !/p%2Cw/.test(err.stack));
  // Coded where no program has to, as some code each letter that is no digit,
  // which a browser keeps so in the address it reads the page at.
  const each = "http://a%6En:s3k%2Drt%5Fv%2E%41@acme.example/";
  for (const times of [0, 1, 2, 3]) {
    for (const given of [each, "http://ann:s3k-rt_v.A@acme.example/"]) assert.equal(told(`Page ${code(given, times)}`, each), `Page ${code("http://acme.example/", times)}`);
  }
  // Whom an address writes to is no user name, nor is a page of the site.
  for (const given of ["mailto:team@acme.example", "sip:team@acme.example", "/@team", "#team@acme.example"]) await runWith([given], async () => assert.equal(line(`${given} is not a page`), `${given} is not a page`));
  // A long one, all of letters a program codes, and words made to take long.
  const long = `https://ann:${"p,;!".repeat(2000)}@acme.example/`;
  assert.equal(told(`${long} ${encodeURIComponent(long)}`, long), `https://acme.example/ ${encodeURIComponent("https://acme.example/")}`);
  const started = process.cpuUsage();
  for (const text of [`${"25".repeat(200_000)}@`, `%${"25".repeat(200_000)}@`, `//${"%2525".repeat(80_000)}@`, `x/https://${"a:%2".repeat(100_000)}`, `/https://a${"/https://a".repeat(50_000)}@`, `${"%252525".repeat(50_000)}@`, `x/https://${"a%20".repeat(50_000)}@`]) line(told(text, "https://ann:p%25%25w@acme.example/", "https://ann@acme.example/"));
  const { user, system } = process.cpuUsage(started);
  assert.ok(user + system < 5_000_000, `${user + system} µs`);
});

test("a call that is refused is told without the user name and the password of an address in it, one typed with a slash or its colon short too, and one that was quoted already stays as it is", () => {
  for (const [text, gives] of [
    ["http:/ann:s3cret@acme.example/", "http:/...@acme.example/"],
    ["http:\\\\ann:s3cret@acme.example/", "http:\\\\...@acme.example/"],
    ["https//ann:s3cret@acme.example/", "...@acme.example/"],
    ["http://ann:s3/cret@acme.example/", "http://...@acme.example/"],
    ["http://ann:s3cret@acme.example/", "http://acme.example/"],
    ["http://ann:s3cret@acme.example", "http://acme.example"],
    ["https://acme.example/@ann", "https://acme.example/@ann"],
    ["http://ann:s3c,ret x@acme.example/", "http://acme.example/"],
    ["http://ann:s3c'ret y@x@acme.example/a", "http://acme.example/a"],
    ["ann:s3cret@acme.example/", "...@acme.example/"],
    ["ann:s3c/ret, x@127.0.0.1:9", "...@127.0.0.1:9"],
    // No user name and no password.
    ["acme.example:8080/@ann", "acme.example:8080/@ann"],
    ["mailto:ann@acme.example", "mailto:ann@acme.example"],
    ["ann@acme.example", "ann@acme.example"],
    ["Mail: ann@acme.example", "Mail: ann@acme.example"],
    ["a:not([href='x@y'])", "a:not([href='x@y'])"],
  ]) {
    assert.equal(mistyped(text), /^https?(:[/\\](?!\/)|\/)/.test(text), text);
    assert.equal(refusalTold(`Cannot read ${text}: no such file`, ["--params", text]), `Cannot read ${gives}: no such file`);
    assert.equal(refusalTold(`Cannot read ${text}: no such file`, [`--params=${text}`]), `Cannot read ${gives}: no such file`);
  }
  // Cut before the @ that ends them, with a space in them or no scheme before.
  for (const start of ["https://", "https:/", "https//", ""]) {
    const text = `${start}ann:s3c ret${"x".repeat(200)}@acme.example/`;
    assert.equal(refusalTold(`Cannot read ${text.slice(0, 100)}...: no such file`, ["--params", text]), `Cannot read ${start.includes(":") ? start : ""}...: no such file`);
  }
  // A value of 60 MB, as the parameters can hold.
  for (const [start, letter] of [["ann:", "x"], ["https://ann:", " "]]) {
    const text = `${start}${letter.repeat(60_000_000)}@acme.example/`;
    assert.equal(refusalTold(`Not one: ${text.slice(0, 100)}...`, [text]), `Not one: ${start.replace("ann:", "")}...`);
  }
  const quoted = `Not a web address: ${unsigned("http://ann:s3/cret@acme.example/")}`;
  assert.equal(refusalTold(quoted, ["http://ann:s3/cret@acme.example/"]), quoted);
  assert.equal(withoutUser("http://...@acme.example/"), "http://...@acme.example/");
  assert.equal(refusalTold('Unknown option: --url=https://ann:s3cr..., and "https://acme.example/a..."', ["--url=https://ann:s3cret@acme.example"]), 'Unknown option: --url=https://..., and "https://..."');
  assert.equal(refusalTold("Cannot read https://acme.example/a...", ["https://acme.example/a/b"]), "Cannot read https://acme.example/a...");
});
