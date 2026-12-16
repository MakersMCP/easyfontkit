"use strict";

// Loaded with --require before the CLI: a stand-in for lib/kit.js whose
// makeFontKit writes down what the run gave it, the address, the folder,
// whether the files are saved and the time, as JSON in the file CALLED
// names, then fails with "called", so a test sees what a run makes of its
// options with no browser. Its normalizeUrl gives the address as it is.
// With --json the failure comes on stdout as JSON too, so that switch is
// seen as well.

const fs = require("node:fs");
const path = require("node:path");

const lib = path.resolve(__dirname, "../../skills/easyfontkit/scripts/lib/kit.js");
const makeFontKit = async (url, { dir, files, timeLimit } = {}) => {
  fs.writeFileSync(process.env.CALLED, JSON.stringify({ url, dir: dir === undefined ? null : dir, files, timeLimit }));
  throw new Error("called");
};
require.cache[lib] = { id: lib, filename: lib, loaded: true, children: [], exports: { makeFontKit, normalizeUrl: (url) => url, stopRuns: () => [] } };
