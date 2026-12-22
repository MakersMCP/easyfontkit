"use strict";

// A stand-in for a browser started with --remote-debugging-pipe, for tests:
// what it is asked comes on file descriptor 3 and its answers go out on 4,
// each message JSON ended by a NUL byte. It carries them to the stand-in at
// the port DEVTOOLS_PORT names (devtools.js), which answers as the test
// says, and ends once either side has closed. Started with "answer", it
// answers every call itself with {} and quits when it is asked to, as a
// browser that answers at once does. Only tests use this; it is not shipped.
//
// The kit's check that the browser sends its requests through the kit's
// proxy, in a tab of its own before any page is opened (chrome.js
// throughProxy), it answers itself in both cases, as a browser that passes
// it does: it asks the proxy its own switches name for each address of the
// check. So a test's stand-in at DEVTOOLS_PORT gets the calls that come
// after it, as from a browser that was never asked.

const http = require("node:http");
const net = require("node:net");

const asked = new net.Socket({ fd: 3, readable: true, writable: false });
const answers = new net.Socket({ fd: 4, readable: false, writable: true });
const quit = () => process.exit(0);
asked.on("end", quit);
asked.on("error", quit);
answers.on("error", quit);

const CHECK = "the kit's check";
const proxy = new URL((process.argv.find((arg) => arg.startsWith("--proxy-server=")) || "--proxy-server=http://127.0.0.1:9").slice("--proxy-server=".length));

// The result of a call of the kit's check, or null for any other call. The
// check opens the one tab a run opens in the background.
function ofCheck({ method, params = {}, sessionId }) {
  if (method === "Target.createTarget" && params.background) return { targetId: CHECK };
  if (method === "Target.attachToTarget" && params.targetId === CHECK) return { sessionId: CHECK };
  if (params.targetId === CHECK || params.sessionId === CHECK) return {};
  if (sessionId !== CHECK) return null;
  if (method === "Runtime.evaluate") return { result: { type: "string", value: "asked" } };
  if (method !== "Page.navigate") return {};
  return new Promise((resolve) => {
    http
      .get({ host: proxy.hostname, port: proxy.port, path: params.url, headers: { host: new URL(params.url).host }, agent: false }, (res) => {
        res.resume();
        resolve({ frameId: CHECK });
      })
      .on("error", () => resolve({ frameId: CHECK, errorText: "net::ERR_PROXY_CONNECTION_FAILED" }));
  });
}

let standIn = null;
if (process.argv[2] !== "answer") {
  standIn = net.connect(Number(process.env.DEVTOOLS_PORT), "127.0.0.1");
  standIn.on("close", quit);
  standIn.on("error", quit);
  standIn.pipe(answers);
}

let buffer = Buffer.alloc(0);
asked.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (let end = buffer.indexOf(0); end !== -1; end = buffer.indexOf(0)) {
    const message = buffer.subarray(0, end + 1);
    buffer = buffer.subarray(end + 1);
    const call = JSON.parse(message.subarray(0, end).toString());
    const mine = ofCheck(call);
    const reply = (result) => answers.write(`${JSON.stringify({ id: call.id, result, ...(call.sessionId ? { sessionId: call.sessionId } : {}) })}\0`);
    if (mine) Promise.resolve(mine).then(reply);
    else if (standIn) standIn.write(message);
    else {
      reply({});
      if (call.method === "Browser.close") answers.end(quit);
    }
  }
});
