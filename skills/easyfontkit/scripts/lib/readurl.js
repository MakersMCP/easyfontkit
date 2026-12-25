"use strict";

// How the kit reads an address, in one place for each file that does: the
// one given (address.js), each one a run opens (rule.js), each one a style
// sheet names (scan.js) and each one it tells of (signed.js). It opens
// nothing and looks no name up.

const { domainToASCII, domainToUnicode } = require("url");

// Whether a host has a label of broken punycode: one that starts with xn--
// and does not decode to a name that is written back as that label, as
// xn--a, xn--, xn--zz, or xn--a-, which decodes to a. Node.js releases read
// such a host differently, and the browser reads them all: the kit reads
// each as no address, the one given and every other (rule.js), whatever
// Node.js it runs on.
const brokenPunycode = (host) =>
  String(host)
    .split(".")
    .some((label) => {
      if (!/^xn--/i.test(label)) return false;
      const name = domainToUnicode(label);
      return !name || /^xn--/i.test(name) || domainToASCII(name) !== label.toLowerCase();
    });

// Whether an address has more than so many letters past ASCII in its host,
// written out or percent coded. The parser's time over them grows with the
// square of their number: one host of 60,000 took it over a second, and a
// style sheet can name as many of them as it likes.
function longHost(raw, most) {
  const text = String(raw);
  if (text.length <= most) return false;
  // The parser leaves out a tab and a line break wherever one stands.
  const [, site = ""] = /^[\0-\x20]*(?:(?:https?|wss?|ftp):[/\\]*|[/\\]{2,})([^/\\?#]*)/i.exec(text.replace(/[\t\n\r]/g, "")) || [];
  const letters = site.slice(site.lastIndexOf("@") + 1).match(/[^\x21-\x7e]|%[89a-f]/gi) || [];
  return letters.length > most;
}

// A web address as the URL parser here reads it, or null for one it cannot
// read: one whose host has a label of broken punycode is not read either, nor
// one with more such letters in its host than the 8192 bytes of the longest
// address given hold.
const GIVEN_MOST = 4_096;
function readUrl(raw) {
  if (longHost(raw, GIVEN_MOST)) return null;
  let url;
  try {
    url = new URL(String(raw));
  } catch {
    return null;
  }
  return brokenPunycode(url.hostname) ? null : url;
}

module.exports = { brokenPunycode, longHost, readUrl };
