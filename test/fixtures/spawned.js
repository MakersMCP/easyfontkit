"use strict";

// Loaded with --require before the kit: each time the run starts a program,
// through any of child_process's ways, or looks at a name on the disk, by
// any of the calls below that a run makes for its folder, its fonts, its
// other files and their real names, notes whether the file SPAWNED_WATCH
// names is still there, a line in the file SPAWNED_LOG names. A
// --params-once file has to be gone before the first.

const fs = require("node:fs");
const path = require("node:path");
const cp = require("node:child_process");

const watch = process.env.SPAWNED_WATCH;
const log = process.env.SPAWNED_LOG;
const note = (name, what) => fs.appendFileSync(log, `${fs.existsSync(watch) ? "there" : "gone"} ${name} ${JSON.stringify(String(what))}\n`);
for (const name of ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync", "fork"]) {
  const original = cp[name];
  cp[name] = function (...args) {
    note(name, args[0]);
    return original.apply(this, args);
  };
}
// The looks at the file of parameters itself are not among these, nor
// are those Node makes to load the kit's modules: every other look at a
// name, a folder's real name among them, is.
const kit = __dirname.replace(/test[\\/]fixtures$/, "skills");
// The removal's own looks at the private name it moves the file to
// (lib/params.js removeFile()) are the file of parameters too.
const aside = path.join(path.dirname(watch), `.${path.basename(watch)}.params-`);
const noted = (what) => what !== log && what !== watch && !what.startsWith(aside) && !what.startsWith(kit);
for (const name of ["existsSync", "statSync", "lstatSync", "readdirSync", "opendirSync", "mkdirSync", "mkdtempSync", "accessSync", "readFileSync", "writeFileSync", "renameSync", "rmSync", "readlinkSync", "realpathSync"]) {
  const original = fs[name];
  fs[name] = function (...args) {
    const what = String(args[0]);
    if (noted(what)) note(name, what);
    return original.apply(this, args);
  };
  if (name === "realpathSync") {
    const native = original.native;
    fs.realpathSync.native = function (...args) {
      const what = String(args[0]);
      if (noted(what)) note("realpathSync.native", what);
      return native.apply(this, args);
    };
  }
}
