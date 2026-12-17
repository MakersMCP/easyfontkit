"use strict";
// lib/program.js, the finder of a program a kit starts by a bare name: in
// PATH's absolute folders only, once a run, started by the whole path found;
// a setting that names one taken as a whole path, a bare name in it looked
// up the same way, and a relative path in it refused. A program of that name
// put in the folder the program starts in, which an empty entry of PATH, "."
// and every other relative entry stand for, and which Windows looks in
// first, is never the one found.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { findProgram, programPath, placesOf, folders, namesOf, isBare, forgetPrograms } = require("../skills/easyfontkit/scripts/lib/program");

// A folder of a test's own, inside one that goes once the file's tests have
// run.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-resolver-"));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
let made = 0;
function tmp() {
  const dir = path.join(root, String(made++));
  fs.mkdirSync(dir);
  return dir;
}

const posix = process.platform !== "win32" ? false : "the programs here are shell scripts";

// A program `name` in `dir` that notes in `log` that it ran, and where from.
function program(dir, name, log) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/bin/sh\necho "${file}" >> '${log}'\n`, { mode: 0o755 });
  return file;
}

test("a bare name is found only in PATH's absolute folders, past an empty entry, . and a relative folder, so a program of that name put in the folder it starts in never runs", { skip: posix }, () => {
  forgetPrograms();
  const dir = tmp();
  const start = path.join(dir, "start");
  const real = path.join(dir, "real");
  fs.mkdirSync(start);
  fs.mkdirSync(real);
  const log = path.join(dir, "ran.log");
  const planted = program(start, "kitprog", log);
  const wanted = program(real, "kitprog", log);
  // As the folder the program starts in: . and an empty entry stand for it,
  // and so does a relative entry, here the folder start by its name from dir.
  for (const PATH of [`.:${real}`, `:${real}`, `${real}::`, `start:${real}`, `${start.replace(dir, ".")}:${real}`]) {
    forgetPrograms();
    assert.equal(findProgram("kitprog", { env: { PATH } }), wanted, PATH);
    // Started by the whole path found, from that folder, with that PATH.
    const r = spawnSync(findProgram("kitprog", { env: { PATH } }), [], { cwd: start, env: { PATH } });
    assert.equal(r.status, 0, String(r.stderr));
  }
  // The planted one never ran, and the one found ran each time.
  assert.deepEqual(fs.readFileSync(log, "utf8").trim().split("\n"), Array(5).fill(wanted));
  // Found by its bare name, the system would have run the planted one.
  const bare = spawnSync("kitprog", [], { cwd: start, env: { PATH: `.:${real}` } });
  assert.equal(bare.status, 0);
  assert.equal(fs.readFileSync(log, "utf8").trim().split("\n").pop(), planted);
  // With no absolute folder holding it, none is found, even where one is in
  // the folder the kit runs in.
  forgetPrograms();
  const here = process.cwd();
  try {
    process.chdir(start);
    assert.equal(findProgram("kitprog", { env: { PATH: `.::${path.join("..", "start")}` } }), null);
  } finally {
    process.chdir(here);
  }
});

test("a folder, a file that may not be run and a name passed over by `accept` are passed over for the next folder", { skip: posix }, () => {
  forgetPrograms();
  const dir = tmp();
  const [a, b, c, d] = ["a", "b", "c", "d"].map((name) => fs.mkdirSync(path.join(dir, name), { recursive: true }) || path.join(dir, name));
  fs.mkdirSync(path.join(a, "kitprog2"));
  fs.writeFileSync(path.join(b, "kitprog2"), "#!/bin/sh\n", { mode: 0o644 });
  const log = path.join(dir, "ran.log");
  const passed = program(c, "kitprog2", log);
  const wanted = program(d, "kitprog2", log);
  const env = { PATH: [a, b, c, d].join(":") };
  assert.equal(findProgram("kitprog2", { env }), passed);
  assert.equal(findProgram("kitprog2", { env, accept: (file) => file !== passed && fs.statSync(file).isFile() && (fs.statSync(file).mode & 0o111) !== 0 }), wanted);
});

test("a program is looked for once a run: one put in an earlier folder of the same PATH afterwards is not taken", { skip: posix }, () => {
  forgetPrograms();
  const dir = tmp();
  const early = path.join(dir, "early");
  const late = path.join(dir, "late");
  fs.mkdirSync(early);
  fs.mkdirSync(late);
  const log = path.join(dir, "ran.log");
  const first = program(late, "kitprog3", log);
  const env = { PATH: `${early}:${late}` };
  assert.equal(findProgram("kitprog3", { env }), first);
  program(early, "kitprog3", log);
  assert.equal(findProgram("kitprog3", { env }), first);
  forgetPrograms();
  assert.equal(findProgram("kitprog3", { env }), path.join(early, "kitprog3"));
});

test("on Windows, the folder a program starts in is never looked in, nor ., an empty entry, a relative folder or one of another drive's current folder; each absolute folder, one from the current drive's root among them, is looked in for the name and then with each extension of PATHEXT, in its order", () => {
  const env = { Path: `.;;tools;\\rooted;C:relative;"C:\\Program Files\\FF";C:\\bin;\\\\server\\share\\bin`, PATHEXT: ".COM;.EXE;.BAT;.CMD" };
  const win = { env, platform: "win32" };
  assert.deepEqual(folders(win), ["\\rooted", "C:\\Program Files\\FF", "C:\\bin", "\\\\server\\share\\bin"]);
  assert.deepEqual(namesOf("ffmpeg", win), ["ffmpeg.com", "ffmpeg.exe", "ffmpeg.bat", "ffmpeg.cmd"]);
  assert.deepEqual(namesOf("npx.cmd", win), ["npx.cmd", "npx.cmd.com", "npx.cmd.exe", "npx.cmd.bat", "npx.cmd.cmd"]);
  assert.deepEqual(placesOf("ffmpeg", { env: { PATH: ".;C:\\bin", PATHEXT: ".EXE;.CMD" }, platform: "win32" }), ["C:\\bin\\ffmpeg.exe", "C:\\bin\\ffmpeg.cmd"]);
  // PATHEXT's name takes any case, as Windows's names do, and so does PATH's.
  assert.deepEqual(placesOf("x", { env: { path: "C:\\b", pathext: ".Exe" }, platform: "win32" }), ["C:\\b\\x.exe"]);
  // Where PATH holds no absolute folder, no place is looked in at all.
  assert.deepEqual(placesOf("ffmpeg", { env: { Path: ".;;bin" }, platform: "win32" }), []);
  assert.equal(findProgram("ffmpeg", { env: { Path: ".;;bin" }, platform: "win32" }), null);
  // Elsewhere, : divides PATH, and \ is a letter of a name.
  assert.deepEqual(folders({ env: { PATH: ".::bin:/usr/bin:/x\\y" }, platform: "linux" }), ["/usr/bin", "/x\\y"]);
  assert.deepEqual(namesOf("ffmpeg", { env, platform: "darwin" }), ["ffmpeg"]);
});

test("a setting that names a program is taken as a whole path, a bare name in it is looked up as the program's own name is, and a relative path in it is refused, as the folder it is read from would be the one the program starts in", { skip: posix }, () => {
  forgetPrograms();
  const dir = tmp();
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  const log = path.join(dir, "ran.log");
  const own = program(bin, "kitprog4", log);
  const env = { PATH: `.:${bin}` };
  assert.deepEqual(programPath(own, { env }), { file: own });
  assert.deepEqual(programPath("kitprog4", { env }), { file: own });
  assert.deepEqual(programPath("kitprog5", { env }), { missing: true });
  for (const relative of ["bin/kitprog4", "./kitprog4", "../bin/kitprog4", "kit/"]) assert.deepEqual(programPath(relative, { env }), { relative: true }, relative);
  // On Windows a \ or a drive makes a path, and a whole one is the first of
  // its names that is there.
  const win = { env: { Path: "C:\\bin", PATHEXT: ".EXE" }, platform: "win32" };
  for (const relative of ["bin\\ffmpeg", "bin/ffmpeg", ".\\ffmpeg", "C:ffmpeg"]) assert.deepEqual(programPath(relative, win), { relative: true }, relative);
  assert.deepEqual(programPath("C:\\tools\\ffmpeg", win), { file: "C:\\tools\\ffmpeg" });
  assert.deepEqual(programPath("\\tools\\ffmpeg", win), { file: "\\tools\\ffmpeg" });
  assert.deepEqual(programPath("\\\\server\\share\\ffmpeg.exe", win), { file: "\\\\server\\share\\ffmpeg.exe" });
  assert.deepEqual([isBare("ffmpeg", "win32"), isBare("ffmpeg.exe", "win32"), isBare("a\\b", "win32"), isBare("a\\b", "linux"), isBare("a/b", "linux")], [true, true, false, true, false]);
});
