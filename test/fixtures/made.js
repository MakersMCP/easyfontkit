"use strict";

// Loaded with --require before the CLI: a stand-in for lib/kit.js whose
// makeFontKit gives a kit of no fonts at once, opening nothing, starting
// nothing and writing nothing, so a run that gets past its parameters ends
// with 0 and its summary on stdout, as a run of another kit that makes
// nothing ends. Its normalizeUrl gives the address as it is.

const path = require("node:path");

const lib = path.resolve(__dirname, "../../skills/easyfontkit/scripts/lib/kit.js");
const makeFontKit = async (url, { dir } = {}) => ({ dir: dir || "easyfontkit-acme.example", kit: { version: 1, url: "https://acme.example/", roles: {}, families: [], notes: [] }, unread: 0 });
require.cache[lib] = { id: lib, filename: lib, loaded: true, children: [], exports: { makeFontKit, normalizeUrl: (url) => url, stopRuns: () => [] } };
