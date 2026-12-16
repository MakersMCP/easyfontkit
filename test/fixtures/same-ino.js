"use strict";

// Loaded with --require before the kit: stands in for a disk that gives a
// new file the inode number of one just removed, as ext4 does at once, on
// every run. At the kit's open of SAME_INO_NAME, the name is changed as
// SAME_INO_AS says: "fifo" removes the file there and makes a named pipe in
// its place, and a path opens that file instead, as another user's file
// put at the name would be opened. The descriptor's fstat then gives the
// dev and ino the kit's look at the name gave, and all else as it is, so
// what refuses the file opened is its own kind and owner.

const fs = require("node:fs");
const { spawnSync } = require("node:child_process");

const { SAME_INO_NAME: name, SAME_INO_AS: as } = process.env;
const real = { lstat: fs.lstatSync, open: fs.openSync, fstat: fs.fstatSync };
let looked = null;
let fd = null;
// The look, as the kit makes it, with bigints.
fs.lstatSync = function (file, options, ...rest) {
  const st = real.lstat.call(this, file, options, ...rest);
  if (looked === null && st && options && options.bigint && String(file) === name) looked = { dev: st.dev, ino: st.ino };
  return st;
};
fs.openSync = function (file, ...rest) {
  if (fd !== null || String(file) !== name) return real.open.call(this, file, ...rest);
  if (as === "fifo") {
    fs.unlinkSync(name);
    if (spawnSync("mkfifo", [name]).status !== 0) throw new Error(`mkfifo ${name}`);
    fd = real.open.call(this, name, ...rest);
  } else fd = real.open.call(this, as, ...rest);
  return fd;
};
fs.fstatSync = function (of, ...rest) {
  const st = real.fstat.call(this, of, ...rest);
  if (of === fd && looked) {
    st.dev = typeof st.dev === "bigint" ? looked.dev : Number(looked.dev);
    st.ino = typeof st.ino === "bigint" ? looked.ino : Number(looked.ino);
  }
  return st;
};
