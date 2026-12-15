"use strict";

// Loaded with --require before the kit: each time the run starts a program,
// through any of child_process's ways, notes whether the file SPAWNED_WATCH
// names is still there, a line in the file SPAWNED_LOG names. A
// --params-once file has to be gone before the first.

const fs = require("node:fs");
const cp = require("node:child_process");

const watch = process.env.SPAWNED_WATCH;
const log = process.env.SPAWNED_LOG;
for (const name of ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync", "fork"]) {
  const original = cp[name];
  cp[name] = function (...args) {
    fs.appendFileSync(log, `${fs.existsSync(watch) ? "there" : "gone"} ${name} ${JSON.stringify(String(args[0]))}\n`);
    return original.apply(this, args);
  };
}
