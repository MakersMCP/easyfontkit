"use strict";

// Loaded with --require before the kit: renames SWAP_FROM over SWAP_TO, a
// --params-once file, as another program could swap it while the run reads
// it. With SWAP_AT=open just before the run opens it, with SWAP_AT=close
// once the run has read it and closed it.

const fs = require("node:fs");

const { SWAP_AT: at, SWAP_FROM: from, SWAP_TO: to } = process.env;
const open = fs.openSync;
const close = fs.closeSync;
let done = false;
let fd = null;
const swap = () => {
  done = true;
  fs.renameSync(from, to);
};
fs.openSync = function (file, ...rest) {
  if (!done && at === "open" && String(file) === to) swap();
  const opened = open.call(this, file, ...rest);
  if (fd === null && String(file) === to) fd = opened;
  return opened;
};
fs.closeSync = function (closing) {
  const r = close.call(this, closing);
  if (!done && at === "close" && closing === fd) swap();
  return r;
};
