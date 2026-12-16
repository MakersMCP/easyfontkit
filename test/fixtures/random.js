"use strict";

// Loaded with --require before the kit: crypto.randomBytes gives the bytes
// of the hex RANDOM_HEX for its first RANDOM_TIMES calls, as two draws of a
// private name could meet a name already taken.

const crypto = require("node:crypto");

const draw = crypto.randomBytes;
let left = Number(process.env.RANDOM_TIMES || 0);
crypto.randomBytes = function (size, ...rest) {
  if (left > 0 && rest.length === 0) {
    left--;
    return Buffer.from(process.env.RANDOM_HEX, "hex").subarray(0, size);
  }
  return draw.call(this, size, ...rest);
};
