"use strict";

// Loaded with --require before the kit: once the process ends, writes to
// the file USED_LOG names what it took, as JSON: `ms`, the time its main
// thread ran (plain-pass.js), `rss`, the most memory it held, in bytes, and
// `pass`, the time one plain pass over a text of USED_LENGTH characters, as
// long as the one the kit was given, took in this process right after, by
// which a test holds `ms`. The memory is read before that pass, which makes
// a text of its own.

const fs = require("node:fs");
const { ownMs, plainPass } = require("./plain-pass");

process.on("exit", () => {
  const ms = ownMs();
  const rss = process.resourceUsage().maxRSS * 1024;
  fs.writeFileSync(process.env.USED_LOG, JSON.stringify({ ms, rss, pass: plainPass(Number(process.env.USED_LENGTH)) }));
});
