"use strict";

// The kit's signin.js: the user name and the password of an address, as the
// browser is given them. The file is the same in every kit that opens a site
// in a browser, as signin.js is: a change to one is a change to all.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const LIB = [["skills", require("../package.json").name, "scripts", "lib"], ["src"]].map((at) => path.join(__dirname, "..", ...at, "signin.js")).find((file) => fs.existsSync(file));
const { signIns } = require(LIB);

const question = (requestId, origin, source = "Server") => ({ requestId, request: { url: `${origin}/` }, authChallenge: { source, origin, scheme: "basic", realm: "Acme" } });
const NONE = { response: "Default" };

test("an address is opened without its user name and its password, and one with neither as it is written", () => {
  const all = signIns();
  for (const address of ["https://acme.com", "HTTPS://Acme.com/a b?x=1#y", "acme.com", "", "about:blank", "data:text/html,a@b", "file:///home/ann:pw@x", "ftp://ann:pw@acme.com/", "https://acme.com/@ann:pw@x"]) assert.equal(all.openAs(address), address);
  assert.equal(all.any, false);
  assert.deepEqual(all.patterns, []);
  assert.deepEqual(all.answer(question("1", "https://acme.com")), NONE);
  assert.equal(all.openAs("https://ann:pw@staging.acme.com:443/pricing?a=b#top"), "https://staging.acme.com/pricing?a=b#top");
  assert.equal(all.openAs("http://ann@127.0.0.1:3000"), "http://127.0.0.1:3000/");
  assert.equal(all.openAs("http://:pw@[::1]:8080/x"), "http://[::1]:8080/x");
  assert.equal(all.any, true);
  assert.deepEqual(all.answer(question("2", "https://staging.acme.com")), { response: "ProvideCredentials", username: "ann", password: "pw" });
  assert.deepEqual(all.answer(question("3", "http://127.0.0.1:3000")), { response: "ProvideCredentials", username: "ann", password: "" });
  assert.deepEqual(all.answer(question("4", "http://[::1]:8080")), { response: "ProvideCredentials", username: "", password: "pw" });
});

test("all that is asked of each site the two are held for is held for the kit, by the site's scheme, host and port", () => {
  const all = signIns();
  all.openAs("https://acme.com/");
  all.openAs("https://ann:pw@staging.acme.com:443/pricing");
  all.openAs("https://ann:pw@staging.acme.com/");
  all.openAs("http://ann:pw@[::1]:8080/x");
  assert.deepEqual(all.patterns, ["https://staging.acme.com/*", "http://[::1]:8080/*", "https://[::1]:8080/*"].map((urlPattern) => ({ urlPattern, requestStage: "Request" })));
});

test("the two of an http address are held for its host at https as well, on the port it names or on 443, and those of an https one for https alone", () => {
  const given = { response: "ProvideCredentials", username: "ann", password: "pw" };
  for (const [address, held, not] of [
    ["http://ann:pw@staging.acme.dev/a", ["http://staging.acme.dev", "https://staging.acme.dev"], ["https://staging.acme.dev:80", "https://acme.dev", "http://staging.acme.dev:443"]],
    ["http://ann:pw@staging.acme.dev:8080/", ["http://staging.acme.dev:8080", "https://staging.acme.dev:8080"], ["https://staging.acme.dev", "http://staging.acme.dev"]],
    ["https://ann:pw@staging.acme.dev/", ["https://staging.acme.dev"], ["http://staging.acme.dev", "http://staging.acme.dev:443"]],
  ]) {
    const all = signIns();
    all.openAs(address);
    for (const origin of held) assert.deepEqual(all.answer(question(`own ${origin}`, origin)), given, `${address} at ${origin}`);
    for (const origin of not) assert.deepEqual(all.answer(question(`other ${origin}`, origin)), NONE, `${address} at ${origin}`);
  }
});

test("a site gets its own alone, once for each request, and no other scheme, host, port or proxy gets them", () => {
  const all = signIns();
  all.openAs("https://ann:pw@staging.acme.com/");
  for (const origin of ["http://staging.acme.com", "https://acme.com", "https://staging.acme.com:8443", "https://staging.acme.com.evil.example", "null", ""]) assert.deepEqual(all.answer(question(`other ${origin}`, origin)), NONE, origin);
  assert.deepEqual(all.answer(question("proxy", "https://staging.acme.com", "Proxy")), NONE);
  assert.deepEqual(all.answer({ requestId: "bare" }), NONE);
  const given = { response: "ProvideCredentials", username: "ann", password: "pw" };
  assert.deepEqual(all.answer(question("1", "https://staging.acme.com")), given);
  // A second question for the same request says that the two were wrong.
  assert.deepEqual(all.answer(question("1", "https://staging.acme.com")), NONE);
  assert.deepEqual(all.answer(question("2", "https://staging.acme.com")), given);
  // Another address of the site with others in it: those from then on.
  all.openAs("https://bob:else@staging.acme.com/x");
  assert.deepEqual(all.answer(question("3", "https://staging.acme.com")), { response: "ProvideCredentials", username: "bob", password: "else" });
  // Another browser has none of them.
  assert.deepEqual(signIns().answer(question("4", "https://staging.acme.com")), NONE);
});

test("an escape in the two is the character it stands for, and what is no UTF-8 stays as it is written", () => {
  for (const [written, meant] of [["p%40ss%3Aword", "p@ss:word"], ["a%2Fb%3fc%23d", "a/b?c#d"], ["100%", "100%"], ["100%25", "100%"], ["%2540", "%40"], ["caf%C3%A9", "café"], ["café", "café"], ["%E9t%C3%A9", "%E9té"], ["a%20b", "a b"], ["%0A%7F", "%0A%7F"], ["Zq7'har%zz", "Zq7'har%zz"]]) {
    const all = signIns();
    all.openAs(`https://ann:${written}@acme.com/`);
    assert.equal(all.answer(question("1", "https://acme.com")).password, meant, written);
  }
});
