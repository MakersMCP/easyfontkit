"use strict";

// Loaded with --require before the kit: once the process ends, writes to
// the file USED_LOG names what it took, as JSON: `ms`, the time its main
// thread ran, which a busy machine does not lengthen (kit lessons 8.17),
// and `rss`, the most memory it held, in bytes.

const fs = require("node:fs");

process.on("exit", () => {
  const cpu = process.threadCpuUsage();
  fs.writeFileSync(process.env.USED_LOG, JSON.stringify({ ms: (cpu.user + cpu.system) / 1000, rss: process.resourceUsage().maxRSS * 1024 }));
});
