"use strict";

// The measure a bound on time is held to where no fixed number of seconds
// holds (kit lessons 8.17): one plain pass over a text of a given length,
// timed in the process that did the work, right after it. A machine's
// slowness, as where the thread's own time counts its virtual processor's
// wait for the host, lengthens both, so how many passes the work took
// stays. The same file in each kit of MakersMCP.

// The time this thread has run, in milliseconds, which a machine busy with
// other processes does not lengthen. Node 22 before 22.19 tells a thread's
// time nowhere: there it is the process's, its threads together.
function ownMs() {
  const { user, system } = process.threadCpuUsage ? process.threadCpuUsage() : process.cpuUsage();
  return (user + system) / 1000;
}

// How long one plain pass over a text of `length` characters takes, in
// ownMs(): charCodeAt of each of them, added up. Run once before, so that
// what is timed is the loop as the engine has compiled it, and the two sums
// are held against each other, so neither pass is left out as unused.
function plainPass(length) {
  const text = "a".repeat(length);
  const pass = () => {
    let sum = 0;
    for (let i = 0; i < text.length; i++) sum = (sum + text.charCodeAt(i)) | 0;
    return sum;
  };
  const first = pass();
  const before = ownMs();
  const second = pass();
  const ms = ownMs() - before;
  if (first !== second) throw new Error("two passes over one text gave two sums");
  return ms;
}

module.exports = { ownMs, plainPass };
