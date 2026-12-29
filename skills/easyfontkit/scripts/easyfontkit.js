#!/usr/bin/env node
"use strict";

const os = require("os");
const path = require("path");
const version = require("./lib/version");
const { spellingAt, paramsForm, takeParams, removedWords, writeAll, endInTime, cut, cutJson } = require("./lib/params");
const { normalizeUrl, defaultFolder } = require("./lib/address");
const { oneLine, shortLine, toJson } = require("./lib/text");
const { unsigned, unsignedIn, cutBare, refusalTold } = require("./lib/signed");

const USAGE = `Usage: easyfontkit <url> [options]
       easyfontkit --params - | --params-once <file> | --params <file>

Reads a website the way a browser draws it and saves its fonts in one
folder: which font its headings, body text, buttons and code are drawn
with, the font files the page loads, how each one is licensed, and the
closest free font for each one that is not free. FONTS.md is for people
and coding agents, fonts.css for pages, fonts.json for tools.

A page that answers with an error status, like a 404, or that ends on an
address that cannot be opened or on about:blank gets no kit. The folder
has to be new, empty or hold an earlier kit, which a new run replaces once
the new kit is whole. A run that fails or is stopped leaves the folder as
it was.

The address given is opened whatever its host and port, a site on this
machine included, and so are the files on its scheme, host and port. Any
other address the browser asks for, a redirect, a frame, a font, a style, a
script or a page's data among them, is opened only on port 80 or 443, and
only when every address the kit's own lookup finds for its name is on the
public internet and none is this machine's own, as its system lists them,
or on the IPv6 network of one. All of it goes through a proxy of the kit's
own on 127.0.0.1, and a proxy the system or a setting such as HTTPS_PROXY
names is not used. MAKERSMCP_REFUSE_ADDRESSES, a comma list of IP addresses
and ranges such as 10.0.0.0/8, refuses those too, the address given
included.
A host whose name answers both with an address on the public internet and
with one the kit does not open away from the address given is not opened,
the address given included, with "on a host whose name answers with an
address on the public internet, <address>, and with one ...": to read such
a site, have the machine answer its name with the address you mean alone,
as a line in its hosts file does.

Options:
  --out <dir>      where to save (default: ./easyfontkit-<host>, named from
                   the host with a hyphen for each character but a to z,
                   0 to 9, a dot and a hyphen)
  --no-files       read the font files but do not save them
  --json           print fonts.json instead of a summary
  --timeout <s>    give up after this many seconds (default: 120)
  -h, --help       show this help
  -v, --version    show the version

The options can come as one JSON object instead, alone on the command
line: --params - reads it from stdin, --params-once <file> from a file it
removes once it takes the parameters, before any other work, leaving a
file it refuses as it was, and --params <file> from a file it keeps.
Its members are url, the address, and each option by its flag's name
without the two dashes, a switch as true or false, so {"url": "acme.com",
"out": "fonts/acme", "timeout": 240, "no-files": true} is acme.com --out
fonts/acme --timeout 240 --no-files.

Needs Node 22 or newer and Chrome, Chromium, Edge or Brave. Set CHROME_PATH
to pick the browser, by its whole path or a name on your PATH.`;

// Each option by its flag's name without the two dashes, as the parameters
// of --params name it too (see lib/params.js).
const VALUED_NAMES = ["out", "timeout"];
const SWITCH_NAMES = ["json", "no-files"];
const VALUED = new Set(VALUED_NAMES.map((name) => `--${name}`));
const SWITCHES = new Map(SWITCH_NAMES.map((name) => [`--${name}`, name]));
// An address is at most 8192 bytes, launch-film 0.3.5's bound for a page's
// address: the command line held a value to 128 KiB by itself, and the
// parameters hold one to 64 MiB.
const ADDRESS_MOST = 8192;
// The most easyfontkit takes in one name of a path, 255 characters of UTF-16,
// as NTFS counts them, on Linux too, and most disks take no more; ext4 takes
// 255 bytes, which no longer name fits in. The folder by default,
// easyfontkit-<host>, is named in ASCII alone, so both count it alike, and a
// host of 244 characters or more, as a name of the network can have, makes it
// longer.
// A name in --out, its last or one on the way, is held to the same here,
// where nothing on a disk is read; one its own disk does not take, as 256
// bytes in fewer characters on ext4, is told as the run looks at the folder,
// before any browser starts (lib/kit.js pastDisk()). Until 0.2.1 such a run
// went on once its parameters were taken, a --params-once file removed,
// and was refused as it looked at the folder.
const NAME_MOST = 255;
// The most Linux takes in a path, 4095 bytes, as PATH_MAX counts the NUL
// that ends it.
const WHOLE_MOST = 4095;
// The longest path easyfontkit makes inside the kit's folder, past the
// folder's own path: its part folder, .easyfontkit-part- with the process's
// id, of up to 10 digits, a hyphen and 8 hex digits, and in it
// earlier/files/ and the name of a font file of the earlier kit it moves
// aside, which a disk holds to 255 bytes (lib/kit.js makePart() and
// putInPlace()); the kit's own font files take shorter names (saveFiles()).
// A folder's path is held to what leaves room for that, 3787 bytes: until
// 0.2.1 the bound was 4096, and a run in a folder from about 3908 bytes, as
// for a site whose fonts have long names, failed in Node's own words,
// ENAMETOOLONG, once the page was read.
const OUT_ROOM = 1 + ".easyfontkit-part-".length + 10 + 1 + 8 + "/earlier/files/".length + NAME_MOST;
const PATH_MOST = WHOLE_MOST - OUT_ROOM;

// The two readers of options, the command line's words (readArgv) and the
// parameters' JSON object (readObject), fill one record: the raw values by
// option name, the switches, the addresses and the flags given, in order.
// build() checks that record and makes the options from it, so each value
// meets the same checks and the same words, and none goes back through a
// reader of words.
const record = (from) => ({ from, raw: new Map(), switches: new Set(), inputs: [], given: [], help: false, version: false });

function readArgv(argv) {
  const r = record("argv");
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const eq = arg.indexOf("=");
    const name = arg.startsWith("--") && eq > 0 ? arg.slice(0, eq) : arg;
    if (arg === "-h" || arg === "--help") r.help = true;
    else if (arg === "-v" || arg === "--version") r.version = true;
    // A Map of its own names, so --__proto__ or --constructor is no switch.
    else if (SWITCHES.has(arg)) {
      r.switches.add(SWITCHES.get(arg));
      r.given.push(arg);
    } else if (VALUED.has(name)) {
      // The next word, which is none when it is missing, empty or starts
      // with a dash; after the = the text as it is, which build refuses for
      // --out when it is empty.
      const value = name !== arg ? arg.slice(eq + 1) : argv[++i];
      if (name === arg && (!value || value.startsWith("-"))) throw new Error(`${name} needs a value`);
      r.raw.set(name.slice(2), value);
      r.given.push(name);
    } else if (arg.startsWith("-")) throw new Error(`Unknown option: ${cut(unsignedIn(arg))}`);
    else r.inputs.push(arg);
  }
  return r;
}

// What each member of the parameters takes: the address, an option's value
// or a switch. A Map, so __proto__, constructor and toString are no members
// (kit lessons 3.5).
const MEMBERS = new Map([["url", "url"], ...VALUED_NAMES.map((name) => [name, "valued"]), ...SWITCH_NAMES.map((name) => [name, "switch"])]);

// A value of the parameters as a message shows it: as JSON writes it, a
// number as JavaScript writes it, cut, and an address in it without its user
// name and password (lib/signed.js), which are taken out of its first 400
// characters before the cut, as that can fall before the @ that ends them.
const shown = (value) => (typeof value === "number" ? cut(String(value), 60) : cut(cutBare(unsignedIn(cutJson(value, 400))), 60));

function readObject(object) {
  const r = record("params");
  for (const [name, value] of Object.entries(object)) {
    if (name === "help" || name === "version") throw new Error(`--${name} is not an option of the parameters; see easyfontkit --${name}`);
    const kind = MEMBERS.get(name);
    if (!kind) throw new Error(/^-/.test(name) ? `Unknown option: ${cut(unsignedIn(name))}; the parameters name each option by its flag without the two dashes` : `Unknown option: --${cut(unsignedIn(name))}`);
    const label = kind === "url" ? name : `--${name}`;
    // A NUL ends a text for the system, and no address, folder or number
    // holds one.
    if (typeof value === "string" && value.includes("\0")) throw new Error(`${label} holds a NUL character, which no address, no folder's name and no option's value holds`);
    if (kind === "url") {
      if (typeof value !== "string") throw new Error(`url takes the website's address as a text, not ${shown(value)}`);
      r.inputs = [value];
    } else if (kind === "switch") {
      if (typeof value !== "boolean") throw new Error(`${label} takes true or false, not ${shown(value)}`);
      if (value) {
        r.switches.add(name);
        r.given.push(label);
      }
    } else {
      // --timeout takes a text or a finite number, --out a text, each read
      // as the flag's value is read: a number as JavaScript writes it.
      const number = name === "timeout" && typeof value === "number" && Number.isFinite(value);
      if (typeof value !== "string" && !number) throw new Error(`${label} takes ${name === "timeout" ? "a text or a finite number" : "a text"}, not ${shown(value)}`);
      r.raw.set(name, number ? String(value) : value);
      r.given.push(label);
    }
  }
  return r;
}

// The first character in the names of --out, as it is given, that Windows
// takes in no name, or undefined, as on every other system. What the path of
// a drive or a share starts with there, as C:\ and \\?\C:\, is no name.
function oddIn(out) {
  if (process.platform !== "win32") return undefined;
  const names = out.slice(path.win32.parse(out).root.length);
  return (/[<>:"|?*\u0000-\u001f]/.exec(names) || [])[0];
}

function build(r) {
  const raw = Object.assign(Object.create(null), Object.fromEntries(r.raw));
  // --out= with nothing after it is no folder, as --out with no word after
  // it is none; until 0.2.0 it meant the default folder.
  if (raw.out === "") throw new Error("--out needs a value");
  // Number() as the flag has always read it, so 0x40, 1e2 and " 60" are
  // numbers, and the range is held before --help and --version are.
  const timeout = raw.timeout !== undefined ? Number(raw.timeout) : 120;
  if (!(timeout >= 30 && timeout <= 600)) throw new Error("--timeout takes 30 to 600 seconds");
  const options = { help: r.help, version: r.version, json: r.switches.has("json"), files: !r.switches.has("no-files"), timeout };
  if (options.help || options.version) return options;
  // Bounded before any work, the address before it is parsed.
  const bytes = (value) => Buffer.byteLength(String(value));
  for (const input of r.inputs) if (bytes(input) > ADDRESS_MOST) throw new Error(`The website's address is ${bytes(input)} bytes, longer than the ${ADDRESS_MOST} bytes easyfontkit takes: ${cut(unsigned(input))}`);
  if (raw.out !== undefined && bytes(raw.out) > PATH_MOST) throw new Error(`--out takes a folder's path of up to ${PATH_MOST} bytes, as easyfontkit makes paths of up to ${OUT_ROOM} bytes more inside it and the system takes none longer than ${WHOLE_MOST}; pick a folder with a shorter path, as this one has ${bytes(raw.out)} bytes: ${cut(raw.out)}`);
  // An example run as the run itself came: a command line after flags, the
  // parameters' object after the parameters, which a reader writes to a file.
  if (r.inputs.length !== 1) throw new Error(`Give one website address, for example: ${r.from === "params" ? '{"url": "acme.com"}' : "easyfontkit acme.com"}`);
  // The address's form, which lib/address.js judges by its text alone,
  // opening nothing and looking no name up, comes after the other values'
  // checks, where main judged it until 0.2.1, and is refused with exit 1,
  // as the run has always refused it. The checks of the world, of the
  // folder and the browser, come once the parameters are taken (lib/kit.js
  // makeFontKit()).
  let address;
  try {
    address = normalizeUrl(r.inputs[0]);
  } catch (err) {
    err.exitCode = 1;
    throw err;
  }
  // With no --out, the folder is named from the host as the run names it
  // (lib/address.js defaultFolder()), and one of a longer name is refused
  // here, with exit 1, as the run refused it when it looked at it; so is an
  // --out that holds such a name.
  if (raw.out === undefined) {
    const name = defaultFolder(address);
    if (bytes(name) > NAME_MOST) throw Object.assign(new Error(`The folder by default, ${cut(name)}, would have a name of ${bytes(name)} bytes, longer than the ${NAME_MOST} a disk takes in one name. Pick a folder with --out.`), { exitCode: 1 });
  } else {
    // A name in --out as it is given, parted by the system's separators, \
    // and / on Windows, so the folder the run would start in, whose names a
    // disk took, is not looked at.
    const name = raw.out.split(path.sep === "\\" ? /[\\/]/ : "/").find((each) => each.length > NAME_MOST);
    if (name !== undefined) throw Object.assign(new Error(`--out holds a name of ${name.length} characters, ${cut(name)}, longer than the ${NAME_MOST} a disk takes in one name. Pick another folder with --out.`), { exitCode: 1 });
    const odd = oddIn(raw.out);
    if (odd !== undefined) throw Object.assign(new Error(`--out holds a name with ${odd < " " ? "a control character" : `a ${odd}`} in it, which Windows takes in no name. Pick another folder with --out.`), { exitCode: 1 });
  }
  return { ...options, out: raw.out, url: r.inputs[0] };
}

// The options a command line gives.
const parse = (argv) => build(readArgv(argv));

// An error with exit code 1 where the kit's folder, given or by default, is
// longer than PATH_MOST bytes as a whole path, with the folder easyfontkit
// runs in put before a relative one, or null: build() reads the value alone,
// so a short --out given from a deep folder went on to its browser and could
// fail in Node's own words once the page was read. Asked for as the
// parameters are taken, so a --params-once file stays where it is refused.
// So does one where the folder the run was started in cannot be put before a
// relative path, as one that was removed since (lib/kit.js startMessage()).
function folderTooLong({ out, url }) {
  const dir = out === undefined ? defaultFolder(normalizeUrl(url)) : out;
  let whole;
  try {
    whole = path.resolve(dir);
  } catch (err) {
    return Object.assign(new Error(require("./lib/kit").startMessage(err.code)), { exitCode: 1 });
  }
  const size = Buffer.byteLength(whole);
  if (size <= PATH_MOST) return null;
  const what = out === undefined ? `The folder by default, ${cut(dir)},` : `The folder --out gives, ${cut(dir)},`;
  const as = path.isAbsolute(dir) ? "as a whole path" : "once the folder easyfontkit runs in is put before it";
  return Object.assign(new Error(`${what} is ${size} bytes ${as}, and easyfontkit takes a folder's path of up to ${PATH_MOST}, as it makes paths of up to ${OUT_ROOM} bytes more inside it and the system takes none longer than ${WHOLE_MOST}. Pick a folder with a shorter path with --out.`), { exitCode: 1 });
}

// The folder as the summary names it: whole when it is, else from the
// folder the run was started in after ./, so no folder's name reads as an
// option, as -x/FONTS.md would to cat or head (kit lessons 3.19).
const fromStart = (dir) => (path.isAbsolute(dir) || /^\.\.?([\\/]|$)/.test(dir) ? dir : `./${dir}`);

const ROLE_LABELS = { heading: "Headings", body: "Body", button: "Buttons", code: "Code" };
const STATUS = { open: "open", commercial: "commercial", unknown: "license unknown", system: "system font" };

// unread: how many of the page's font files easyfontkit did not read, which
// the notes name. With no file in the kit, the Files line says how many
// they were, as the page did load them.
function summary({ dir, kit, unread = 0 }) {
  const byKey = new Map(kit.families.map((family) => [family.key, family]));
  const host = new URL(kit.url).hostname.replace(/^www\./, "");
  const lines = [`Saved the fonts of ${host} to ${fromStart(dir)}`, ""];
  for (const [role, info] of Object.entries(kit.roles)) {
    const family = byKey.get(info.key);
    const free = family.license.status === "open" && !family.system ? "" : family.free[0] ? `, free match: ${family.free[0].family}` : "";
    lines.push(`  ${ROLE_LABELS[role].padEnd(9)} ${info.family} ${info.weights.join(", ")} (${STATUS[family.license.status]}${free})`);
  }
  if (!Object.keys(kit.roles).length) lines.push("  No text found in headings, body text, buttons or code");
  const saved = kit.families.flatMap((family) => family.files).filter((file) => file.file);
  const all = kit.families.flatMap((family) => family.files);
  lines.push(`  Files     ${saved.length ? `${saved.length} font file${saved.length === 1 ? "" : "s"} in ${fromStart(dir)}/files` : all.length ? `${all.length} read, none saved` : unread ? `${unread} not read (see the notes)` : "none loaded"}`);
  for (const note of kit.notes) lines.push(`  Note      ${note}`);
  lines.push("", `Read ${fromStart(dir)}/FONTS.md for the licenses and the free matches.`);
  // Each line on its own line, a page's font names and its notes too, with
  // every character that acts on a terminal as ? (lib/text.js shortLine).
  return lines.map(shortLine).join("\n");
}

// Ctrl-C, Ctrl-\ (Ctrl-Break on Windows), a kill, a closed terminal, a timer
// or a limit on processor time while the page is read: the browser is killed
// and the process ends by the same signal, before the run has written
// anything, so the kit's folder is left as it was. A run whose page has
// crashed says that instead, as it failed for it: where a job is held to a
// memory limit, the system can stop the whole job right after it ends the
// page. Once the run has ended, with its kit in place or its failure said, a
// stop that comes then ends the process with the run's own exit code, 0 or 1,
// as it would have ended: a run whose page crashed says so at once and closes
// its browser after, which takes a few seconds, and main ends by its exit
// code once that is done (lib/kit.js makeFontKit()). The listeners stay until
// the process ends, so a second copy of the signal, as npm and makersmcp's
// supervisor pass one on, changes nothing. An error that ends the process
// kills the browser too.
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP", ...(process.platform === "win32" ? ["SIGBREAK"] : ["SIGQUIT", "SIGUSR2", "SIGALRM", "SIGXCPU"])];
// Raised again, these would write the whole process to a core file: the run
// ends with their code, 128 and the signal's number, instead.
const CORE = new Set(["SIGQUIT", "SIGXCPU"]);
let stopping = false;

// Written whole at once, as a signal ends the process next: a pipe a reader
// reads slowly refuses a write when it is full, and writeAll writes on
// until all of it went, giving up once the reader takes nothing for 10 s
// (lib/params.js). An error but EAGAIN, as when nobody reads any more, ends
// the writing.
function say(fd, text) {
  try {
    writeAll(fd, text);
  } catch {
    // Nobody is reading.
  }
}

function stopOnSignals(stopRuns) {
  for (const signal of SIGNALS) {
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      const stopped = stopRuns();
      if (!stopped.length) return void process.stdout.write("", () => process.exit(process.exitCode || 0));
      for (const run of stopped) say(2, `easyfontkit: ${oneLine(run.crashed || `stopped by ${signal}, so no kit was made.${run.earlier ? ` The earlier kit in ${run.dir} is as it was.` : ""}`)}\n`);
      for (const name of SIGNALS) process.removeAllListeners(name);
      const code = 128 + os.constants.signals[signal];
      const end = () => {
        require("./lib/rule").endPastLookups(code);
        process.exit(code);
      };
      if (CORE.has(signal)) end();
      try {
        process.kill(process.pid, signal);
      } catch {
        // Windows cannot raise every signal.
        process.exit(code);
      }
      // Only reached where that signal does not end a process, as the first
      // one of a container.
      setTimeout(end, 100);
    });
  }
  process.on("exit", () => stopRuns());
}

async function main() {
  // First, before any write: when a write to stdout or stderr fails, as
  // when whatever reads it went away (EPIPE: a pipe into head or true), a
  // terminal was closed (EIO) or the disk is full (ENOSPC, /dev/full), the
  // run goes on quietly to its end and ends with its own exit code, where
  // Node's trace of an unhandled error ended it half way. Touching both
  // streams also makes a pipe's descriptor not wait, as writeAll() needs to
  // give up on a reader that never reads (lib/params.js).
  for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
  const argv = process.argv.slice(2);
  let options;
  let form = null;
  // Asked for JSON by --json before any --, or by json in the parameters.
  let json = (argv.includes("--") ? argv.slice(0, argv.indexOf("--")) : argv).includes("--json");
  // A run made with one of the parameters' spellings, which a program or an
  // assistant writes: its refusals come without the usage of the flags.
  const params = spellingAt(argv, VALUED) >= 0;
  const { makeFontKit, stopRuns } = require("./lib/kit");
  // What the environment and the folder the run starts in give it, held
  // with the values' checks, after them: the temp folder's path, by its
  // length (lib/chrome.js), the kit's folder with the one the run starts in
  // before it (folderTooLong()), a CHROME_PATH that is a path but not a whole
  // one (lib/programs.js), and MAKERSMCP_REFUSE_ADDRESSES, a value of which
  // that does not parse would refuse nothing (lib/rule.js).
  const { tempTooLong } = require("./lib/chrome");
  const { browserRefused } = require("./lib/programs");
  const { refusedAddresses } = require("./lib/rule");
  const surroundings = (taken) => {
    if (taken.help || taken.version) return taken;
    const refused = tempTooLong() || folderTooLong(taken) || browserRefused();
    if (refused) throw refused;
    refusedAddresses();
    return taken;
  };
  try {
    form = paramsForm(argv, VALUED);
    if (form) {
      // The parameters as one JSON object, read and taken before any other
      // work, the address's form among them: a --params-once file goes once
      // they are taken, before the folder is looked at and before any
      // program starts, and stays where the kit refuses them, as the
      // refusal says (lib/params.js takeParams()).
      options = await takeParams(form, (object) => {
        json = object.json === true;
        return surroundings(build(readObject(object)));
      });
    } else {
      options = surroundings(parse(argv));
    }
  } catch (err) {
    // Asked for JSON, a caller reading stdout gets a wrong argument as JSON
    // too, as it gets any other failure. The usage of the flags follows a
    // wrong argument on stderr after a run made with flags, for the person
    // who typed them, and not after one made with the parameters or after
    // an address that is none, which ends with 1, as the run's own
    // refusals do. The process ends once both are written, as a reader that
    // reads slowly gets all of a refusal (an exit here cut stdout at 64 KiB).
    // Without the user name and the password of an address given where a
    // file's name or nothing was due, which lib/params.js repeats.
    const message = refusalTold(err.message, argv);
    if (json) process.stdout.write(`${toJson({ ok: false, error: message })}\n`);
    const code = err.exitCode === 1 ? 1 : 2;
    process.stderr.write(params || code === 1 ? `easyfontkit: ${oneLine(message)}\n` : `easyfontkit: ${oneLine(message)}\n\n${USAGE}\n`);
    process.exitCode = code;
    return;
  }
  if (options.help) return void process.stdout.write(`${USAGE}\n`);
  if (options.version) return void process.stdout.write(`${version}\n`);
  // The kit's own listeners for a signal come once takeParams() has
  // resolved: it holds SIGINT, SIGTERM and SIGHUP across the removal of a
  // --params-once file and sends the first that came again once that is
  // over, which a listener there before would hear twice.
  stopOnSignals(stopRuns);
  try {
    const result = await makeFontKit(options.url, {
      dir: options.out,
      files: options.files,
      timeLimit: options.timeout * 1000,
      log: options.json ? () => {} : (line) => process.stderr.write(`${line}...\n`),
    });
    // Ended here once the kit is printed: left to end by itself, Node puts
    // the signals back to their default action as it winds down, and a stop
    // that came in those few milliseconds would end a run whose kit is
    // already in place by that signal instead of with 0. The write's
    // callback comes once a pipe has taken all of it.
    process.stdout.write(options.json ? `${toJson(result.kit, 2)}\n` : `${summary(result)}\n`, () => process.exit(0));
  } catch (err) {
    // A stopped run has said so, and ends by its signal.
    if (stopping) return;
    // A --params-once file was removed once its parameters were taken, and
    // the message says so (lib/params.js removedWords()). The process ends
    // once the words are written, as a reader that reads slowly gets all of
    // them (an exit here cut stdout at 64 KiB).
    const message = removedWords(err.message, form);
    if (options.json) process.stdout.write(`${toJson({ ok: false, error: message })}\n`);
    process.stderr.write(`easyfontkit: ${oneLine(message)}\n`);
    process.exitCode = 1;
  }
}

// Run as a program; required, as makersmcp and MakersMCP-Api require it to
// judge a run's parameters before any job, in a worker thread, and as the
// kit's own tests do, it gives its readers and build(), and loading it or
// calling them reaches for no file, no environment variable, no network,
// no program, no listener and no timer (test/pure.test.js): build()
// refuses every value the run refuses before any work, the address's form
// and the name of the folder by default too, from the values alone
// (test/build.test.js). The process ends once main's last words are
// written, or 10 s after a reader that takes none of them last took any
// (lib/params.js endInTime()).
if (require.main === module) {
  // Node.js looks names up on its own threads, 4 unless this says otherwise,
  // two names at a time: a page that names two hosts whose DNS gives no answer
  // kept every other name waiting (lib/rule.js LOOKUP_WAIT).
  if (!process.env.UV_THREADPOOL_SIZE) process.env.UV_THREADPOOL_SIZE = "32";
  main().finally(() => endInTime());
}

module.exports = { readArgv, readObject, build, parse, summary, USAGE, MEMBERS, PATH_MOST, ADDRESS_MOST };
