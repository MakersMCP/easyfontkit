"use strict";

// Sites on the web for the runs of a test. easyfontkit opens an address it
// was not given only on port 80 or 443 and on the public internet, so a
// page's other site cannot be a server on another port of this machine. Here
// it is a name of the test's own, as far.test, found at an address on the
// public internet (example.com's, which nothing here connects to), whose
// connections go to a server of the test's own on this machine in that
// address's place, where lib/dial.js makes them (wire). ports gives them:
// { "far.test:80": the port of the server that stands for it }. A name under
// .test that ports does not hold is found nowhere, with no DNS asked, and
// every other name goes the way it goes in a run.
//
// For a run in a process of its own, as the CLI's, this file is loaded
// before it (--require), and WEB_PORTS gives the ports as JSON.

const dns = require("node:dns");
const net = require("node:net");
const { wire } = require("../skills/easyfontkit/scripts/lib/dial");

const ON_THE_WEB = "93.184.216.34";

function useWeb(ports) {
  const { lookup } = dns.promises;
  const { dial } = wire;
  const known = (host) => Object.keys(ports).some((one) => one.slice(0, one.lastIndexOf(":")) === host);
  dns.promises.lookup = async (host, ...more) => {
    if (known(host)) return [{ address: ON_THE_WEB, family: 4 }];
    if (/(^|\.)test$/.test(host)) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND", syscall: "getaddrinfo", hostname: host });
    return lookup.call(dns.promises, host, ...more);
  };
  wire.dial = (address, port, name) => {
    const to = ports[`${name}:${port}`];
    if (to) return net.connect({ host: "127.0.0.1", port: to });
    // A port of a known name with no server of its own takes no connection,
    // as port 9 of this machine, where nothing listens, takes none.
    return known(name) ? net.connect({ host: "127.0.0.1", port: 9 }) : dial(address, port, name);
  };
}

if (process.env.WEB_PORTS) useWeb(JSON.parse(process.env.WEB_PORTS));

module.exports = { useWeb };
