"use strict";

// --params-once and a link on the way to its file: the file is removed once the
// kit has taken it, so it is not taken through a link that leads elsewhere. The
// test is the same in every kit, as params.js is but for two lines: a change to
// one is a change to all.

const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const KIT = require("../package.json").name;
const LIB = [["skills", KIT, "scripts", "lib"], ["src"]].map((at) => path.join(__dirname, "..", ...at, "params.js")).find((file) => fs.existsSync(file));
const { takeParams } = require(LIB);

const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "params-link-")));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const posix = { skip: process.platform === "win32" ? "Windows lets few users make a link that is not a junction" : false };

let made = 0;
// A project the kit runs in, with links in it, and a folder beside it.
function place() {
  const root = path.join(dir, `place-${++made}`);
  const project = path.join(root, "project");
  const elsewhere = path.join(root, "elsewhere");
  for (const at of [path.join(project, "own"), elsewhere]) fs.mkdirSync(at, { recursive: true });
  for (const at of [project, path.join(project, "own"), elsewhere]) fs.writeFileSync(path.join(at, "p.json"), "{}");
  fs.symlinkSync("../elsewhere", path.join(project, "media"));
  fs.symlinkSync("own", path.join(project, "inside"));
  fs.symlinkSync("project/media", path.join(root, "users"));
  return { root, project, elsewhere };
}
// Takes the parameters with the project as the folder the process runs in, and
// gives what became of it: the refusal's words, or null, and whether the kit
// was handed them.
async function taking(project, flag, value) {
  const from = process.cwd();
  process.chdir(project);
  let taken = false;
  try {
    await takeParams({ flag, value }, () => {
      taken = true;
    });
    return { taken, words: null };
  } catch (err) {
    return { taken, words: err.message };
  } finally {
    process.chdir(from);
  }
}

test("a --params-once file below a link in the project that leads out of it is not read and not removed, and the refusal says what helps", posix, async () => {
  const { root, project, elsewhere } = place();
  for (const [value, by, is] of [
    ["media/p.json", "media", "is"],
    [path.join(project, "media", "p.json"), path.join(project, "media"), "is"],
    ["../users/p.json", path.join("..", "users"), "leads through"],
  ]) {
    const { taken, words } = await taking(project, "--params-once", value);
    const cut = (text) => (text.length > 100 ? `${text.slice(0, 100)}...` : text);
    assert.equal(words, `--params-once ${cut(value)} is not read, as the flag removes the file it takes: ${cut(by)}, on its way, ${is} a link that leads out of the folder ${KIT} runs in, ` +
      `and ${cut(value)} was left as it was: give the file by its real path, or keep it with --params`);
    assert.equal(taken, false);
    assert.ok(fs.existsSync(path.join(elsewhere, "p.json")));
  }
  assert.ok(fs.existsSync(root));
});

test("one named from a folder that is gone is asked for by a whole path, as no link on its way can be told there", posix, async () => {
  const { project } = place();
  const { cwd } = process;
  // What Node gives for a folder that was removed, or that no path leads to.
  process.cwd = () => {
    throw Object.assign(new Error("ENOENT: process.cwd failed with error no such file or directory, uv_cwd"), { code: "ENOENT", syscall: "uv_cwd" });
  };
  const from = cwd.call(process);
  process.chdir(project);
  try {
    await assert.rejects(takeParams({ flag: "--params-once", value: "p.json" }, () => assert.fail("taken")), {
      message: `--params-once p.json is not read, as the flag removes the file it takes: it is named from the folder ${KIT} runs in, which is gone or has a name that is not UTF-8, ` +
        "and p.json was left as it was: give the file by a whole path, or keep it with --params",
    });
  } finally {
    process.chdir(from);
    process.cwd = cwd;
  }
  assert.ok(fs.existsSync(path.join(project, "p.json")));
});

test("it is taken and removed by its real path, below a link that stays in the project, and in the project itself", posix, async () => {
  const { project, elsewhere } = place();
  for (const [value, file] of [[path.join(elsewhere, "p.json"), path.join(elsewhere, "p.json")], ["inside/p.json", path.join(project, "own", "p.json")], ["p.json", path.join(project, "p.json")]]) {
    assert.ok(fs.existsSync(file));
    assert.deepEqual(await taking(project, "--params-once", value), { taken: true, words: null }, value);
    assert.equal(fs.existsSync(file), false, value);
  }
});

test("--params, which removes nothing, takes a file through any of them", posix, async () => {
  const { project, elsewhere } = place();
  for (const value of ["media/p.json", "../users/p.json", "inside/p.json"]) assert.deepEqual(await taking(project, "--params", value), { taken: true, words: null }, value);
  assert.ok(fs.existsSync(path.join(elsewhere, "p.json")));
});

test("a link that comes on the way once the file was looked at gives no other file to read or remove", posix, async () => {
  const { project, elsewhere } = place();
  const { openSync } = fs;
  fs.openSync = (at, ...rest) => {
    if (String(at) === "own/p.json") {
      fs.renameSync(path.join(project, "own"), path.join(project, "away"));
      fs.symlinkSync("../elsewhere", path.join(project, "own"));
    }
    return openSync(at, ...rest);
  };
  try {
    const { taken, words } = await taking(project, "--params-once", "own/p.json");
    assert.equal(taken, false);
    assert.match(words, /changed while it was opened, so it is not read/);
  } finally {
    fs.openSync = openSync;
  }
  assert.ok(fs.existsSync(path.join(elsewhere, "p.json")) && fs.existsSync(path.join(project, "away", "p.json")));
});
