"use strict";

// No value a run is given reaches a shell. The package starts every program
// by spawn or spawnSync, its arguments as a list, with no shell between: one
// would read a file named `$(touch x).mp4` as an order. This file is the
// same in every kit of MakersMCP.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const TAKEN = new Set(["spawn", "spawnSync"]);

// The one shell a kit starts: easyscreenshotkit's process gives its place to
// one that ends with its exit code, a number of its own, and tries it once
// before (address.js, endPastLookups).
const KNOWN = [
  'const SHELL = "/bin/sh";',
  'spawnSync(SHELL, ["-c", "exit 7"], {',
  'process.execve(SHELL, ["sh", "-c", `exit ${code}`], {});',
];

// The ways to a shell in a script's text, comment lines left out: a name of
// child_process past the two, however it is reached, the option that puts a
// shell between, a shell as the program, by its name or by the setting that
// names one, and a process handed over.
function ways(text) {
  let code = text.replace(/^\s*(?:\/\/|\/?\*).*$/gm, "");
  for (const line of KNOWN) code = code.replace(line, "");
  const named = (all, names) => (names.split(",").every((name) => TAKEN.has(name.trim())) ? "" : all);
  code = code
    .replace(/const \{([^{}:]*)\} = require\(["'](?:node:)?child_process["']\);/g, named)
    .replace(/import \{([^{}]*)\} from ["'](?:node:)?child_process["'];/g, named)
    .replace(/require\(["'](?:node:)?child_process["']\)\.(?:spawn|spawnSync)\(/g, "");
  const found = [];
  const look = (what, pattern) => {
    for (const [seen] of code.matchAll(pattern)) found.push(`${what}: ${seen.trim()}`);
  };
  look("child_process", /[^\n]*["'`](?:node:)?child_process["'`][^\n]*/g);
  look("child_process", /process\s*\.\s*binding\b[^\n]*/g);
  look("shell option", /\bshell["']?\s*:(?!\s*false\b)[^\n]*/g);
  look("shell option", /[{,]\s*shell\s*[,}]/g);
  look("shell option", /\.\s*shell\s*=[^=][^\n]*/g);
  look("shell as the program", /["'`](?:(?:\/usr)?\/bin\/)(?:ba|da|z|k|tc|c|fi)?sh["'`]/g);
  look("shell as the program", /["'`](?:sh|bash|zsh|ksh|cmd|powershell|pwsh)(?:\.exe)?["'`]/gi);
  look("shell as the program", /\b(?:SHELL|ComSpec|COMSPEC)\b/g);
  look("process handed over", /process\s*\.\s*execve\s*\([^\n]*/g);
  return found;
}

test("each way to a shell is told, and a program started by its name with a list is not", () => {
  const right = [
    'const { spawn } = require("child_process");\nspawn("ffmpeg", ["-i", file], { stdio: "ignore" });',
    'const { spawn, spawnSync } = require("node:child_process");',
    'import { spawn, spawnSync } from "node:child_process";',
    'const r = require("node:child_process").spawnSync(program, ["-version"], { shell: false });',
    '// a shell: true in a comment, and require("child_process").exec(line)\n * shell: true',
    '"--pad <what>  a color like \'#0f172a\' (quoted, or the shell drops it)"',
    `${KNOWN[0]}\nif (${KNOWN[1]} env: {} }).status !== 7) return;\n${KNOWN[2]}`,
  ];
  for (const text of right) assert.deepEqual(ways(text), [], text);
  const wrong = [
    'const { exec } = require("child_process");',
    'const { spawn, execSync } = require("node:child_process");',
    'const { spawn: start } = require("node:child_process");',
    'const cp = require("node:child_process");\ncp.exec(`ffmpeg -i ${file}`);',
    'require("child_process").execFile(program, list);',
    'import { spawn, exec } from "node:child_process";',
    'import * as programs from "node:child_process";',
    'const { exec } = process.getBuiltinModule("child_process");',
    'process.binding("spawn_sync").spawn({});',
    'spawn(line, { shell: true });',
    'spawn(line, [], { stdio: "pipe", shell: process.platform === "win32" });',
    'spawn(line, [], { shell });',
    "options.shell = true;",
    'spawn("sh", ["-c", line]);',
    'spawnSync("/bin/bash", ["-c", line]);',
    'spawn("cmd.exe", ["/c", line]);',
    "spawn(process.env.ComSpec, list);",
    'process.execve("/usr/bin/env", ["env", line], {});',
    `${KNOWN[0]}\n${KNOWN[1]} env: {} });\nprocess.execve(SHELL, ["sh", "-c", line], {});`,
    `${KNOWN[0]}\n${KNOWN[1]} env: {} });\n${KNOWN[2]}\nspawnSync(SHELL, ["-c", line], {});`,
  ];
  for (const text of wrong) assert.notDeepEqual(ways(text), [], text);
});

test("the package's code has no way to a shell", () => {
  const { files, bin } = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const scripts = [];
  const add = (name) => {
    const at = path.join(ROOT, name);
    if (fs.statSync(at).isDirectory()) for (const one of fs.readdirSync(at)) add(path.join(name, one));
    else if (/\.[cm]?js$/.test(name)) scripts.push(path.normalize(name));
  };
  files.forEach(add);
  for (const name of Object.values(bin)) assert.ok(scripts.includes(path.normalize(name)), `${name} is not among ${scripts.length} scripts`);
  assert.ok(scripts.length > 5, scripts.join(", "));
  for (const name of scripts) assert.deepEqual(ways(fs.readFileSync(path.join(ROOT, name), "utf8")), [], name);
});
