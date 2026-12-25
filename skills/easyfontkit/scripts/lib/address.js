"use strict";

// The address a run is given, judged by its text alone, and the folder it
// names by default: neither opens anything, looks a name up or reads a file.
// So build() in easyfontkit.js judges both with the other checks of the
// values, before any work, and a program that judges a run's parameters
// with build(), as makersmcp and MakersMCP-Api do before any job, refuses
// what the run refuses (test/build.test.js). makeFontKit() reads the address
// again for the one it opens, and names its folder by defaultFolder()
// (lib/kit.js).

const { cut } = require("./params");
const { readUrl } = require("./readurl");
const { unsigned, mistyped } = require("./signed");

// "acme.com", "www.acme.com/pricing" and "https://acme.com" all mean a web
// address; anything that is not http(s) is refused, and so is one typed with
// a slash or its colon short (signed.js mistyped), the text given without
// what can be a user name and a password in it (signed.js) and cut after 100
// characters, as the parameters can bring one of 8192 bytes (easyfontkit.js
// writes the message on one line). An empty one is refused
// with an address for an example, not a run, as it can come from the
// command line or from the parameters. The URL standard gives every http
// and https address a host, so an address with none, as https://:80, is
// refused as one the standard does not read, and so is one whose host has a
// label of broken punycode.
function normalizeUrl(raw) {
  const text = String(raw || "").trim();
  if (!text) throw new Error("Give a website address, such as acme.com");
  const url = mistyped(text) ? null : readUrl(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  if (!url || !/^https?:$/.test(url.protocol)) throw new Error(`Not a web address: ${cut(unsigned(text))}`);
  return url.href;
}

// The folder a run saves in when no --out is given, from `url`, an address
// normalizeUrl gave: easyfontkit- and the host without www., with a hyphen
// for each character but a to z, 0 to 9, a dot and a hyphen, as makersmcp
// names its own and easybrandkit its default one: the summary prints it,
// and a host can hold what a shell acts on, as [::1] a glob does. A host of
// another script is named in its xn-- form, as the address has it, so the
// name is ASCII alone.
function defaultFolder(url) {
  const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  return `easyfontkit-${host.replace(/[^a-z0-9.-]/g, "-")}`;
}

module.exports = { normalizeUrl, defaultFolder };
