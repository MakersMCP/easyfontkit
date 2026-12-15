"use strict";

// The options as one JSON object, so that a program or an assistant starts
// the kit with no value from outside on its command line, where every user
// of the machine can read it in /proc and an assistant's shell would expand
// it (the owner's rule of 2026-11-23). Three spellings, each alone on the
// command line:
//
//   --params -             reads the object from stdin, to its end
//   --params-once <file>   reads it from a file, and removes the file once
//                          its parameters are taken, before any other work;
//                          a file whose parameters are refused stays as it
//                          was, and the refusal says so
//   --params <file>        reads it from a file, and keeps the file
//
// The object's members are `url`, the website's address, and each option by
// its flag's name without the two dashes. easyfontkit.js reads them into the
// record the command line's words fill, and one check builds the options
// from that record, so a value here never goes back through a reader of
// words. voiceoverfit 0.2.0's lib/params.js, with easyfontkit's words.

const fs = require("node:fs");

// A wrong argument: the command line exits with 2 for it. A refusal of a
// run with a --params-once file names that file (`once`), which the run
// left as it was, unless the message says itself what became of it, or
// there is no file (`told`); see refusalWords.
class ArgumentError extends Error {
  constructor(message, { once = null, told = false } = {}) {
    super(message);
    this.name = "ArgumentError";
    this.exitCode = 2;
    this.once = once;
    this.told = told;
  }
}

// What a file is that is no regular file, in words: a named pipe, a socket
// or a device. null for a regular file or a folder.
function notFile(stat) {
  if (stat.isFile() || stat.isDirectory()) return null;
  return stat.isFIFO() ? "a named pipe" : stat.isSocket() ? "a socket" : stat.isCharacterDevice() || stat.isBlockDevice() ? "a device" : "no regular file";
}

// The bounds of a read: 64 MiB, and for stdin 120 s to its end, as the kit
// never waits for input without end (kit lessons 7.27). A test sets them
// lower through a preload.
const LIMITS = { bytes: 64 * 1048576, wait: 120000 };
const LONGEST_TIMER = 2 ** 31 - 1;
const SPELLINGS = new Set(["--params", "--params-once"]);

// A value as a message shows it: on one line, cut at a code point after
// `most` characters, so a value of a megabyte prints no megabyte. Only the
// head of a long value is split into code points: twice `most` code units
// and two hold more than `most` code points, whole but for the last, so a
// value of 60 MB is never spread whole to show a hundred characters.
function cut(value, most = 100) {
  const text = String(value);
  const chars = Array.from(text.length > 2 * most + 2 ? text.slice(0, 2 * most + 2) : text);
  return chars.length > most ? `${chars.slice(0, most).join("")}...` : chars.join("");
}

// A value JSON.parse gave, as JSON.stringify writes it and cut as above.
// Only the head is written: each text and each name to the code units cut
// takes in, and no further member once the writing is past them, so a list
// or an object of 60 MB is never written whole to be cut.
function cutJson(value, most = 100) {
  const room = 2 * most + 2;
  const quoted = (text) => JSON.stringify(text.length > room ? text.slice(0, room) : text);
  let out = "";
  const write = (v) => {
    if (typeof v === "string") out += quoted(v);
    else if (Array.isArray(v)) {
      out += "[";
      for (let i = 0; i < v.length && out.length <= room; i++) {
        if (i) out += ",";
        write(v[i]);
      }
      out += "]";
    } else if (v !== null && typeof v === "object") {
      out += "{";
      let first = true;
      for (const name in v) {
        if (out.length > room) break;
        if (!Object.hasOwn(v, name)) continue;
        out += `${first ? "" : ","}${quoted(name)}:`;
        first = false;
        write(v[name]);
      }
      out += "}";
    } else out += JSON.stringify(v);
  };
  write(value);
  return cut(out, most);
}

// What else stood on the command line, each word quoted as JSON writes it,
// so its spaces and its control characters show.
function others(words) {
  const shown = words.slice(0, 6).map((w) => JSON.stringify(cut(w, 60)));
  const more = words.length - shown.length;
  const all = more > 0 ? [...shown, `${more} more`] : shown;
  return all.length <= 1 ? all.join("") : `${all.slice(0, -1).join(", ")} and ${all[all.length - 1]}`;
}

const HOW = 'give the parameters as one JSON object, like {"url": "acme.com", "out": "fonts/acme"}';

// Whether anything is at a path, a link too.
function there(file) {
  try {
    fs.lstatSync(file);
    return true;
  } catch {
    return false;
  }
}

// Where the command line holds one of the three spellings, before any "--"
// and not as the value of an option before it (`valued` holds the options
// that take the next word as their value): its index, else -1.
function spellingAt(argv, valued) {
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i];
    if (word === "--") break;
    const eq = word.indexOf("=");
    if (SPELLINGS.has(word.startsWith("--") && eq > 0 ? word.slice(0, eq) : word)) return i;
    if (valued.has(word)) i++;
  }
  return -1;
}

// The spelling the command line holds, as spellingAt finds it: { flag,
// value }, else null. With one of them nothing else may stand on the
// command line.
function paramsForm(argv, valued) {
  const at = spellingAt(argv, valued);
  if (at < 0) return null;
  const word = argv[at];
  const eq = word.indexOf("=");
  const flag = eq > 0 ? word.slice(0, eq) : word;
  const value = eq > 0 ? word.slice(eq + 1) : argv[at + 1];
  // A separate value that reads as an option is none, as for every option.
  if (value === undefined || value === "" || (eq < 0 && /^--[a-z]/.test(value))) throw new ArgumentError(`${flag} needs a value: ${flag === "--params" ? "the file that holds the parameters, or \"-\" to read them from stdin" : "a file that holds the parameters"}`);
  const rest = [...argv.slice(0, at), ...argv.slice(at + (eq > 0 ? 1 : 2))];
  if (rest.length) throw new ArgumentError(`${flag} takes nothing else on the command line, and ${others(rest)} ${rest.length === 1 ? "was" : "were"} given with it: put every option in the parameters`, { once: flag === "--params-once" && there(value) ? value : null });
  if (flag === "--params-once" && value === "-") throw new ArgumentError("--params-once takes a file, which it removes once it has taken the parameters; --params - reads the parameters from stdin");
  return { flag, value };
}

const mib = (bytes) => `${Math.round(bytes / 1048576)} MiB`;
const seconds = (ms) => `${Math.round(ms / 100) / 10} s`;

// stdin to its end, as text: refused when it is a terminal, which no
// program writes the parameters to, past `bytes`, and when it has not ended
// within `wait`.
function readInput(limits = LIMITS) {
  if (require("node:tty").isatty(0)) return Promise.reject(new ArgumentError("--params - reads the parameters from stdin, and stdin is a terminal here: pipe them in, or give them in a file with --params-once or --params"));
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    const chunks = [];
    let got = 0;
    let done = false;
    const end = (err, text) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      input.removeAllListeners("data");
      input.destroy();
      if (err) reject(err);
      else resolve(text);
    };
    const timer = setTimeout(() => end(new ArgumentError(`--params - read no end of stdin in ${seconds(limits.wait)}, and easyfontkit waits for no input without end: write the parameters and close stdin`)), Math.min(limits.wait, LONGEST_TIMER));
    input.on("data", (chunk) => {
      got += chunk.length;
      if (got > limits.bytes) return end(new ArgumentError(`--params - read more than ${mib(limits.bytes)} on stdin, more than any parameters may hold`));
      chunks.push(chunk);
    });
    input.on("end", () => end(null, Buffer.concat(chunks).toString("utf8")));
    input.on("error", (err) => end(new ArgumentError(`--params - could not read stdin (${err.code || err.message})`)));
  });
}

// What the system said of a file it would not give, in words.
const why = (err) => (err.code === "ENOENT" || err.code === "ENOTDIR" ? "no such file" : err.code === "EACCES" || err.code === "EPERM" ? "permission denied" : err.code === "ELOOP" ? "it is a link" : err.code || err.message);

// A file of parameters, read as a regular file of the user who runs the
// kit, without following a link and without waiting (kit lessons 3.2): a
// link, a folder, a named pipe, a socket, a device, a file another user owns
// and one past `bytes` are refused before any read. On Windows a file has no
// owner the kit can tell, and that check is left out. Returns { text, stat }.
function readFile(flag, file, limits = LIMITS) {
  const named = `${flag} ${cut(file)}`;
  let before;
  try {
    before = fs.lstatSync(file);
  } catch (err) {
    // Nothing there to leave.
    throw new ArgumentError(`Cannot read ${cut(file)}: ${why(err)}`, { told: true });
  }
  if (before.isSymbolicLink()) throw new ArgumentError(`${named} is a link: give the file itself, which a link could lead away from`);
  if (before.isDirectory()) throw new ArgumentError(`${named} is a folder, not a file`);
  const kind = notFile(before);
  if (kind) throw new ArgumentError(`${named} is ${kind}, not a file`);
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  if (uid !== null && before.uid !== uid) throw new ArgumentError(`${named} belongs to another user: easyfontkit reads parameters only from a file of the user it runs as`);
  if (before.size > limits.bytes) throw new ArgumentError(`${named} holds ${before.size} bytes, more than the ${mib(limits.bytes)} any parameters may hold`);
  const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants;
  let fd;
  try {
    fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  } catch (err) {
    throw new ArgumentError(`Cannot read ${cut(file)}: ${why(err)}`, { told: err.code === "ENOENT" || err.code === "ENOTDIR" });
  }
  try {
    // The file opened is the one looked at, or another put in its place.
    const stat = fs.fstatSync(fd);
    if (stat.dev !== before.dev || stat.ino !== before.ino) throw new ArgumentError(`${named} changed while it was opened, so it is not read`);
    // Read to its end, one byte past the bound at most: a file that grew
    // past it since it was looked at is refused as one that was past it.
    const chunks = [];
    let got = 0;
    for (;;) {
      const buf = Buffer.alloc(Math.min(65536, limits.bytes + 1 - got));
      if (!buf.length) break;
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      chunks.push(buf.subarray(0, n));
      got += n;
    }
    if (got > limits.bytes) throw new ArgumentError(`${named} holds more than the ${mib(limits.bytes)} any parameters may hold`);
    return { text: Buffer.concat(chunks).toString("utf8"), stat };
  } finally {
    fs.closeSync(fd);
  }
}

// --params-once's file goes once its parameters are taken, the options
// built from them, before any other work: the run is refused when it cannot
// be removed, or when the name no longer gives the file that was read,
// which is then left as it is. It takes what readParams gave of the file.
function removeFile({ flag, file, stat }) {
  const named = `${flag} ${cut(file)}`;
  let now = null;
  try {
    now = fs.lstatSync(file);
  } catch {
    now = null;
  }
  if (!now || now.dev !== stat.dev || now.ino !== stat.ino) throw new ArgumentError(`${named} changed since it was read, so it was not removed, and the run is refused`, { told: true });
  try {
    fs.unlinkSync(file);
  } catch (err) {
    throw new ArgumentError(`${named} could not be removed (${why(err)}), so it was left as it was, and the run is refused: --params-once removes its file once it has taken the parameters, before any other work, so give one in a folder you may write to, or keep the file with --params`, { told: true });
  }
}

// The words of a refusal: its message, and for a run whose --params-once
// file it left (`once`), that the file was left as it was, where the
// message does not say what became of it (`told`). A refusal comes before
// the file goes, so every refusal of such a run says what became of it.
function refusalWords(err) {
  return err && err.once && !err.told ? `${err.message}, and ${cut(err.once)} was left as it was` : String(err && err.message !== undefined ? err.message : err);
}

// How deep the parameters may nest their lists and objects: easyfontkit's
// go two deep at most, a list in the object. A text that goes deeper is
// refused before JSON.parse reads it, as JSON.parse builds every level of
// 60 MB of brackets, in time and memory far past what the read took.
const DEEPEST = 8;

// Whether a text nests lists and objects more than DEEPEST deep, found in
// one pass over it that steps over every string: a bracket in a text, an
// escaped quote and an escaped backslash never count. Only a text that
// starts as a list or an object nests: any other, as a font file's bytes,
// JSON.parse refuses at its first character.
function tooDeep(text, most = DEEPEST) {
  if (!/^[\s\u{feff}]*[[{]/u.test(text.slice(0, 1024))) return false;
  let depth = 0;
  let inText = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (inText) {
      if (c === 0x5c) i++;
      else if (c === 0x22) inText = false;
    } else if (c === 0x22) inText = true;
    else if (c === 0x5b || c === 0x7b) {
      if (++depth > most) return true;
    } else if (c === 0x5d || c === 0x7d) depth--;
  }
  return false;
}

// The text read, as one JSON object.
function parsed(text, source) {
  if (tooDeep(text)) throw new ArgumentError(`${source} is nested more than ${DEEPEST} levels deep, deeper than any parameters go`);
  let value;
  try {
    value = JSON.parse(text.replace(/^\u{feff}/u, ""));
  } catch {
    // Its own words quote the text, which is the user's: they are left out.
    throw new ArgumentError(`${source} is not JSON: ${HOW}`);
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new ArgumentError(`${source} holds ${value === null ? "null" : Array.isArray(value) ? "a list" : `a ${typeof value}`}, not one JSON object: ${HOW}`);
  return value;
}

// The parameters one of the three spellings gives: { object, once }, the
// object, and for --params-once what removeFile takes to remove its file
// once the options are built from it, null otherwise. Nothing is removed
// here, so a file that holds no parameters, or parameters the kit refuses,
// stays as it was. stdin that held nothing, or nothing but white space, is
// said to, as a program that wrote no parameters needs to hear (a closed
// stdin reads as an empty one, as Node gives it /dev/null).
async function readParams({ flag, value }, limits = LIMITS) {
  if (flag === "--params" && value === "-") {
    const text = await readInput(limits);
    if (!text.trim()) throw new ArgumentError(`--params - read ${text ? "nothing but white space" : "nothing"} on stdin: ${HOW}`);
    return { object: parsed(text, "What --params - read on stdin"), once: null };
  }
  const once = flag === "--params-once" ? value : null;
  try {
    const { text, stat } = readFile(flag, value, limits);
    return { object: parsed(text, `${flag} ${cut(value)}`), once: once === null ? null : { flag, file: value, stat } };
  } catch (err) {
    if (once !== null && err instanceof ArgumentError && !err.told) err.once = once;
    throw err;
  }
}

module.exports = { spellingAt, paramsForm, readParams, readInput, readFile, removeFile, refusalWords, parsed, tooDeep, cut, cutJson, ArgumentError, notFile, LIMITS, DEEPEST };
