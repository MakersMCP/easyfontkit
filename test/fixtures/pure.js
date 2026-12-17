"use strict";

// Run as a program with the kit's main script's path, and a corpus as JSON
// on stdin, a list of { object } and { argv }: loads the main script as a
// module, not as a program, as makersmcp and MakersMCP-Api load it to judge
// a run's parameters before any job, with every way out of the values
// watched, then judges each item of the corpus with readObject() or
// readArgv() and build(), with those ways made to throw. Writes to stdout,
// as JSON: `modules`, the files loading it loaded, by their path from the
// script's folder; `loadChanged`, what loading it changed in the process
// (its listeners, its handles and timers, its exit code, its title, its
// folder and its globals); `buildChanged`, what judging changed there;
// `modulesInBuild`, the files judging loaded; `reached`, each watched way
// the script took while it loaded or judged, with the frame that took it;
// and `judged`, each item's options, or its refusal's words and the exit
// code the program gives that refusal, 1 or 2.

const fs = require("node:fs");
const path = require("node:path");

const script = process.argv[2];
const corpus = JSON.parse(fs.readFileSync(0, "utf8"));
const { writeSync } = fs;
const exit = process.exit;

let phase = "load";
const reached = [];

// The frame that took a watched way: the one after the watcher's own.
function caller() {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 4;
  const frame = (new Error().stack || "").split("\n")[3] || "";
  Error.stackTraceLimit = limit;
  return frame.trim();
}
// Node's own code, which a way the script takes can run, as os.tmpdir()
// reads TMPDIR: the way itself is watched.
const nodes = (frame) => /\(node:|^at node:/.test(frame);

function reach(what, from) {
  reached.push({ phase, what, from });
  if (phase === "build") throw new Error(`reached outside the values: ${what}`);
}

// Every function of the modules that reach a file, the network, another
// program, another thread or the system. Node's loader reads a module's
// file through fs as require loads it, which is the loading itself, seen in
// require.cache below, while the script loads; while it judges, that read
// is a way out too.
for (const [name, target] of [
  ["fs", fs],
  ["fs.promises", fs.promises],
  ["net", require("node:net")],
  ["tls", require("node:tls")],
  ["http", require("node:http")],
  ["https", require("node:https")],
  ["http2", require("node:http2")],
  ["dns", require("node:dns")],
  ["dns.promises", require("node:dns").promises],
  ["dgram", require("node:dgram")],
  ["child_process", require("node:child_process")],
  ["worker_threads", require("node:worker_threads")],
  ["os", require("node:os")],
  ["timers", require("node:timers")],
]) {
  for (const key of Object.keys(target)) {
    const fn = target[key];
    if (typeof fn !== "function" || /^[A-Z]/.test(key)) continue;
    const watched = function (...args) {
      const from = caller();
      if (phase === "build" || !from.includes("node:internal/modules/")) reach(`${name}.${key}()`, from);
      return fn.apply(this, args);
    };
    Object.assign(watched, fn);
    target[key] = watched;
  }
}

// The process's own ways: its listeners, its end, signals, its folder, its
// timers, and its streams, which a run's main touches first thing.
for (const key of ["on", "addListener", "once", "prependListener", "prependOnceListener", "off", "removeListener", "removeAllListeners", "emit", "kill", "exit", "reallyExit", "abort", "chdir", "umask", "nextTick", "emitWarning", "setUncaughtExceptionCaptureCallback"]) {
  const fn = process[key];
  if (typeof fn !== "function") continue;
  process[key] = function (...args) {
    const from = caller();
    if (!nodes(from)) reach(`process.${key}(${typeof args[0] === "string" || typeof args[0] === "number" ? args[0] : ""})`, from);
    return fn.apply(this, args);
  };
}
for (const key of ["setTimeout", "setInterval", "setImmediate", "queueMicrotask"]) {
  const fn = globalThis[key];
  globalThis[key] = function (...args) {
    const from = caller();
    if (!nodes(from)) reach(`${key}()`, from);
    return fn.apply(this, args);
  };
}
for (const key of ["stdin", "stdout", "stderr"]) {
  const descriptor = Object.getOwnPropertyDescriptor(process, key);
  Object.defineProperty(process, key, {
    configurable: true,
    enumerable: descriptor.enumerable,
    get() {
      const from = caller();
      if (!nodes(from)) reach(`process.${key}`, from);
      return descriptor.get ? descriptor.get.call(process) : descriptor.value;
    },
  });
}

// The environment: each name read, asked for or listed, and each change.
const env = process.env;
const watchedEnv = (what, from) => {
  if (!nodes(from)) reach(what, from);
};
Object.defineProperty(process, "env", {
  configurable: true,
  enumerable: true,
  writable: true,
  value: new Proxy(env, {
    get(target, key) {
      if (typeof key === "string") watchedEnv(`process.env.${key}`, caller());
      return Reflect.get(target, key);
    },
    has(target, key) {
      if (typeof key === "string") watchedEnv(`"${key}" in process.env`, caller());
      return Reflect.has(target, key);
    },
    ownKeys(target) {
      watchedEnv("the names in process.env", caller());
      return Reflect.ownKeys(target);
    },
    getOwnPropertyDescriptor(target, key) {
      if (typeof key === "string") watchedEnv(`process.env.${key}`, caller());
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
    set(target, key, value) {
      watchedEnv(`process.env.${String(key)} set`, caller());
      return Reflect.set(target, key, value);
    },
    deleteProperty(target, key) {
      watchedEnv(`process.env.${String(key)} removed`, caller());
      return Reflect.deleteProperty(target, key);
    },
    defineProperty(target, key, descriptor) {
      watchedEnv(`process.env.${String(key)} set`, caller());
      return Reflect.defineProperty(target, key, descriptor);
    },
  }),
});

const snapshot = () => ({
  listeners: process.eventNames().map((name) => `${String(name)} ${process.listenerCount(name)}`),
  resources: process.getActiveResourcesInfo(),
  exitCode: process.exitCode === undefined ? null : process.exitCode,
  title: process.title,
  cwd: process.cwd(),
  globals: Object.getOwnPropertyNames(globalThis).sort(),
});
const changes = (a, b) => Object.fromEntries(Object.keys(a).filter((key) => JSON.stringify(a[key]) !== JSON.stringify(b[key])).map((key) => [key, { before: a[key], after: b[key] }]));
const fromScript = (file) => path.relative(path.dirname(script), file).split(path.sep).join("/");

const before = snapshot();
const cached = new Set(Object.keys(require.cache));
let kit = null;
let loadError = null;
try {
  kit = require(script);
} catch (err) {
  loadError = String((err && err.message) || err);
}
const loaded = Object.keys(require.cache).filter((file) => !cached.has(file));
const afterLoad = snapshot();

phase = "build";
const judged = corpus.map(({ object, argv }) => {
  try {
    return { taken: kit.build(argv ? kit.readArgv(argv) : kit.readObject(object)) };
  } catch (err) {
    return { refused: String((err && err.message) || err), exitCode: err && err.exitCode === 1 ? 1 : 2 };
  }
});
const modulesInBuild = Object.keys(require.cache).filter((file) => !cached.has(file) && !loaded.includes(file));
const afterBuild = snapshot();
phase = "report";

const report = Buffer.from(
  `${JSON.stringify({
    loadError,
    modules: loaded.map(fromScript).sort(),
    loadChanged: changes(before, afterLoad),
    buildChanged: changes(afterLoad, afterBuild),
    modulesInBuild: modulesInBuild.map(fromScript),
    reached,
    judged,
  })}\n`,
);
for (let at = 0; at < report.length; ) at += writeSync(1, report, at, report.length - at);
exit.call(process, 0);
