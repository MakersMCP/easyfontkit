"use strict";

// The address a run is given, judged by its text alone: the check opens
// nothing, looks no name up and reads no file. So build() in easyfontkit.js
// makes it with the other checks of the values, before any work, and a
// program that judges a run's parameters with build(), as makersmcp and
// MakersMCP-Api do before any job, refuses what the run refuses
// (test/build.test.js). makeFontKit() reads it again for the address it
// opens (lib/kit.js).

const { cut } = require("./params");

// "acme.com", "www.acme.com/pricing" and "https://acme.com" all mean a web
// address; anything that is not http(s) is refused, the text given cut
// after 100 characters, as the parameters can bring one of 8192 bytes
// (easyfontkit.js writes the message on one line). An empty one is refused
// with an address for an example, not a run, as it can come from the
// command line or from the parameters. The URL standard gives every http
// and https address a host, so an address with none, as https://:80, is
// refused as one the standard does not read.
function normalizeUrl(raw) {
  const text = String(raw || "").trim();
  if (!text) throw new Error("Give a website address, such as acme.com");
  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    throw new Error(`Not a web address: ${cut(text)}`);
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error(`Not a web address: ${cut(text)}`);
  return url.href;
}

module.exports = { normalizeUrl };
