"use strict";

// Test fonts made from the OFL Inter fixture: a TrueType file rebuilt from
// its WOFF tables, with the names and embedding bits a test asks for, and
// what the browser tests share: a path written as sh text, the reading of
// Chrome's own log of its network, and a certificate of its own for a
// server on 127.0.0.1. Only tests use this; it is not shipped.

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");

const FIXTURES = path.join(__dirname, "fixtures");
const fixture = (name) => fs.readFileSync(path.join(FIXTURES, name));

function woffTables(buf) {
  const count = buf.readUInt16BE(12);
  const tables = {};
  for (let i = 0; i < count; i++) {
    const entry = 44 + i * 20;
    const tag = buf.toString("latin1", entry, entry + 4);
    const start = buf.readUInt32BE(entry + 4);
    const compressed = buf.readUInt32BE(entry + 8);
    const original = buf.readUInt32BE(entry + 12);
    const data = buf.subarray(start, start + compressed);
    tables[tag] = Buffer.from(compressed < original ? zlib.inflateSync(data) : data);
  }
  return tables;
}

// A format 0 name table with Windows English records.
function nameTable(records) {
  const entries = Object.entries(records).map(([id, text]) => [Number(id), Buffer.from(String(text), "utf16le").swap16()]);
  entries.sort((a, b) => a[0] - b[0]);
  const header = Buffer.alloc(6 + entries.length * 12);
  header.writeUInt16BE(0, 0);
  header.writeUInt16BE(entries.length, 2);
  header.writeUInt16BE(header.length, 4);
  let offset = 0;
  entries.forEach(([id, bytes], i) => {
    const at = 6 + i * 12;
    header.writeUInt16BE(3, at);
    header.writeUInt16BE(1, at + 2);
    header.writeUInt16BE(0x409, at + 4);
    header.writeUInt16BE(id, at + 6);
    header.writeUInt16BE(bytes.length, at + 8);
    header.writeUInt16BE(offset, at + 10);
    offset += bytes.length;
  });
  return Buffer.concat([header, ...entries.map(([, bytes]) => bytes)]);
}

function checksum(buf) {
  const padded = Buffer.concat([buf, Buffer.alloc((4 - (buf.length % 4)) % 4)]);
  let sum = 0;
  for (let i = 0; i < padded.length; i += 4) sum = (sum + padded.readUInt32BE(i)) >>> 0;
  return sum;
}

function sfnt(tables) {
  const tags = Object.keys(tables).sort();
  const count = tags.length;
  const entrySelector = Math.floor(Math.log2(count));
  const searchRange = 2 ** entrySelector * 16;
  const header = Buffer.alloc(12 + count * 16);
  header.writeUInt32BE(0x00010000, 0);
  header.writeUInt16BE(count, 4);
  header.writeUInt16BE(searchRange, 6);
  header.writeUInt16BE(entrySelector, 8);
  header.writeUInt16BE(count * 16 - searchRange, 10);
  const head = Buffer.from(tables.head);
  head.writeUInt32BE(0, 8);
  const bodies = [];
  let offset = header.length;
  tags.forEach((tag, i) => {
    const data = tag === "head" ? head : tables[tag];
    const at = 12 + i * 16;
    header.write(tag, at, 4, "latin1");
    header.writeUInt32BE(checksum(data), at + 4);
    header.writeUInt32BE(offset, at + 8);
    header.writeUInt32BE(data.length, at + 12);
    const padded = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4)]);
    bodies.push(padded);
    offset += padded.length;
  });
  const font = Buffer.concat([header, ...bodies]);
  const headAt = header.readUInt32BE(12 + tags.indexOf("head") * 16 + 8);
  font.writeUInt32BE((0xb1b0afba - checksum(font)) >>> 0, headAt + 8);
  return font;
}

// Inter as a TrueType file under other names: { names: {1: "Acme Sans", ...},
// fsType: 0x0004 }, or with a name table, a cmap or an fvar of the test's
// own, as they are: { name, cmap, fvar }.
function interAs({ names = {}, fsType, name, cmap, fvar } = {}) {
  const tables = woffTables(fixture("inter-latin-400.woff"));
  if (Object.keys(names).length) tables.name = nameTable(names);
  if (name) tables.name = name;
  if (cmap) tables.cmap = cmap;
  if (fvar) tables.fvar = fvar;
  if (fsType !== undefined) tables["OS/2"].writeUInt16BE(fsType, 8);
  return sfnt(tables);
}

// A cmap with one subtable, of format 12, whose groups each give one glyph
// to a character: the first `count` of `codes(i)`, in order.
function cmap12(count, codes = (i) => 2 * i) {
  const table = Buffer.alloc(12 + 16 + count * 12);
  table.writeUInt16BE(1, 2);
  table.writeUInt16BE(3, 4);
  table.writeUInt16BE(10, 6);
  table.writeUInt32BE(12, 8);
  table.writeUInt16BE(12, 12);
  table.writeUInt32BE(16 + count * 12, 16);
  table.writeUInt32BE(count, 24);
  for (let i = 0; i < count; i++) {
    const at = 28 + i * 12;
    table.writeUInt32BE(codes(i), at);
    table.writeUInt32BE(codes(i), at + 4);
    table.writeUInt32BE(i + 1, at + 8);
  }
  return table;
}

// Data that unpacks to `megabytes` MB of zeros, after `first` when it is
// given, packed as it streams so the zeros are never held whole: with
// brotli, or with zlib's deflate.
async function packedZeros(megabytes, brotli, first = Buffer.alloc(0)) {
  const stream = brotli ? zlib.createBrotliCompress({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }) : zlib.createDeflate({ level: 9 });
  const out = [];
  stream.on("data", (chunk) => out.push(chunk));
  const done = new Promise((resolve) => stream.on("end", resolve));
  if (first.length) stream.write(first);
  const zeros = Buffer.alloc(1 << 20);
  for (let i = 0; i < megabytes; i++) if (!stream.write(zeros)) await new Promise((resolve) => stream.once("drain", resolve));
  stream.end();
  await done;
  return Buffer.concat(out);
}

// A WOFF2 file with one table, its name table or the one WOFF2 numbers
// `table` (0 for cmap), whose directory says it is `declared` bytes long,
// followed by `packed` as its brotli stream.
function woff2With(declared, packed, table = 5) {
  const digits = [];
  for (let n = declared; ; n = Math.floor(n / 128)) {
    digits.unshift(n % 128);
    if (n < 128) break;
  }
  const length = Buffer.from(digits.map((digit, i) => (i < digits.length - 1 ? digit | 0x80 : digit)));
  const header = Buffer.alloc(48);
  header.write("wOF2", 0, "latin1");
  header.writeUInt32BE(0x00010000, 4);
  header.writeUInt16BE(1, 12);
  header.writeUInt32BE(Math.min(declared + 28, 0xffffffff), 16);
  header.writeUInt32BE(packed.length, 20);
  const file = Buffer.concat([header, Buffer.from([table]), length, packed]);
  file.writeUInt32BE(file.length, 8);
  return file;
}

// A WOFF file with one table, its name table, `packed` with zlib's deflate,
// whose directory says it unpacks to `declared` bytes.
function woffWith(declared, packed) {
  const header = Buffer.alloc(64);
  header.write("wOFF", 0, "latin1");
  header.writeUInt32BE(0x00010000, 4);
  header.writeUInt16BE(1, 12);
  header.writeUInt32BE(Math.min(declared + 28, 0xffffffff), 16);
  header.write("name", 44, "latin1");
  header.writeUInt32BE(64, 48);
  header.writeUInt32BE(packed.length, 52);
  header.writeUInt32BE(declared, 56);
  const file = Buffer.concat([header, packed]);
  file.writeUInt32BE(file.length, 8);
  return file;
}

// A text, as a path, written as sh reads it back unchanged: in single
// quotes, with each single quote in it closed, escaped and opened again. In
// double quotes, as JSON.stringify writes it, a $ or a backquote in it can
// start an expansion, so a wrapper of 0.1.6's tests, which wrote paths so,
// wrote no file where its test looked when the temp folder's path held a $
// that sh expands, as in $c, $1, ${c}, $$, $! or $-: with $c in a folder's
// name, sh read the path without the $c, in a folder that was not there.
// With a $ before %, /, . or =, which sh left as it was, the wrapper wrote
// its file.
const shText = (text) => `'${String(text).replace(/'/g, "'\\''")}'`;

// A path as a D-Bus address writes it: each byte but a letter, a digit and
// one of -_/.\* as % and its two hex digits, as chrome.js writes the bus it
// gives the browser. Written as it is, a temp folder's path with a space, a '
// or a % in it is no address: dbus-daemon would not start on one ("In D-Bus
// address, character ' ' should have been escaped").
const busText = (text) => Array.from(Buffer.from(String(text), "utf8"), (byte) => (/[-0-9A-Za-z_/.\\*]/.test(String.fromCharCode(byte)) ? String.fromCharCode(byte) : `%${byte.toString(16).padStart(2, "0")}`)).join("");

// A folder of its own for the sockets a test listens on, where the longest
// path it puts there (longest, from the folder) fits a socket's address of
// at most `most` bytes: in the temp folder, or in /tmp where the temp
// folder's path leaves too little room for it. On Linux, dbus-daemon made a
// socket at a path of 99 bytes and refused one of 100 ("Socket name too
// long"), and Node made one of 108 and cut one of 109 to 108 bytes without
// a word, so two paths that start alike became one (EADDRINUSE); a Wayland
// client takes 107, as it counts the byte that ends the path. { folder } to
// be removed by the test, or { skip } with why there is none.
function socketFolder(prefix, longest, most = 107) {
  for (const base of [os.tmpdir(), "/tmp"]) {
    if (Buffer.byteLength(path.join(base, `${prefix}XXXXXX`, longest)) > most) continue;
    try {
      return { folder: fs.mkdtempSync(path.join(base, prefix)) };
    } catch {
      // A folder this user may not write in: the next one, or none.
    }
  }
  return { skip: `no folder whose path leaves room for a socket at ${longest} in ${most} bytes: the temp folder ${os.tmpdir()} is too long, and /tmp could not be written in` };
}

// What a browser did on the network, read from Chrome's own log of it
// (--log-net-log). Each request by its address, without its query, which
// can hold a key of Chrome's, and how it ended: the name of its error,
// "answered", "cancelled" when it was cut short before it ended, as the
// browser's close cuts short a request still waiting for its answer (Chrome
// logs CANCELLED for it and ends it with no error), or "not ended" when the
// browser was killed first. Each name it looked up, with its own DNS client
// (by the name and the query type) and with any resolver (by the host it
// was asked for). Each address it began a TCP connection to, how many times
// it sent UDP or failed to, and how many QUIC sessions it began. And the
// browser and its version, as the log names them (browser), for a message.
// A browser that was killed leaves the log's list of events open, and it is
// closed here. A type of event the log does not name would be read as none
// at all, so that a browser that names one otherwise would pass a test that
// says it did nothing: every type read must be in the log's list of types.
function netLog(file) {
  let text = fs.readFileSync(file, "utf8");
  try {
    JSON.parse(text);
  } catch {
    text = `${text.trimEnd().replace(/,$/, "")}]}`;
  }
  const { constants, events } = JSON.parse(text);
  const type = Object.fromEntries(Object.entries(constants.logEventTypes).map(([name, number]) => [number, name]));
  const error = Object.fromEntries(Object.entries(constants.netError).map(([name, number]) => [number, name]));
  const of = (name) => {
    if (!Object.hasOwn(constants.logEventTypes, name)) throw new Error(`Chrome's log knows no event named ${name}`);
    return events.filter((event) => type[event.type] === name);
  };
  const begun = (name) => of(name).filter((event) => event.phase === 1);
  const params = (event) => event.params || {};
  const ends = new Map(of("REQUEST_ALIVE").filter((event) => event.phase === 2).map((event) => [event.source.id, event]));
  const cancelled = new Set(of("CANCELLED").map((event) => event.source.id));
  const how = (id) => {
    const end = ends.get(id);
    if (!end) return "not ended";
    if (params(end).net_error) return error[params(end).net_error] || `error ${params(end).net_error}`;
    return cancelled.has(id) ? "cancelled" : "answered";
  };
  return {
    requests: begun("REQUEST_ALIVE").map((event) => ({ url: String(params(event).url).split("?")[0], how: how(event.source.id) })),
    lookups: [
      ...begun("DNS_TRANSACTION").filter((event) => params(event).hostname).map((event) => `${params(event).hostname} (query type ${params(event).query_type})`),
      ...begun("HOST_RESOLVER_MANAGER_JOB").map((event) => String(params(event).host)),
    ],
    connections: begun("TCP_CONNECT_ATTEMPT").map((event) => String(params(event).address)),
    udpSent: of("UDP_BYTES_SENT").length + of("UDP_SEND_ERROR").length,
    quic: begun("QUIC_SESSION").length,
    browser: [(constants.clientInfo || {}).name, (constants.clientInfo || {}).version].filter(Boolean).join(" ") || "a browser the log does not name",
  };
}

// A certificate for 127.0.0.1 that signs itself, and its key, made here with
// node:crypto alone: an X.509 certificate of version 3 with an elliptic
// curve key (P-256), a day either side of `now` to live, and the address in
// its subjectAltName, so a browser that does not trust it answers with
// net::ERR_CERT_AUTHORITY_INVALID. Each part is written as DER: a tag, the
// length of the body, the body. Its serial is made of the eight bytes of
// `random`.
function selfSigned(now = new Date(), random = crypto.randomBytes(8)) {
  const length = (count) => {
    if (count < 128) return Buffer.from([count]);
    const bytes = [];
    for (let left = count; left > 0; left = Math.floor(left / 256)) bytes.unshift(left % 256);
    return Buffer.from([0x80 | bytes.length, ...bytes]);
  };
  const der = (tag, ...parts) => {
    const body = Buffer.concat(parts);
    return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
  };
  const oid = (text) => {
    const [first, second, ...rest] = text.split(".").map(Number);
    const bytes = [40 * first + second];
    for (const number of rest) {
      const digits = [];
      for (let left = number; ; left = Math.floor(left / 128)) {
        digits.unshift(left % 128);
        if (left < 128) break;
      }
      bytes.push(...digits.map((digit, i) => (i < digits.length - 1 ? digit | 0x80 : digit)));
    }
    return der(0x06, Buffer.from(bytes));
  };
  const utcTime = (date) => der(0x17, Buffer.from(`${date.toISOString().replace(/[-:T]/g, "").slice(2, 14)}Z`));
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  // ECDSA with SHA-256, and the name CN=127.0.0.1 as issuer and subject.
  const signature = der(0x30, oid("1.2.840.10045.4.3.2"));
  const name = der(0x30, der(0x31, der(0x30, oid("2.5.4.3"), der(0x0c, Buffer.from("127.0.0.1")))));
  // The serial's first byte is held to 0x40 to 0x7f, so the INTEGER is
  // positive and has no byte it could do without, as DER asks. With the top
  // bit alone cleared, a first byte of 0 before a second under 0x80 would
  // make a certificate OpenSSL refuses ("illegal padding"), one in 256.
  const serial = Buffer.from(random.subarray(0, 8));
  serial[0] = 0x40 | (serial[0] & 0x3f);
  const day = 24 * 60 * 60 * 1000;
  const body = der(
    0x30,
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, serial),
    signature,
    name,
    der(0x30, utcTime(new Date(now.getTime() - day)), utcTime(new Date(now.getTime() + day))),
    name,
    publicKey.export({ type: "spki", format: "der" }),
    // subjectAltName: the IP address 127.0.0.1.
    der(0xa3, der(0x30, der(0x30, oid("2.5.29.17"), der(0x04, der(0x30, der(0x87, Buffer.from([127, 0, 0, 1]))))))),
  );
  const whole = der(0x30, body, signature, der(0x03, Buffer.from([0]), crypto.sign("sha256", body, privateKey)));
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${whole.toString("base64").replace(/.{1,64}/g, "$&\n")}-----END CERTIFICATE-----\n`,
    key: privateKey.export({ type: "pkcs8", format: "pem" }),
  };
}

module.exports = { fixture, interAs, cmap12, packedZeros, woff2With, woffWith, shText, busText, socketFolder, netLog, selfSigned };
