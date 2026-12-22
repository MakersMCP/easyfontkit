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
const { findProgram, programPath, placesOf, folders, wholePath, namesOf, isBare, forgetPrograms } = require("../skills/easyfontkit/scripts/lib/program");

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

test("on Windows, the folder a program starts in is never looked in, nor ., an empty entry, a relative folder or one of another drive's current folder; each absolute folder, one from the current drive's root among them, is looked in for the name and then with .com and .exe after it, whatever PATHEXT holds", () => {
  const env = { Path: `.;;tools;\\rooted;C:relative;"C:\\Program Files\\FF";C:\\bin;\\\\server\\share\\bin`, PATHEXT: ".COM;.EXE;.BAT;.CMD" };
  const win = { env, platform: "win32" };
  assert.deepEqual(folders(win), ["\\rooted", "C:\\Program Files\\FF", "C:\\bin", "\\\\server\\share\\bin"]);
  assert.deepEqual(namesOf("ffmpeg", win), ["ffmpeg.com", "ffmpeg.exe"]);
  assert.deepEqual(namesOf("npx.cmd", win), ["npx.cmd", "npx.cmd.com", "npx.cmd.exe"]);
  assert.deepEqual(placesOf("ffmpeg", { env: { PATH: ".;C:\\bin", PATHEXT: ".CMD" }, platform: "win32" }), ["C:\\bin\\ffmpeg.com", "C:\\bin\\ffmpeg.exe"]);
  // PATH's name takes any case, as Windows's names do.
  assert.deepEqual(placesOf("x", { env: { path: "C:\\b" }, platform: "win32" }), ["C:\\b\\x.com", "C:\\b\\x.exe"]);
  // Where PATH holds no absolute folder, no place is looked in at all.
  assert.deepEqual(placesOf("ffmpeg", { env: { Path: ".;;bin" }, platform: "win32" }), []);
  assert.equal(findProgram("ffmpeg", { env: { Path: ".;;bin" }, platform: "win32" }), null);
  // Elsewhere, : divides PATH, and \ is a letter of a name.
  assert.deepEqual(folders({ env: { PATH: ".::bin:/usr/bin:/x\\y" }, platform: "linux" }), ["/usr/bin", "/x\\y"]);
  // With no PATH at all, off Windows, the system looks in folders of its
  // own, where a program started by its bare name was found, and 89889a6
  // looked in none; an empty PATH gives none.
  assert.deepEqual([folders({ env: {}, platform: "linux" }), folders({ env: {}, platform: "darwin" }), folders({ env: { PATH: "" }, platform: "linux" }), folders({ env: {}, platform: "win32" })], [["/usr/bin", "/bin"], ["/usr/bin", "/bin"], [], []]);
  assert.deepEqual(namesOf("ffmpeg", { env, platform: "darwin" }), ["ffmpeg"]);
  // A folder whose name ends in one was joined with no /, so nothing in it
  // was found.
  assert.deepEqual(placesOf("ffmpeg", { env: { PATH: "/x\\:/y/" }, platform: "linux" }), ["/x\\/ffmpeg", "/y/ffmpeg"]);
});

// Node.js starts a .bat or a .cmd only through a shell, and a kit starts no
// program through one. With each extension of PATHEXT looked for, as 89889a6
// did, an ffmpeg.cmd in a folder of PATH before ffmpeg.exe's was the one
// found, and did not start, where the system, asked for ffmpeg, passes over
// it.
test("on Windows a .cmd or a .bat of a program's name is passed over for the .exe after it, and is found where it is asked for by its whole name", () => {
  forgetPrograms();
  const dir = tmp();
  const [early, late] = ["early", "late"].map((name) => path.join(dir, name));
  for (const each of [early, late]) fs.mkdirSync(each);
  for (const file of [path.join(early, "kitprog6.cmd"), path.join(early, "kitprog6.bat"), path.join(late, "kitprog6.exe")]) fs.writeFileSync(file, "");
  const win = { env: { Path: `"${early}";"${late}"`, PATHEXT: ".COM;.EXE;.BAT;.CMD" }, platform: "win32" };
  assert.equal(findProgram("kitprog6", win), path.join(late, "kitprog6.exe"));
  assert.deepEqual(programPath("kitprog6", win), { file: path.join(late, "kitprog6.exe") });
  assert.equal(findProgram("kitprog6.cmd", win), path.join(early, "kitprog6.cmd"));
  // Nor does a whole path with no extension stand for one.
  assert.deepEqual(programPath(path.join(early, "kitprog6"), win), { file: path.join(early, "kitprog6") });
});

// libuv reads a folder or a path from the root of a drive left unnamed, as
// \tools, from the drive of the folder a program starts in, which can be
// another than the kit's: b8b180d took it as whole as it was. It is made
// whole on the drive of the folder the kit runs in, where the kit looks.
test("on Windows a folder or a setting from the root of a drive left unnamed is made whole on the drive of the folder the kit runs in, or on its share, before it is looked in or returned", () => {
  const env = { Path: `\\tools;C:\\bin;"\\quoted";\\\\srv\\share\\bin;/forward`, PATHEXT: ".EXE" };
  const at = (cwd) => ({ env, platform: "win32", cwd });
  const each = (...dirs) => dirs.flatMap((dir) => [`${dir}\\ffmpeg.com`, `${dir}\\ffmpeg.exe`]);
  assert.deepEqual(folders(at("D:\\work\\film")), ["D:\\tools", "C:\\bin", "D:\\quoted", "\\\\srv\\share\\bin", "D:\\forward"]);
  assert.deepEqual(folders(at("\\\\host\\films\\a")), ["\\\\host\\films\\tools", "C:\\bin", "\\\\host\\films\\quoted", "\\\\srv\\share\\bin", "\\\\host\\films\\forward"]);
  assert.deepEqual(placesOf("ffmpeg", at("E:\\x")), each("E:\\tools", "C:\\bin", "E:\\quoted", "\\\\srv\\share\\bin", "E:\\forward"));
  assert.deepEqual(programPath("\\tools\\ffmpeg.exe", at("D:\\work")), { file: "D:\\tools\\ffmpeg.exe" });
  assert.deepEqual(programPath("/tools/ffmpeg", at("D:\\work")), { file: "D:\\tools\\ffmpeg" });
  // A path with its drive, and a share's, are whole as they are.
  assert.deepEqual(programPath("C:\\tools\\ffmpeg.exe", at("D:\\work")), { file: "C:\\tools\\ffmpeg.exe" });
  assert.deepEqual(programPath("\\\\srv\\share\\ffmpeg.exe", at("D:\\work")), { file: "\\\\srv\\share\\ffmpeg.exe" });
});

// libuv reads Windows's PATH so: an entry that starts with a quote, double
// or single, runs to the next such quote, a ; inside among it, and loses a
// quote at each end; nothing else is taken off, so " C:\bin", with its
// space, is no absolute folder. ffa08fd took a ; inside quotes for the end
// of an entry and took spaces off, so it looked in folders the system does
// not look in.
test("on Windows PATH's entries are read as libuv reads them: a quote, double or single, holds a ; and is taken off, and a space is a letter of the entry", () => {
  const at = (Path) => ({ env: { Path }, platform: "win32", cwd: "C:\\work" });
  assert.deepEqual(folders(at(`"C:\\a;b";'D:\\c';C:\\d; C:\\e;C:\\f ;"C:\\unended;C:\\g`)), ["C:\\a;b", "D:\\c", "C:\\d", "C:\\f ", "C:\\unended;C:\\g"]);
  assert.deepEqual(folders(at(";;C:\\x;;")), ["C:\\x"]);
  assert.deepEqual(folders(at(`";C:\\x`)), []);
  assert.deepEqual(folders(at("")), []);
});

// What a kit hands a program it starts: PATH's absolute folders alone,
// after its own, so a program that starts another by its name, as a
// browser's wrapper script starts readlink, finds none in the folder it
// starts in. Where none is left, /usr/bin and /bin off Windows, as a shell
// with an empty PATH looks in that folder, and one with none in a list of
// its own that can end with ".".
test("the PATH a kit hands a program holds PATH's absolute folders alone, after its own, in the form the system reads", () => {
  assert.deepEqual(wholePath({ PATH: ".:/usr/bin::rel:/bin:../x", HOME: "/h" }, { platform: "linux" }), { PATH: "/usr/bin:/bin", HOME: "/h" });
  assert.deepEqual(wholePath({ PATH: "/opt/bin" }, { platform: "linux", first: ["/stand-ins"] }), { PATH: "/stand-ins:/opt/bin" });
  for (const PATH of [".", "", undefined]) {
    assert.deepEqual(wholePath(PATH === undefined ? {} : { PATH }, { platform: "linux" }), { PATH: "/usr/bin:/bin" }, String(PATH));
    assert.deepEqual(wholePath(PATH === undefined ? {} : { PATH }, { platform: "darwin", first: ["/s"] }), { PATH: "/s:/usr/bin:/bin" }, String(PATH));
  }
  // On Windows the name PATH keeps its case, a second spelling goes, and a
  // folder with a ; in it stands in quotes.
  assert.deepEqual(wholePath({ Path: `.;C:\\a;"C:\\b;c";rel;\\tools`, PATHEXT: ".EXE" }, { platform: "win32", cwd: "D:\\w" }), { Path: `C:\\a;"C:\\b;c";D:\\tools`, PATHEXT: ".EXE" });
  assert.deepEqual(wholePath({ PATH: "C:\\x", Path: "C:\\y" }, { platform: "win32", cwd: "C:\\w" }), { PATH: "C:\\x" });
  assert.deepEqual(wholePath({ Path: ".;rel" }, { platform: "win32", cwd: "C:\\w" }), { Path: "" });
  assert.deepEqual(wholePath({}, { platform: "win32", cwd: "C:\\w", first: ["C:\\s"] }), { Path: "C:\\s" });
});

// The folder a kit runs in is asked only where a folder from the root of a
// drive left unnamed needs its drive: on Linux, asking for a folder that
// was removed under the process fails, and every look on PATH failed with
// it.
test("PATH is looked in, and handed on, with the folder the process runs in removed under it", { skip: (process.platform !== "linux" && "a folder in use cannot be removed on Windows") }, () => {
  const dir = tmp();
  const gone = path.join(dir, "gone");
  fs.mkdirSync(gone);
  const r = spawnSync(process.execPath, ["-e", `process.chdir(${JSON.stringify(gone)});
require("fs").rmdirSync(${JSON.stringify(gone)});
const { findProgram, wholePath } = require(${JSON.stringify(path.join(__dirname, "..", "skills", "easyfontkit", "scripts", "lib", "program.js"))});
process.stdout.write(JSON.stringify([findProgram("sh"), wholePath({ PATH: ".:/usr/bin:/bin" }).PATH]));`], { encoding: "utf8", env: { ...process.env, PATH: "/usr/bin:/bin" } });
  assert.equal(r.status, 0, r.stderr);
  const [sh, PATH] = JSON.parse(r.stdout);
  assert.ok(sh && path.isAbsolute(sh), sh);
  assert.equal(PATH, "/usr/bin:/bin");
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
  // A whole path is read as path.resolve leaves it, as the kits read it
  // before they looked programs up here: 89889a6 gave each of these as it
  // is, and one that ends in a slash, or goes through a folder that is not
  // there, names no file.
  const parted = own.replace(/\/([^/]+)$/, "/./$1");
  for (const given of [`${own}/`, `${own}/.`, `${own}//`, own.replace("/", "//"), parted, `/none/..${own}`, own.replace(/\/([^/]+)$/, "/none/../$1")]) assert.deepEqual(programPath(given, { env }), { file: own }, given);
  assert.deepEqual([programPath("/", { env }), programPath("/.", { env }), programPath("/a..b/c.", { env })], [{ file: "/" }, { file: "/" }, { file: "/a..b/c." }]);
  for (const relative of ["bin/kitprog4", "./kitprog4", "../bin/kitprog4", "kit/"]) assert.deepEqual(programPath(relative, { env }), { relative: true }, relative);
  // On Windows a \ or a drive makes a path, and a whole one is the first of
  // its names that is there.
  const win = { env: { Path: "C:\\bin", PATHEXT: ".EXE" }, platform: "win32" };
  for (const relative of ["bin\\ffmpeg", "bin/ffmpeg", ".\\ffmpeg", "C:ffmpeg"]) assert.deepEqual(programPath(relative, win), { relative: true }, relative);
  assert.deepEqual(programPath("C:\\tools\\ffmpeg", win), { file: "C:\\tools\\ffmpeg" });
  assert.deepEqual(programPath("\\tools\\ffmpeg", win), { file: "\\tools\\ffmpeg" });
  assert.deepEqual(["C:\\tools\\ffmpeg.exe\\", "C:\\tools/.//ffmpeg.exe/", "C:\\none\\..\\tools\\ffmpeg.exe"].map((given) => programPath(given, win)), Array(3).fill({ file: "C:\\tools\\ffmpeg.exe" }));
  assert.deepEqual([programPath("C:/tools//ffmpeg.exe/.", win), programPath("C:\\", win)], [{ file: "C:/tools/ffmpeg.exe" }, { file: "C:\\" }]);
  assert.deepEqual(programPath("\\\\server\\share\\ffmpeg.exe", win), { file: "\\\\server\\share\\ffmpeg.exe" });
  // One with no extension takes the .exe beside it.
  fs.writeFileSync(path.join(bin, "kitprog.exe"), "");
  assert.deepEqual(programPath(path.join(bin, "kitprog"), { platform: "win32" }), { file: path.join(bin, "kitprog.exe") });
  assert.deepEqual([isBare("ffmpeg", "win32"), isBare("ffmpeg.exe", "win32"), isBare("a\\b", "win32"), isBare("a\\b", "linux"), isBare("a/b", "linux")], [true, true, false, true, false]);
});
