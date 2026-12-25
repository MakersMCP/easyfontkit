"use strict";

// The purity fixture of the MakersMCP kits, the same file in each of them.
// It loads a kit's main script in this process of its own, not as main, as
// makersmcp and MakersMCP-Api load it to judge a call before any job, and
// then runs its build() over each call of a corpus, read by readObject()
// from an object or by readArgv() from a command line. It prints, as one
// JSON object, what the load and the build did and what they changed, and
// ends the process itself. Usage: node pure.js <script> <corpus.json>, the
// corpus a JSON list of {"object": {...}} and {"argv": [...]}.
//
// Acts, noted at load and in the build, and in the build stubbed to throw:
// - a call or a construction of any function of fs and fs/promises, os,
//   net, tls, http, https, http2, dns, dgram, child_process, cluster,
//   worker_threads, inspector, v8, tty, trace_events, timers and module,
//   those a getter gives too, as fs.ReadStream, and of the random ones of
//   crypto, of the Web Crypto and of Math, and the Web Crypto's keys;
// - fetch, WebSocket and EventSource, and undici's global dispatcher;
// - every read or change of process.env, of a name, of its keys or of all
//   of it, and the reads of the environment that go round it: os, child
//   processes, process.binding and the time zone and the language of the
//   machine, which Date's local time, Intl and the toLocale and
//   localeCompare methods read;
// - the process's listeners, events (but those Node emits itself), end,
//   signals, ids, folder (its read too), umask, native code, warnings,
//   reports, memory, clock and pid, its argv, its writes to stdout and
//   stderr, and every timer and queued task;
// - the clock: Date.now, a Date of now and performance.now, and the
//   machine as navigator gives it;
// - in the build, a module loaded or resolved, by require, require.resolve,
//   process.getBuiltinModule or import();
// - a build whose promise has not settled once its own work is done, as it
//   waits on something outside the call.
// Work a load or a build leaves queued, as a promise's then, runs in its
// phase, a turn of the event loop after it. At load, Node's own module
// loader reads the script's files and resolves its modules, and that is no
// act.
//
// State, compared before and after the load and after the build: every
// own property, its symbols too, of the global object, of each built-in
// constructor and its prototype and of the hidden intrinsics, of the
// modules above, of the module loader, of process and of its stdout and
// stderr, so a property put on Array.prototype, a replaced JSON.parse or a
// changed Error.stackTraceLimit shows; and process.title, its exit code,
// argv, folder, umask and environment, the listeners of process and of its
// stdout and stderr, and the handles it holds open, by kind. Where the kit
// leaves a handle open, which would keep the process, the fixture says so
// on stderr and ends it; where the kit changed something the fixture reads
// so that it cannot finish, it says that and ends with code 3.

const fs = require("node:fs");
const Module = require("node:module");

const [script, corpusFile] = process.argv.slice(2);
const corpus = JSON.parse(fs.readFileSync(corpusFile, "utf8"));
// The fixture's own ways out and reads, taken before anything is watched.
const writeSync = fs.writeSync;
const bytesOf = Buffer.from;
const waitOn = Atomics.wait;
const still = new Int32Array(new SharedArrayBuffer(4));
const exit = process.exit;
const cwd = process.cwd;
const umask = process.umask;
const env = process.env;
const setImmediateOwn = setImmediate;
// JSON as the fixture's own, as a kit may change the global's.
const { parse: parseJson, stringify: json } = JSON;
// A stub's throw in work a load or a build left queued, as a promise's
// then, has been noted as its act: it ends nothing here.
for (const event of ["unhandledRejection", "uncaughtException"]) process.on(event, () => {});

const STUB = "PURE STUB ";
let phase = "setup";
const acts = [];

// Whether a call comes from Node's own module loader, as require reads and
// resolves the script's files while it loads: a frame of the loader on the
// stack before any frame of code of the script's, each frame by where its
// code is, a file of the script's, Node's own (node:) or V8's
// (<anonymous>), not by its function's name.
function fromLoader() {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 100;
  const stack = String(new Error().stack || "");
  Error.stackTraceLimit = limit;
  for (const frame of stack.split("\n").slice(1)) {
    const where = (/\(([^()]*)\)$/.exec(frame) || [])[1] || frame.replace(/^\s*at\s+/, "");
    if (where.startsWith(__filename)) continue;
    if (where.startsWith("node:internal/modules/")) return true;
    if (!where.startsWith("node:") && where !== "<anonymous>" && where !== "native") return false;
  }
  return false;
}

// Whether a call comes from Node's own code: by the first frame of the
// stack outside this file.
function fromNode() {
  const frames = String(new Error().stack || "").split("\n").slice(1);
  const caller = frames.map((frame) => (/\(([^()]*)\)$/.exec(frame) || [])[1] || frame.replace(/^\s*at\s+/, "")).find((where) => !where.startsWith(__filename)) || "";
  return caller.startsWith("node:");
}

// An act: noted at load, but for the loader's own, and in the build noted
// and refused. An end of the process is refused at load too, so the
// fixture lives to say so.
function act(what, ends = false) {
  if (phase === "load" && !fromLoader()) {
    acts.push(`load: ${what}`);
    if (ends) throw new Error(`${STUB}${what}`);
  } else if (phase === "build") {
    acts.push(`build: ${what}`);
    throw new Error(`${STUB}${what}`);
  }
}

const shown = (args) => (typeof args[0] === "string" ? `(${args[0].slice(0, 60)})` : typeof args[0] === "number" ? `(${args[0]})` : "()");

// Each function `target` holds or inherits under `keys`, all of its own by
// default, a function a getter gives too, as fs.ReadStream, and each
// function such a function holds, replaced on `target` by one that notes
// each call and each construction as an act. A function two modules share
// is watched once.
const proxies = new WeakMap();
function watch(label, target, keys = Reflect.ownKeys(target), ends = false) {
  for (const key of keys) {
    const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
    let fn;
    try {
      fn = !descriptor ? target[key] : "value" in descriptor ? descriptor.value : descriptor.get && descriptor.get.call(target);
    } catch {
      continue;
    }
    if (typeof fn !== "function" || (descriptor && !descriptor.writable && !descriptor.configurable)) continue;
    const name = `${label}.${String(key)}`;
    if (!proxies.has(fn)) {
      const proxy = new Proxy(fn, {
        apply(to, self, args) {
          // Node emits the process's events itself, as a rejection a
          // stub's throw left unhandled: the kit's own emits are its acts.
          if (!(name === "process.emit" && fromNode())) act(`${name}${shown(args)}`, ends);
          return Reflect.apply(to, self, args);
        },
        construct(to, args, made) {
          act(`new ${name}${shown(args)}`, ends);
          return Reflect.construct(to, args, made === proxy ? to : made);
        },
      });
      proxies.set(fn, proxy);
      proxies.set(proxy, proxy);
      watch(name, fn, Reflect.ownKeys(fn).filter((inner) => inner !== "prototype" && inner !== "constructor"), ends);
    }
    Reflect.defineProperty(target, key, descriptor && "value" in descriptor ? { ...descriptor, value: proxies.get(fn) } : { value: proxies.get(fn), writable: true, configurable: true, enumerable: Boolean(descriptor && descriptor.enumerable) });
  }
}

// Node warns where a property it calls deprecated is read, as Node 24 does
// of fs.F_OK, and writes the warning a turn later, which would stand as an
// act of the load. The reads the fixture itself makes to set up, from here
// to the first snapshot, give none; one the script reads does.
const deprecations = Reflect.getOwnPropertyDescriptor(process, "noDeprecation");
process.noDeprecation = true;

// The globals and the properties of process that Node makes when first
// read, read now, so that a script reading one changes nothing here; but
// stdin, which would open a handle of its own.
for (const key of Reflect.ownKeys(globalThis)) {
  try {
    void globalThis[key];
  } catch {
    // A global that throws when read is left as it is.
  }
}
for (const key of Reflect.ownKeys(process)) {
  if (key === "stdin") continue;
  try {
    void process[key];
  } catch {
    // As above.
  }
}

// The modules that reach outside the process or read the machine.
const MODULES = ["os", "net", "tls", "http", "https", "http2", "dns", "dgram", "child_process", "cluster", "worker_threads", "inspector", "v8", "tty", "trace_events", "timers", "timers/promises"];
const modules = new Map([["fs", fs], ["fs/promises", fs.promises], ["dns/promises", require("node:dns").promises], ["module", Module], ...MODULES.map((name) => [name, require(`node:${name}`)])]);
for (const [name, target] of modules) watch(name, target);
const crypto = require("node:crypto");
watch("crypto", crypto, Reflect.ownKeys(crypto).filter((key) => typeof key === "string" && /random|generate|^p?rng$/i.test(key)));
watch("crypto.webcrypto", globalThis.crypto, ["getRandomValues", "randomUUID"]);
watch("crypto.subtle", globalThis.crypto.subtle, ["generateKey"]);
watch("Math", Math, ["random"]);

// The network's globals, and the ways out of undici's global dispatcher,
// which fetch uses and which the snapshot below holds in its place.
watch("globalThis", globalThis, ["fetch", "WebSocket", "EventSource"]);
const dispatcher = globalThis[Symbol.for("undici.globalDispatcher.1")];
if (dispatcher && typeof dispatcher === "object") watch("undici", dispatcher, ["dispatch", "compose", "request", "stream", "pipeline", "upgrade", "connect"]);

// The process: its listeners and events, its end and signals, its ids,
// folder, umask, native code, warnings, reports, memory and clock, its
// queued tasks, and the reads of its pid, ppid, argv and execArgv.
watch("process", process, ["on", "addListener", "once", "prependListener", "prependOnceListener", "off", "removeListener", "removeAllListeners", "setMaxListeners", "emit", "chdir", "cwd", "umask", "dlopen", "binding", "_linkedBinding", "emitWarning", "setuid", "setgid", "seteuid", "setegid", "setgroups", "initgroups", "getuid", "geteuid", "getgid", "getegid", "getgroups", "setSourceMapsEnabled", "setUncaughtExceptionCaptureCallback", "nextTick", "hrtime", "uptime", "cpuUsage", "memoryUsage", "resourceUsage", "availableMemory", "constrainedMemory", "loadEnvFile", "getBuiltinModule", "getActiveResourcesInfo", "ref", "unref"]);
watch("process", process, ["exit", "reallyExit", "kill", "abort"], true);
watch("process.report", process.report, ["getReport", "writeReport"]);
for (const key of ["pid", "ppid", "argv", "execArgv"]) {
  let value = process[key];
  Object.defineProperty(process, key, {
    configurable: true,
    enumerable: true,
    get() {
      act(`process.${key} read`);
      return value;
    },
    set(next) {
      act(`process.${key} set`);
      value = next;
    },
  });
}
for (const [label, stream] of [["process.stdout", process.stdout], ["process.stderr", process.stderr]]) {
  for (const key of ["write", "end"]) {
    stream[key] = function () {
      act(`${label}.${key}`);
      // Nothing reaches the fixture's own stdout but its report.
      return key === "write" ? true : this;
    };
  }
}
watch("globalThis", globalThis, ["setTimeout", "setInterval", "setImmediate", "queueMicrotask"]);

// The clock, and the time zone and the language of the machine.
const RealDate = Date;
watch("Date", RealDate, ["now", "parse"]);
watch("Date.prototype", RealDate.prototype, ["getDate", "getDay", "getFullYear", "getHours", "getMinutes", "getMonth", "getTimezoneOffset", "getYear", "setDate", "setFullYear", "setHours", "setMinutes", "setMonth", "setYear", "toDateString", "toString", "toTimeString", "toLocaleString", "toLocaleDateString", "toLocaleTimeString"]);
const LocalDate = new Proxy(RealDate, {
  apply(to, self, args) {
    act("Date()");
    return Reflect.apply(to, self, args);
  },
  construct(to, args, made) {
    // Now, or a time read in the machine's own time zone.
    if (args.length !== 1 || typeof args[0] === "string") act(`new Date${shown(args)}`);
    return Reflect.construct(to, args, made === LocalDate ? to : made);
  },
});
globalThis.Date = LocalDate;
watch("performance", performance, ["now"]);
// The machine as navigator gives it: its processors, language and system.
for (const key of ["hardwareConcurrency", "language", "languages", "platform", "userAgent"]) {
  if (!(key in navigator)) continue;
  const read = () => Reflect.get(Object.getPrototypeOf(navigator), key, navigator);
  Object.defineProperty(navigator, key, {
    configurable: true,
    enumerable: true,
    get() {
      act(`navigator.${key} read`);
      return read();
    },
  });
}
watch("Intl", Intl);
watch("String.prototype", String.prototype, ["localeCompare", "toLocaleLowerCase", "toLocaleUpperCase"]);
for (const [label, prototype] of [["Number.prototype", Number.prototype], ["BigInt.prototype", BigInt.prototype], ["Array.prototype", Array.prototype]]) watch(label, prototype, ["toLocaleString"]);

// Every read and change of process.env, through any of its traps.
Object.defineProperty(process, "env", {
  configurable: true,
  enumerable: true,
  writable: true,
  value: new Proxy(env, {
    get(to, key) {
      if (typeof key === "string") act(`process.env.${key} read`);
      return Reflect.get(to, key);
    },
    has(to, key) {
      if (typeof key === "string") act(`process.env.${key} asked`);
      return Reflect.has(to, key);
    },
    ownKeys(to) {
      act("process.env listed");
      return Reflect.ownKeys(to);
    },
    getOwnPropertyDescriptor(to, key) {
      if (typeof key === "string") act(`process.env.${key} read`);
      return Reflect.getOwnPropertyDescriptor(to, key);
    },
    set(to, key, value) {
      act(`process.env.${String(key)} set`);
      return Reflect.set(to, key, value);
    },
    defineProperty(to, key, descriptor) {
      act(`process.env.${String(key)} set`);
      return Reflect.defineProperty(to, key, descriptor);
    },
    deleteProperty(to, key) {
      act(`process.env.${String(key)} removed`);
      return Reflect.deleteProperty(to, key);
    },
  }),
});

// A module loaded or resolved in the build, by require or import(), which
// reaches the disk or loads code: Module's own functions above catch
// require and require.resolve, and these hooks import() too.
if (typeof Module.registerHooks === "function") {
  Module.registerHooks({
    resolve(specifier, context, next) {
      if (phase === "build") act(`module resolved(${String(specifier).slice(0, 60)})`);
      return next(specifier, context);
    },
  });
}

// The objects whose own properties are watched: the global object, each
// value it holds and its prototype, the constructors a namespace such as
// Intl holds, the hidden intrinsics, the modules above, the module loader,
// and process with its stdout and stderr.
const watched = new Map();
const keep = (name, value) => {
  if (value === null || (typeof value !== "object" && typeof value !== "function") || [...watched.values()].includes(value)) return;
  watched.set(name, value);
  const prototype = typeof value === "function" && Reflect.getOwnPropertyDescriptor(value, "prototype");
  if (prototype && prototype.value && typeof prototype.value === "object") keep(`${name}.prototype`, prototype.value);
};
keep("globalThis", globalThis);
for (const key of Reflect.ownKeys(globalThis)) {
  const descriptor = Reflect.getOwnPropertyDescriptor(globalThis, key);
  const value = descriptor && ("value" in descriptor ? descriptor.value : globalThis[key]);
  keep(String(key), value);
  // By its descriptors, so that no getter runs, as process.stdin's would
  // open a handle of its own.
  if (value && typeof value === "object") {
    for (const inner of Reflect.ownKeys(value)) {
      const held = Reflect.getOwnPropertyDescriptor(value, inner);
      if (held && typeof held.value === "function") keep(`${String(key)}.${String(inner)}`, held.value);
    }
  }
}
const generator = Object.getPrototypeOf(function* () {});
const asyncGenerator = Object.getPrototypeOf(async function* () {});
const arrayIterator = Object.getPrototypeOf([][Symbol.iterator]());
for (const [name, value] of Object.entries({
  "%TypedArray%": Object.getPrototypeOf(Int8Array),
  "%AsyncFunction%": Object.getPrototypeOf(async () => {}).constructor,
  "%GeneratorFunction%": generator.constructor,
  "%Generator%": generator,
  "%GeneratorPrototype%": generator.prototype,
  "%AsyncGeneratorFunction%": asyncGenerator.constructor,
  "%AsyncGenerator%": asyncGenerator,
  "%AsyncGeneratorPrototype%": asyncGenerator.prototype,
  "%IteratorPrototype%": Object.getPrototypeOf(arrayIterator),
  "%AsyncIteratorPrototype%": Object.getPrototypeOf(asyncGenerator.prototype),
  "%ArrayIteratorPrototype%": arrayIterator,
  "%StringIteratorPrototype%": Object.getPrototypeOf(""[Symbol.iterator]()),
  "%MapIteratorPrototype%": Object.getPrototypeOf(new Map()[Symbol.iterator]()),
  "%SetIteratorPrototype%": Object.getPrototypeOf(new Set()[Symbol.iterator]()),
  "%RegExpStringIteratorPrototype%": Object.getPrototypeOf(/a/[Symbol.matchAll]("")),
})) keep(name, value);
for (const [name, target] of modules) keep(`module ${name}`, target);
keep("Module.prototype", Module.prototype);
keep("Module._extensions", Module._extensions);
keep("process", process);
keep("process.stdout", process.stdout);
keep("process.stderr", process.stderr);

const FIELDS = ["value", "get", "set", "writable", "enumerable", "configurable"];
const listeners = (emitter) => emitter.eventNames().map((name) => `${String(name)}:${emitter.listenerCount(name)}`);
// What every watched object holds, and the state of the process, read
// without an act.
function snapshot() {
  const at = phase;
  phase = "snapshot";
  const objects = new Map([...watched].map(([name, target]) => [name, new Map(Reflect.ownKeys(target).map((key) => [key, Reflect.getOwnPropertyDescriptor(target, key)]))]));
  const values = {
    "process.title": process.title,
    "process.exitCode": process.exitCode,
    "process.argv": json(process.argv),
    "process.execArgv": json(process.execArgv),
    "process.cwd()": Reflect.apply(cwd, process, []),
    "process.umask()": Reflect.apply(umask, process, []),
    "process.env": json(Object.entries(env).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
    listeners: json([process, process.stdout, process.stderr].map(listeners)),
    handles: json(process.getActiveResourcesInfo().sort()),
  };
  phase = at;
  return { objects, values };
}
function changes(before, after) {
  const found = [];
  for (const [name, own] of after.objects) {
    const was = before.objects.get(name);
    for (const key of new Set([...was.keys(), ...own.keys()])) {
      const a = was.get(key);
      const b = own.get(key);
      if (!a || !b || FIELDS.some((field) => !Object.is(a[field], b[field]))) found.push(`${name}.${String(key)}`);
    }
  }
  for (const [name, value] of Object.entries(after.values)) if (name !== "handles" && !Object.is(before.values[name], value)) found.push(name);
  const [opened, closed] = [handlesLess(after, before), handlesLess(before, after)];
  if (opened.length) found.push(`handles opened: ${opened.join(", ")}`);
  if (closed.length) found.push(`handles closed: ${closed.join(", ")}`);
  return [...new Set(found)];
}
// The handles of one snapshot that another has not, by kind, as many times
// as they are more.
function handlesLess(of, than) {
  const left = parseJson(than.values.handles);
  return parseJson(of.values.handles).filter((kind) => {
    const at = left.indexOf(kind);
    if (at < 0) return true;
    left.splice(at, 1);
    return false;
  });
}

// One turn of the event loop, by the fixture's own setImmediate: work a
// load or a build left queued, as a promise's then, runs in its phase, and
// a build's promise that has not settled by then waits on something
// outside the call, as a timer or a file, which no build does.
const turn = () => new Promise((resolve) => setImmediateOwn(resolve));
const UNSETTLED = Symbol("unsettled");

// A value as the report gives it: as JSON writes it, a bigint as text.
const text = (value) => json(value, (key, inner) => (typeof inner === "bigint" ? `${inner}n` : inner));

if (deprecations) Reflect.defineProperty(process, "noDeprecation", deprecations);
else delete process.noDeprecation;
const before = snapshot();
phase = "load";
let kit;
let loadError;
try {
  kit = require(script);
} catch (err) {
  loadError = String(err && err.message);
}
(async () => {
  await turn();
  phase = "setup";
  const loaded = snapshot();
  const loadActs = acts.splice(0);
  const outcomes = [];
  if (kit && typeof kit.build === "function") {
    for (const { object, argv } of corpus) {
      phase = "build";
      let outcome;
      try {
        let built = kit.build(object !== undefined ? kit.readObject(object) : kit.readArgv(argv));
        if (built && typeof built.then === "function") built = await Promise.race([built, turn().then(() => UNSETTLED)]);
        if (built === UNSETTLED) {
          acts.push("build: a promise not settled once the build's own work was done");
          outcome = { unsettled: true };
        } else {
          outcome = { taken: text(built) };
        }
      } catch (err) {
        outcome = { refused: String(err && err.message) };
      }
      await turn();
      phase = "setup";
      outcomes.push(outcome);
    }
  }
  const built = snapshot();
  phase = "report";
  const report = {
    exports: kit ? Object.keys(kit) : [],
    loadError,
    load: { acts: loadActs, changed: changes(before, loaded) },
    build: { acts: acts.splice(0), changed: changes(loaded, built), outcomes },
  };
  // Once process.stdout was looked at, its pipe takes what fits and no more,
  // 146,176 bytes on Linux, so the rest follows as the reader empties it.
  const said = bytesOf(`${json(report)}\n`);
  for (let at = 0; at < said.length; ) {
    try {
      at += writeSync(1, said, at);
    } catch (err) {
      if (!err || err.code !== "EAGAIN") throw err;
      waitOn(still, 0, 0, 5);
    }
  }
  // A handle the kit left open would keep the process; the fixture ends it
  // itself, and says so.
  const open = handlesLess(built, before);
  if (open.length) writeSync(2, `pure.js: the kit left ${open.length === 1 ? "a handle" : `${open.length} handles`} open (${open.join(", ")}), so the fixture ends the process itself\n`);
  exit.call(process, 0);
})().catch((err) => {
  // As where the kit changed something the fixture itself reads.
  writeSync(2, `pure.js: the fixture could not finish its report, as the kit changed what it reads: ${err && err.stack}\n`);
  exit.call(process, 3);
});
