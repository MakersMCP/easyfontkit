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

// The system goes up from the folder a link leads to, and path.resolve() from the
// one the link is in: 'media/../p.json' read as the project's own p.json, and the
// run took the one beside the folder the link leads to.
test("one named by a .. after a link is taken only where that is the file its path reads as", posix, async () => {
  const { root, project, elsewhere } = place();
  fs.mkdirSync(path.join(elsewhere, "sub"));
  fs.symlinkSync("../elsewhere/sub", path.join(project, "deep"));
  fs.writeFileSync(path.join(elsewhere, "job.json"), "{}");
  const theirs = [path.join(elsewhere, "p.json"), path.join(elsewhere, "job.json"), path.join(project, "p.json")];
  // Beside a file of the name in the project, and with none there.
  for (const value of ["deep/../p.json", "deep/../job.json", path.join(project, "deep") + "/../job.json", "own/../deep/../job.json"]) {
    const cut = (text) => (text.length > 100 ? `${text.slice(0, 100)}...` : text);
    assert.deepEqual(await taking(project, "--params-once", value), {
      taken: false,
      words: `--params-once ${cut(value)} is not read, as the flag removes the file it takes: a ".." in its path comes after a link, so it is another file than the path reads as, ` +
        `and ${cut(value)} was left as it was: give the file by its real path, or keep it with --params`,
    });
    assert.deepEqual(theirs.filter((file) => !fs.existsSync(file)), [], value);
  }
  // --params removes nothing, so it reads what the system finds.
  assert.equal((await taking(project, "--params", "deep/../job.json")).taken, true);
  // After a folder, and after a link that stays where it is, it is the same file.
  for (const value of ["own/../p.json", "inside/../p.json", "../project/p.json"]) {
    fs.writeFileSync(path.join(project, "p.json"), "{}");
    assert.deepEqual([await taking(project, "--params-once", value), fs.existsSync(path.join(project, "p.json"))], [{ taken: true, words: null }, false], value);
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
      message: `--params-once p.json is not read, as the flag removes the file it takes: it is named from the folder ${KIT} runs in, which is gone, ` +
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

// So Node 22.12 to 22.16, 24.0 and 24.1 look at a file on Windows 11: each kit
// refused every file of parameters there as changed while it was opened.
test("a file is taken, and removed, where a look by its name gives no disk, and one with another number is still told apart", async () => {
  const { lstatSync } = fs;
  const looking = async (flag, value, look) => {
    fs.lstatSync = (at, ...rest) => {
      const st = lstatSync(at, ...rest);
      if (st && typeof st.dev === "bigint") look(st);
      return st;
    };
    try {
      return await taking(dir, flag, value);
    } finally {
      fs.lstatSync = lstatSync;
    }
  };
  const file = path.join(dir, "no-disk.json");
  for (const flag of ["--params", "--params-once"]) {
    fs.writeFileSync(file, "{}");
    const other = await looking(flag, file, (st) => Object.assign(st, { dev: 0n, ino: st.ino + 1n }));
    assert.equal(other.taken, false);
    assert.match(other.words, /changed while it was opened, so it is not read/);
    assert.ok(fs.existsSync(file));
    assert.deepEqual(await looking(flag, file, (st) => Object.assign(st, { dev: 0n })), { taken: true, words: null }, flag);
    assert.equal(fs.existsSync(file), flag === "--params");
  }
});
