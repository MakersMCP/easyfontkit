"use strict";

// What the tests of the kit end to end (the kit-*.test.js files) share: the
// CLI's runs, the servers they serve, a folder's snapshot and the kits in it.
// They were one file, kit.test.js, whose tests ran one after another; split
// by what they look at, the files run side by side.

const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { fixture } = require("./helpers");
const { useWeb } = require("./web");

const CLI = path.resolve(__dirname, "../skills/easyfontkit/scripts/easyfontkit.js");

// A route answers with its status (200 unless it says), its headers and its
// body; one that holds never answers.
function serve(routes) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const route = routes[req.url.split("?")[0]];
      if (!route) return void res.writeHead(404, { "content-type": "text/plain" }).end("not found");
      if (route.hold) return;
      res.writeHead(route.status || 200, { "content-type": route.type || "text/html", ...route.headers }).end(route.body || "");
    });
    const close = () => {
      server.closeAllConnections();
      server.close();
    };
    server.listen(0, "127.0.0.1", () => resolve({ server: { close }, port: server.address().port, origin: `http://127.0.0.1:${server.address().port}` }));
  });
}

// The CLI's answer, and how long the process went on after it had printed
// its result.
function run(args, env = process.env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let printedAt = 0;
    child.stdout.on("data", (chunk) => {
      printedAt = Date.now();
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("close", (status) => resolve({ status, stdout, stderr, lingered: Date.now() - printedAt }));
  });
}

// Every entry of a folder, hidden ones too, with its kind, mode, contents
// and time: two snapshots that match mean the folder is exactly as it was.
// Without folderTimes, the times of folders are left out.
function snapshot(dir, { folderTimes = true } = {}) {
  if (!fs.existsSync(dir)) return null;
  const lines = [];
  const walk = (at, rel) => {
    for (const name of fs.readdirSync(at).sort()) {
      const full = path.join(at, name);
      const stat = fs.lstatSync(full);
      const where = rel ? `${rel}/${name}` : name;
      const mode = (stat.mode & 0o7777).toString(8);
      if (stat.isDirectory()) {
        lines.push(`${where}/ ${mode}${folderTimes ? ` ${stat.mtimeMs}` : ""}`);
        walk(full, where);
      } else {
        lines.push(`${where} ${mode} ${crypto.createHash("sha1").update(fs.readFileSync(full)).digest("hex")} ${stat.mtimeMs}`);
      }
    }
  };
  walk(dir, "");
  return lines;
}

// A kit as an earlier run left it, with a file of the user's in its files
// folder.
function earlierKitIn(dir) {
  fs.mkdirSync(path.join(dir, "files"), { recursive: true });
  const kit = { version: 1, generator: "easyfontkit 0.1.1", url: "https://acme.example/", families: [{ files: [{ file: "files/acme-400.woff2", bytes: fixture("inter-latin-400.woff2").length }] }] };
  // In the order every version writes them: fonts.json last.
  fs.writeFileSync(path.join(dir, "files", "acme-400.woff2"), fixture("inter-latin-400.woff2"));
  fs.writeFileSync(path.join(dir, "fonts.css"), ":root {}\n");
  fs.writeFileSync(path.join(dir, "FONTS.md"), "# Fonts of acme.example\n");
  fs.writeFileSync(path.join(dir, "fonts.json"), JSON.stringify(kit));
  fs.writeFileSync(path.join(dir, "files", "notes.txt"), "mine");
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Names that stand for sites on the web in the runs of a test (see web.js),
// { "far.test:80": the port of the server that stands for it }, until the
// test ends: for the runs made in this process, and as the variables that
// give a CLI's run the same names (webEnv).
const sites = {};
function onTheWeb(t, ports) {
  if (!onTheWeb.used) useWeb(sites);
  onTheWeb.used = true;
  Object.assign(sites, ports);
  t.after(() => {
    for (const name of Object.keys(ports)) delete sites[name];
  });
}
const webEnv = (ports) => ({ NODE_OPTIONS: `--require ${JSON.stringify(path.join(__dirname, "web.js"))}`, WEB_PORTS: JSON.stringify(ports) });

// A server that ends every connection once the browser has begun its
// handshake, at the name closing.test on the web, so a style sheet, a script
// or data at an https address of it fails with net::ERR_CONNECTION_CLOSED,
// one of the five errors a connection closed under it gives, and how many
// connections it got. Ended before that, the browser of macOS or Windows can
// meet the end as it writes, and says something else.
async function closingServer(t) {
  const closing = net.createServer((socket) => {
    closing.got = (closing.got || 0) + 1;
    socket.on("error", () => {});
    socket.once("data", () => socket.end());
  });
  await new Promise((resolve) => closing.listen(0, "127.0.0.1", resolve));
  t.after(() => closing.close());
  onTheWeb(t, { "closing.test:443": closing.address().port });
  return { closing, at: (name) => `https://closing.test/${name}` };
}

// The rules of a style element that put a page's headings in Arial and its
// body text in Georgia.
const PLAIN_RULES = "<style>body{font-family:Georgia,serif}h1{font-family:Arial,sans-serif}</style>";

module.exports = { CLI, serve, run, snapshot, earlierKitIn, sleep, onTheWeb, webEnv, closingServer, PLAIN_RULES };
