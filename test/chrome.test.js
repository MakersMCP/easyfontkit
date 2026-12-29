"use strict";

// The browser's answers that need no browser: a stand-in for the browser's
// end of the DevTools pipe says what the real one would.

const assert = require("node:assert/strict");
const dns = require("node:dns");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { spawn, spawnSync } = require("node:child_process");
const { signIns } = require("../skills/easyfontkit/scripts/lib/signin");
const { launch, killBrowsers, connect, openPage, navigate, HANDLERS, CLOSED_UNDER, downloadLine } = require("../skills/easyfontkit/scripts/lib/chrome");
const { makeFontKit } = require("../skills/easyfontkit/scripts/lib/kit");
const { setTimeLimit, timeLeft } = require("../skills/easyfontkit/scripts/lib/time");
const { devtools, pipeTo } = require("./devtools");
const { shText, socketFolder } = require("./helpers");

const CLI = path.resolve(__dirname, "../skills/easyfontkit/scripts/easyfontkit.js");

// The stand-in browser that carries its pipe to the stand-in DevTools end.
const BROWSER = path.join(__dirname, "browser.js");

// The tests look at the browser's profile by its name in the temp folder. Where
// others may write in that one, as in a folder made under Ubuntu's own umask of
// 002, the profile is a folder in the one of that name (lib/temp.js), which two
// tests look at below. So the others have temp folders of this user's alone.
process.umask(0o022);

test("the browser starts in its profile, a folder of the run's own, and never in the folder the run was started in, on macOS as on Linux, and every path it is given is whole: its profile, its temp folder, from a relative TMPDIR, TMP or TEMP too, and the folders of its PATH; on Linux the temp folder is its profile, by its whole path where the socket Chrome makes there fits and else as \".\", the folder it starts in, and never the run's own, so a hidden file it leaves there as it is killed goes with the profile; its crash reports go into its profile, which goes", { skip: process.platform === "win32" && "the browser here is a shell script" }, (t) => {
  const made = "easyfontkit-chrome-XXXXXX";
  const { folder: parent, skip } = socketFolder("efk-temp-", path.join("t", made, "x".repeat(32), "SingletonSocket"));
  if (skip) return t.skip(skip);
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  // A browser that writes down what it was given and the folder it was
  // started in, leaves a file in its temp folder by the name Chrome gives a
  // piece of memory it shares there, then quits.
  const seen = path.join(parent, "seen");
  const chrome = path.join(parent, "chrome");
  fs.writeFileSync(
    chrome,
    `#!/bin/sh
for arg in "$@"; do case "$arg" in --user-data-dir=*) profile="\${arg#--user-data-dir=}";; esac; done
printf '%s\\n' "$TMPDIR" "$TMP" "$TEMP" "$profile" "$(pwd -P)" "$BREAKPAD_DUMP_LOCATION" "$PATH" > ${shText(seen)}
: > "$TMPDIR/.com.google.Chrome.AbCdEf"
exit 3
`,
    { mode: 0o755 },
  );
  // Loaded before the kit: the system says it is macOS, where the browser
  // gets no stand-ins and its temp folder as the run has it.
  const mac = path.join(parent, "mac.js");
  fs.writeFileSync(mac, 'Object.defineProperty(process, "platform", { value: "darwin" });\n');
  const here = fs.realpathSync(parent);
  const folders = ["/usr/bin", "/bin"];
  // Temp folders given from the folder that holds them, where the run is
  // started, by the bytes of their whole path: the longest whose profile
  // leaves room for the socket, 107 bytes with it, and one more; and the
  // longest that leaves room for it itself.
  const room = 107 - "/".length - 32 - "/SingletonSocket".length;
  for (const [size, temp] of [
    [room - 1 - made.length, "profile"],
    [room - made.length, "."],
    [room, "."],
  ]) {
    const tmp = "t".repeat(size - Buffer.byteLength(here) - 1);
    const whole = path.join(here, tmp);
    fs.mkdirSync(whole);
    for (const node of [[], ["-r", mac]]) {
      const linux = !node.length && process.platform !== "darwin";
      fs.rmSync(seen, { force: true });
      const run = spawnSync(process.execPath, [...node, CLI, "http://127.0.0.1:9/", "--out", path.join(here, "out")], { cwd: here, encoding: "utf8", env: { ...process.env, CHROME_PATH: chrome, TMPDIR: tmp, TMP: "tmp", TEMP: here, PATH: ["there", "", ...folders, "."].join(path.delimiter) }, timeout: 60_000 });
      assert.equal(run.status, 1, run.stderr);
      assert.match(run.stderr, /^easyfontkit: chrome did not start: CHROME_PATH is .*, which ended before it answered/);
      const [given, other, third, profile, started, dumps, looked] = fs.readFileSync(seen, "utf8").split("\n");
      assert.equal(path.dirname(profile), whole);
      assert.match(path.basename(profile), /^easyfontkit-chrome-\w{6}$/);
      assert.equal(started, profile, "the browser is started in its profile");
      assert.equal(given, linux ? { profile, ".": "." }[temp] : whole);
      assert.deepEqual([other, third], [path.join(here, "tmp"), here]);
      assert.equal(dumps, path.join(profile, "Crash Reports"), "the crash reports, in the throwaway profile");
      assert.deepEqual(looked.split(path.delimiter), [...(linux ? [path.join(profile, "stand-ins")] : []), ...folders]);
      assert.deepEqual(fs.readdirSync(whole), linux ? [] : [".com.google.Chrome.AbCdEf"], "the profile is removed, on Linux with all the browser left");
      fs.rmSync(path.join(whole, ".com.google.Chrome.AbCdEf"), { force: true });
    }
  }
});

// Linux mounts an NTFS disk so. Chrome ends as it starts where the folder of
// its socket has another mode than 700, and the profile, the run's temp
// folder and "." are all on that disk. The folders the kit makes there have
// mode 777 here, and in the last round every folder it makes by a name of its
// own does, as where /tmp and /var/tmp are on such a disk too.
test("where the temp folder's disk gives every folder the same mode, the browser is given a temp folder of the run's own in /tmp or /var/tmp, on macOS as on Linux, which goes with all in it as the profile does, and where they give it too it is given what it was before", { skip: process.platform === "win32" && "the browser here is a shell script" }, (t) => {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-mode-")));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const temp = path.join(parent, "tmp");
  fs.mkdirSync(temp);
  // A browser that writes down its temp folder, that folder's mode and its
  // profile, leaves a file in a folder there, as Chrome its socket, and quits.
  const seen = path.join(parent, "seen");
  const chrome = path.join(parent, "chrome");
  fs.writeFileSync(
    chrome,
    `#!/bin/sh
for arg in "$@"; do case "$arg" in --user-data-dir=*) profile="\${arg#--user-data-dir=}";; esac; done
printf '%s\\n' "$TMPDIR" "$(ls -ld "$TMPDIR" | cut -c1-10)" "$profile" > ${shText(seen)}
mkdir "$TMPDIR/com.google.Chrome.AbCdEf" && : > "$TMPDIR/com.google.Chrome.AbCdEf/SingletonSocket"
exit 3
`,
    { mode: 0o755 },
  );
  const mac = path.join(parent, "mac.js");
  fs.writeFileSync(mac, 'Object.defineProperty(process, "platform", { value: "darwin" });\n');
  const oneMode = path.join(parent, "one-mode.js");
  for (const everywhere of [false, true]) {
    const asked = path.join(parent, `asked-${everywhere}`);
    fs.writeFileSync(
      oneMode,
      `const fs = require("node:fs");
const real = fs.mkdtempSync;
fs.mkdtempSync = (at, ...rest) => {
  const made = real(at, ...rest);
  if (${everywhere} || made.startsWith(${JSON.stringify(`${temp}/`)})) fs.chmodSync(made, 0o777);
  fs.appendFileSync(${JSON.stringify(asked)}, made + "\\n");
  return made;
};
`,
    );
    for (const node of [[], ["-r", mac]]) {
      const linux = !node.length && process.platform !== "darwin";
      fs.rmSync(asked, { force: true });
      const run = spawnSync(process.execPath, [...node, "-r", oneMode, CLI, "http://127.0.0.1:9/", "--out", path.join(parent, "out")], { encoding: "utf8", env: { ...process.env, CHROME_PATH: chrome, TMPDIR: temp }, timeout: 60_000 });
      assert.match(run.stderr, /^easyfontkit: chrome did not start: CHROME_PATH is .*, which ended before it answered/);
      const [given, mode, profile] = fs.readFileSync(seen, "utf8").split("\n");
      assert.equal(path.dirname(profile), temp);
      if (everywhere) assert.equal(given, !linux ? temp : Buffer.byteLength(profile) + 1 + 32 + 16 <= 107 ? profile : ".");
      else {
        assert.match(given, /^(?:\/tmp|\/var\/tmp)\/easyfontkit-chrome-\w{6}$/);
        assert.equal(mode, "drwx------");
      }
      const made = fs.readFileSync(asked, "utf8").split("\n").slice(0, -1);
      assert.deepEqual([made[0], made.length], [profile, everywhere ? 3 : 2]);
      assert.deepEqual(made.filter((folder) => fs.existsSync(folder)), [], "all it made is gone");
      // What a browser left in the run's own temp folder is that folder's.
      fs.rmSync(path.join(temp, "com.google.Chrome.AbCdEf"), { recursive: true, force: true });
      assert.deepEqual(fs.readdirSync(temp), []);
    }
  }
});

// Node 24's fs.rmSync gives up without an error, and leaves the folder, once
// something in it is gone before it comes to it, as when a helper of the
// browser's that is ending removes its own files, and its retries do not wait.
test("the browser's profile goes though the first removals of it end without a word, or say that something in it is still used, and leave it, and one that says the folder may not be changed is not tried again", { skip: process.platform === "win32" && "the browser here is a shell script" }, (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-stays-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const chrome = path.join(parent, "chrome");
  fs.writeFileSync(chrome, "#!/bin/sh\nexit 3\n", { mode: 0o755 });
  const temp = path.join(parent, "tmp");
  fs.mkdirSync(temp);
  const preload = path.join(parent, "removals.js");
  const asked = path.join(parent, "asked");
  for (const [answers, left] of [
    [["", ""], 3],
    [["ENOTEMPTY", "", "EBUSY"], 4],
    [["EMFILE", "ENFILE", "ENOENT", "EPERM"], 5],
    [["EACCES"], 1],
  ]) {
    fs.writeFileSync(preload, `const fs = require("node:fs");
const answers = ${JSON.stringify(answers)};
const real = fs.rmSync;
fs.rmSync = (at, ...rest) => {
  if (!/^easyfontkit-chrome-\\w{6}$/.test(require("node:path").basename(String(at)))) return real(at, ...rest);
  // By a clock nobody sets: in a container Date.now() gave 189 ms between two
  // removals the run waits 200 ms between.
  fs.appendFileSync(${JSON.stringify(asked)}, Math.round(performance.now()) + "\\n");
  if (!answers.length) return real(at, ...rest);
  const code = answers.shift();
  if (code) throw Object.assign(new Error(code), { code });
};
`);
    fs.rmSync(asked, { force: true });
    const run = spawnSync(process.execPath, ["-r", preload, CLI, "http://127.0.0.1:9/", "--out", path.join(parent, "out")], { encoding: "utf8", env: { ...process.env, CHROME_PATH: chrome, TMPDIR: temp }, timeout: 60_000 });
    assert.match(run.stderr, /^easyfontkit: chrome did not start: CHROME_PATH is .*, which ended before it answered/);
    const times = fs.readFileSync(asked, "utf8").split("\n").slice(0, -1).map(Number);
    // Off Linux it is looked for five times more, as a helper can make it anew.
    assert.equal(times.length, left + (process.platform === "linux" ? 0 : 5), JSON.stringify(answers));
    // 100 ms after the first, and as much longer after each.
    for (let n = 1; n < left; n++) assert.ok(times[n] - times[n - 1] >= 100 * n - 5, `${JSON.stringify(answers)}: ${times.map((time) => time - times[0])}`);
    assert.deepEqual(fs.readdirSync(temp), [], JSON.stringify(answers));
  }
});

// Whoever may write in the temp folder and finds no sticky bit there can move the
// profile away while the browser runs, and give its name to something else of
// this user's: until 0.2.4 the run then removed all of that at its end.
test("in a temp folder where others may give what is there another name, the browser's profile is a folder in the one of its name, the browser makes nothing beside it, and what comes to its name while the browser runs, or as the profile is removed, stays as it is; on macOS the folder of the browser's socket stays there too", { skip: process.platform === "win32" && "the browser here is a shell script" }, (t) => {
  // Where a temp folder has room for the socket Chrome makes in it, and the
  // profile there has none.
  const { folder: parent, skip } = socketFolder("efk-", path.join("t0", "x".repeat(32), "SingletonSocket"));
  if (skip) return t.skip(skip);
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  // A browser that writes down its temp folder and its profile, makes the
  // folder of its socket in that temp folder, and quits, after `swap`.
  const seen = path.join(parent, "seen");
  const chrome = path.join(parent, "chrome");
  const browser = (swap) => fs.writeFileSync(
    chrome,
    `#!/bin/sh
for arg in "$@"; do case "$arg" in --user-data-dir=*) profile="\${arg#--user-data-dir=}";; esac; done
printf '%s\\n' "$TMPDIR" "$profile" > ${shText(seen)}
mkdir "$TMPDIR/com.google.Chrome.AbCdEf" && : > "$TMPDIR/com.google.Chrome.AbCdEf/SingletonSocket" && ln -s "$TMPDIR/com.google.Chrome.AbCdEf/SingletonSocket" "$profile/SingletonSocket"
${swap}
exit 3
`,
    { mode: 0o755 },
  );
  const mac = path.join(parent, "mac.js");
  fs.writeFileSync(mac, 'Object.defineProperty(process, "platform", { value: "darwin" });\n');
  // What has the profile's name in the temp folder moved away, and another
  // folder of this user's put at the profile's path.
  const whileItRuns = 'cd / && for made in "$TEMP_LOOKED_AT"/easyfontkit-chrome-*; do mv "$made" "$made.moved"; done && mkdir -p "$profile" && echo mine > "$profile/notes.txt"';
  // The same once the first removal of the profile has ended with `code`: the
  // kit tries again after EBUSY, and goes on by itself, one entry after the
  // other, after EACCES.
  const asItGoes = (code) => {
    const preload = path.join(parent, `swap-${code}.js`);
    fs.writeFileSync(preload, `const fs = require("node:fs");
const path = require("node:path");
const real = fs.rmSync;
fs.rmSync = (at, ...rest) => {
  const made = /^(.*\\/easyfontkit-chrome-\\w{6})(?:\\/[0-9a-f]{16})?$/.exec(String(at));
  if (!made) return real(at, ...rest);
  fs.rmSync = real;
  fs.renameSync(made[1], made[1] + ".moved");
  fs.mkdirSync(String(at), { recursive: true });
  fs.writeFileSync(path.join(String(at), "notes.txt"), "mine\\n");
  throw Object.assign(new Error("${code}"), { code: "${code}" });
};
`);
    return ["-r", preload];
  };
  let n = 0;
  const shared = (node, swap = "") => {
    const temp = path.join(fs.realpathSync(parent), `t${n++}`);
    fs.mkdirSync(temp);
    fs.chmodSync(temp, 0o777);
    browser(swap);
    const run = spawnSync(process.execPath, [...node, CLI, "http://127.0.0.1:9/", "--out", path.join(parent, "out")], { encoding: "utf8", env: { ...process.env, CHROME_PATH: chrome, TMPDIR: temp, TEMP_LOOKED_AT: temp }, timeout: 60_000 });
    assert.match(run.stderr, /^easyfontkit: chrome did not start: CHROME_PATH is .*, which ended before it answered/);
    const [given, profile] = fs.readFileSync(seen, "utf8").split("\n");
    return { temp, given, profile };
  };
  const plain = shared([]);
  assert.match(plain.profile.slice(plain.temp.length), /^\/easyfontkit-chrome-\w{6}\/[0-9a-f]{16}$/);
  if (process.platform !== "darwin") {
    assert.equal(plain.given, ".", "the browser makes nothing in the temp folder itself");
    assert.deepEqual(fs.readdirSync(plain.temp), [], "all of the run's is gone");
  }
  const onMac = shared(["-r", mac]);
  assert.equal(onMac.given, onMac.temp);
  assert.deepEqual(fs.readdirSync(onMac.temp), ["com.google.Chrome.AbCdEf"], "the profile is gone, and the folder of a name others may give away stays");
  for (const [node, swap] of [[[], whileItRuns], [asItGoes("EBUSY")], [asItGoes("EACCES")]]) {
    const { temp, profile } = shared(node, swap);
    assert.equal(fs.readFileSync(path.join(profile, "notes.txt"), "utf8"), "mine\n", "a file the run did not make is there");
    assert.equal(fs.readdirSync(temp).filter((name) => name.endsWith(".moved")).length, 1);
  }
});

// An NTFS disk as Linux mounts it, and a folder there as a team's or a person's
// temp folder: every folder on it has mode 777, the temp folder too.
test("where others may write in the temp folder and its disk gives every folder the same mode, the browser's profile is made in /tmp or /var/tmp, which goes, and where they give it too the run says so before the browser starts, with nothing left there", { skip: process.platform === "win32" && "the browser here is a shell script" }, (t) => {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-open-")));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const temp = path.join(parent, "tmp");
  fs.mkdirSync(temp);
  fs.chmodSync(temp, 0o777);
  const seen = path.join(parent, "seen");
  const chrome = path.join(parent, "chrome");
  fs.writeFileSync(
    chrome,
    `#!/bin/sh
for arg in "$@"; do case "$arg" in --user-data-dir=*) profile="\${arg#--user-data-dir=}";; esac; done
printf '%s\\n' "$profile" "$(ls -ld "$profile" | cut -c1-10)" > ${shText(seen)}
exit 3
`,
    { mode: 0o755 },
  );
  const preload = path.join(parent, "one-mode.js");
  const asked = path.join(parent, "asked");
  const run = (everywhere) => {
    fs.rmSync(asked, { force: true });
    fs.rmSync(seen, { force: true });
    fs.writeFileSync(
      preload,
      `const fs = require("node:fs");
const real = fs.mkdtempSync;
fs.mkdtempSync = (at, ...rest) => {
  const made = real(at, ...rest);
  if (${everywhere} || made.startsWith(${JSON.stringify(`${temp}/`)})) fs.chmodSync(made, 0o777);
  fs.appendFileSync(${JSON.stringify(asked)}, made + "\\n");
  return made;
};
`,
    );
    const { stderr } = spawnSync(process.execPath, ["-r", preload, CLI, "http://127.0.0.1:9/", "--out", path.join(parent, "out")], { encoding: "utf8", env: { ...process.env, CHROME_PATH: chrome, TMPDIR: temp }, timeout: 60_000 });
    const made = fs.readFileSync(asked, "utf8").split("\n").slice(0, -1);
    assert.deepEqual(made.filter((folder) => fs.existsSync(folder)), [], "all it made is gone");
    assert.deepEqual(fs.readdirSync(temp), []);
    return stderr;
  };
  assert.match(run(false), /^easyfontkit: chrome did not start: CHROME_PATH is .*, which ended before it answered/);
  const [profile, mode] = fs.readFileSync(seen, "utf8").split("\n");
  assert.match(profile, /^(?:\/tmp|\/var\/tmp)\/easyfontkit-chrome-\w{6}$/);
  assert.equal(mode, "drwx------");
  assert.equal(run(true), `easyfontkit: chrome did not start: easyfontkit could not make the browser's profile in ${temp} (its disk gives every folder the same mode, so others could write in the profile, and neither /tmp nor /var/tmp takes one). Set TMPDIR to a folder this user may write in, with room to spare.\n`);
  assert.equal(fs.existsSync(seen), false, "no browser was started");
});

test("a temp folder that is no full path, in a start folder whose path the system does not give, is told as that before the browser starts, by a caller of launch() too", { skip: process.platform === "win32" && "no executable scripts of this kind on Windows" }, async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-relative-"));
  const started = path.join(parent, "started");
  const chrome = path.join(parent, "chrome");
  fs.writeFileSync(chrome, `#!/bin/sh\necho started > ${shText(started)}\n`, { mode: 0o755 });
  const { cwd } = process;
  const saved = Object.fromEntries(["CHROME_PATH", "TMPDIR"].map((name) => [name, process.env[name]]));
  t.after(() => {
    process.cwd = cwd;
    for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    fs.rmSync(parent, { recursive: true, force: true });
  });
  Object.assign(process.env, { CHROME_PATH: chrome, TMPDIR: "tmp" });
  for (const [code, why] of [
    ["ENOENT", "the folder the run was started in is gone"],
    ["ENAMETOOLONG", "the folder the run was started in has a path longer than the system takes"],
    ["EPERM", "the system does not give the path of the folder the run was started in (EPERM)"],
  ]) {
    process.cwd = () => {
      throw Object.assign(new Error(`${code}: uv_cwd`), { code, syscall: "uv_cwd" });
    };
    await assert.rejects(launch({ width: 100, height: 100 }), { message: `chrome did not start: easyfontkit could not make the browser's profile in tmp, as ${why}. Set TMPDIR to the full path of a folder this user may write in, with room to spare.` });
    // makeFontKit() asks before that, for a folder of its caller's that is no
    // full path either.
    await assert.rejects(makeFontKit("http://127.0.0.1:9/", { dir: "fonts/acme" }), { message: new RegExp(`^${why[0].toUpperCase()}${why.slice(1).replace(/[()]/g, "\\$&")}, so no kit was made\\. Run it from .*, or give --out and TMPDIR as full paths\\.$`) });
  }
  process.cwd = cwd;
  assert.equal(fs.existsSync(started), false, "the browser was started");
});

test("the line of user-dirs.dirs that names the browser's download folder is written only for a path the file can hold: none with a line feed in it, and none that makes the line longer than the 511 bytes the browser reads of one, its escapes counted", () => {
  // 511 bytes less XDG_DOWNLOAD_DIR=, the two quotes and the line feed.
  const most = 511 - 17 - 3;
  const folder = (bytes, name = "a") => `/${name.repeat(bytes)}`.slice(0, bytes);
  const line = (file) => `XDG_DOWNLOAD_DIR="${file}"\n`;
  assert.equal(downloadLine("/tmp/x/Downloads"), line("/tmp/x/Downloads"));
  assert.equal(downloadLine('/a"b\\c$d`e\rf'), line('/a\\"b\\\\c\\$d\\`e\rf'));
  assert.equal(downloadLine(folder(most)), line(folder(most)));
  assert.equal(Buffer.byteLength(line(folder(most))), 511);
  assert.equal(downloadLine(folder(most + 1)), null);
  // Counted in bytes, an é as two, and a $ with the backslash before it.
  assert.equal(downloadLine(`/${"é".repeat((most - 1) / 2)}`), line(`/${"é".repeat((most - 1) / 2)}`));
  assert.equal(downloadLine(`/${"é".repeat((most - 1) / 2)}a`), null);
  assert.equal(downloadLine(`${folder(most - 2)}$`), line(`${folder(most - 2)}\\$`));
  assert.equal(downloadLine(`${folder(most - 1)}$`), null);
  for (const file of ["/a\nb", "/a\n", '/tmp/x\nXDG_DOWNLOAD_DIR="/home/me/Documents"\n']) assert.equal(downloadLine(file), null, JSON.stringify(file));
});

test("on Linux, the browser's download folder is in its profile: its config folder there names that folder in user-dirs.dirs and links to every other entry of the user's own, which stays as it was when the profile goes", { skip: ["darwin", "win32"].includes(process.platform) && "Chrome reads its download folder from user-dirs.dirs on Linux and the like only" }, async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-config-"));
  const saved = Object.fromEntries(["CHROME_PATH", "HOME", "TMPDIR", "XDG_CONFIG_HOME"].map((name) => [name, process.env[name]]));
  process.env.TMPDIR = parent;
  // A browser that writes down its config folder, what user-dirs.dirs
  // there says, and where each entry of that folder leads, then quits.
  const seen = path.join(parent, "seen");
  process.env.CHROME_PATH = path.join(parent, "chrome");
  fs.writeFileSync(
    process.env.CHROME_PATH,
    `#!/bin/sh
{ printf '%s\\n' "$XDG_CONFIG_HOME"; cat "$XDG_CONFIG_HOME/user-dirs.dirs"; for entry in "$XDG_CONFIG_HOME"/*; do printf '%s %s\\n' "\${entry##*/}" "$(readlink "$entry")"; done; } > ${shText(seen)}
`,
    { mode: 0o755 },
  );
  // The user's own config folder, as ~/.config and as XDG_CONFIG_HOME.
  const config = (folder) => {
    fs.mkdirSync(path.join(folder, "fontconfig"), { recursive: true });
    fs.writeFileSync(path.join(folder, "fontconfig", "fonts.conf"), "<fontconfig/>\n");
    fs.writeFileSync(path.join(folder, "mimeapps.list"), "[Default Applications]\n");
    fs.writeFileSync(path.join(folder, "user-dirs.dirs"), 'XDG_DOWNLOAD_DIR="$HOME/Downloads"\n');
    return fs.readdirSync(folder).sort();
  };
  const home = path.join(parent, "home");
  const own = config(path.join(home, ".config"));
  const elsewhere = path.join(parent, "elsewhere");
  config(elsewhere);
  process.env.HOME = home;
  try {
    for (const [given, folder] of [
      [undefined, path.join(home, ".config")],
      [elsewhere, elsewhere],
    ]) {
      if (given === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = given;
      fs.rmSync(seen, { force: true });
      await assert.rejects(launch({ width: 800, height: 600 }), /did not start/);
      const [at, dirs, ...links] = fs.readFileSync(seen, "utf8").trim().split("\n").map((line) => line.trimEnd());
      const profile = path.dirname(at);
      assert.equal(path.basename(at), "config");
      assert.ok(path.basename(profile).startsWith("easyfontkit-chrome-"), profile);
      // The path in quotes, with a backslash before a quote, a backslash, a $
      // or a backquote, as the file is read.
      const quoted = path.join(profile, "Downloads").replace(/["\\$`]/g, "\\$&");
      assert.equal(dirs, `XDG_DOWNLOAD_DIR="${quoted}"`);
      assert.deepEqual(links.sort(), [`fontconfig ${path.join(folder, "fontconfig")}`, `mimeapps.list ${path.join(folder, "mimeapps.list")}`, "user-dirs.dirs"]);
      assert.equal(fs.existsSync(profile), false, "the profile is removed");
      assert.deepEqual(fs.readdirSync(folder).sort(), own, "the user's own config folder is as it was");
      assert.equal(fs.readFileSync(path.join(folder, "fontconfig", "fonts.conf"), "utf8"), "<fontconfig/>\n");
    }
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("on Linux, the browser's PATH starts with a folder in its profile of stand-ins for xdg-open, xdg-email, xdg-settings and the browsers xdg-open goes on to, each a link to itself, so a start of each by its name as Chrome starts it, through glibc's execvp, fails with ELOOP and starts nothing, not even a program of that name later on PATH, also from a temp folder mounted noexec, and the rest of PATH is its folders given as whole paths, as they were", { skip: ["darwin", "win32"].includes(process.platform) && "Chrome hands such addresses to the system on macOS and Windows" }, async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-handlers-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  // A browser that writes down its PATH, where each stand-in leads, and what
  // came of starting each by its name through PATH as Chrome does, with
  // env, which looks on PATH with execvp as Chrome's own start of a program
  // does (a shell looks on PATH by itself, and goes past a name it cannot
  // follow), then quits. A program of that name later on PATH writes down
  // that it was started, in place of a real one. Until 0.2.0 each stand-in
  // was a link to true, which started with the address on its command line.
  const seen = path.join(parent, "seen");
  const later = path.join(parent, "later");
  fs.mkdirSync(later);
  for (const name of HANDLERS) fs.writeFileSync(path.join(later, name), `#!/bin/sh\necho "started $0" >> ${shText(seen)}\n`, { mode: 0o755 });
  const chrome = path.join(parent, "chrome");
  fs.writeFileSync(
    chrome,
    `#!/bin/sh
{ printf '%s\\n' "$PATH"; for name in ${HANDLERS.join(" ")}; do printf '%s %s ' "$name" "$(readlink "\${PATH%%:*}/$name")"; env "$name" mailto:hello@example.com >/dev/null 2>&1; printf '%s\\n' "$?"; done; } >> ${shText(seen)}
`,
    { mode: 0o755 },
  );
  const ownPath = `${later}${path.delimiter}${process.env.PATH}`;
  const check = async (env, wrap) => {
    fs.rmSync(seen, { force: true });
    // In a process of its own, so a run in a mount namespace can be given a
    // temp folder mounted noexec.
    const script = `const { launch } = require(${JSON.stringify(path.resolve(__dirname, "../skills/easyfontkit/scripts/lib/chrome"))}); launch({ width: 800, height: 600 }).then(() => process.exit(2), (err) => { console.error(err.message); process.exit(/did not start/.test(err.message) ? 0 : 1); });`;
    const command = [...wrap, process.execPath, "-e", script];
    const result = await new Promise((resolve) => {
      const child = spawn(command[0], command.slice(1), { env: { ...process.env, ...env, CHROME_PATH: chrome, PATH: ownPath }, stdio: ["ignore", "ignore", "pipe"] });
      let stderr = "";
      child.stderr.on("data", (chunk) => (stderr += chunk));
      child.on("close", (status) => resolve({ status, stderr }));
    });
    assert.equal(result.status, 0, result.stderr);
    const [first, ...lines] = fs.readFileSync(seen, "utf8").trim().split("\n");
    const [folder, ...rest] = first.split(path.delimiter);
    assert.equal(path.basename(folder), "stand-ins");
    assert.ok(path.basename(path.dirname(folder)).startsWith("easyfontkit-chrome-"), folder);
    assert.equal(rest.join(path.delimiter), ownPath.split(path.delimiter).filter((dir) => path.isAbsolute(dir)).join(path.delimiter), "the rest of PATH is its whole folders as they were");
    // env says it could not run the program with 126 (GNU's and uutils'
    // coreutils alike) and that it found none with 127: never 0, which a
    // program that started and ended well gives.
    assert.deepEqual(
      lines.map((line) => line.replace(/ (126|127)$/, " failed")),
      HANDLERS.map((name) => `${name} ${name} failed`),
      "each leads to itself, and its start fails",
    );
    return folder;
  };
  const folder = await check({ TMPDIR: parent }, []);
  assert.equal(fs.existsSync(folder), false, "the stand-ins go with the profile");
  // A temp folder on a tmpfs mounted noexec, in a mount namespace of the
  // test's own, where this user is root.
  const mount = path.join(parent, "noexec");
  fs.mkdirSync(mount);
  const wrap = ["unshare", "-rm", "sh", "-c", 'mount -t tmpfs -o noexec,size=4m tmpfs "$1" && shift && exec "$@"', "sh", mount];
  const probe = spawnSync(wrap[0], [...wrap.slice(1), "true"], { encoding: "utf8" });
  if (probe.status !== 0) t.diagnostic(`no mount namespace for this user here: ${(probe.stderr || String(probe.error)).trim()}`);
  else await check({ TMPDIR: mount }, wrap);
  // No program of those names later on PATH was started by any of them.
  assert.equal(fs.existsSync(seen) ? fs.readFileSync(seen, "utf8").includes("started ") : false, false, "nothing later on PATH started");
});

test("on Linux, the PATH the browser gets holds after the stand-ins only the folders of the run's PATH given as whole paths, in their order: an empty entry, . and a folder given from the one the browser starts in are left out, so a program put in that folder never runs where the browser starts one by its name, as Chrome does through execvp", { skip: ["darwin", "win32"].includes(process.platform) && "the stand-ins and the browser's PATH are set on Linux only" }, (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-browser-path-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const ran = path.join(parent, "ran");
  const seen = path.join(parent, "seen");
  // A program the browser starts by its name, put in the folder the run and
  // the browser start in, and in a folder there.
  for (const folder of [parent, path.join(parent, "there")]) {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, "kitplanted"), `#!/bin/sh\necho "$0" >> ${shText(ran)}\n`, { mode: 0o755 });
  }
  // A browser that writes down its PATH and starts kitplanted by its name,
  // as a shell looks it up on PATH, as the script google-chrome is on Linux
  // starts readlink, dirname, mkdir and cat, and with env, which looks on
  // PATH with execvp, as Chrome's own start of xdg-settings or xdg-email
  // does, then quits.
  const chrome = path.join(parent, "bin", "chrome");
  fs.mkdirSync(path.dirname(chrome));
  fs.writeFileSync(chrome, `#!/bin/sh\nprintf '%s\\n' "$PATH" > ${shText(seen)}\nkitplanted >/dev/null 2>&1\nenv kitplanted >/dev/null 2>&1\nexit 3\n`, { mode: 0o755 });
  const own = process.env.PATH || "/usr/bin:/bin";
  const whole = own.split(path.delimiter).filter((dir) => path.isAbsolute(dir));
  const d = path.delimiter;
  for (const given of [`.${d}${own}`, `${d}${own}`, `there${d}${own}`, `${own}${d}`, `${own}${d}${d}there`, `there${d}.${d}${d}${own}`]) {
    fs.rmSync(seen, { force: true });
    const run = spawnSync(process.execPath, [path.resolve(__dirname, "../skills/easyfontkit/scripts/easyfontkit.js"), "http://127.0.0.1:9/", "--out", path.join(parent, "out")], { cwd: parent, encoding: "utf8", env: { ...process.env, CHROME_PATH: chrome, PATH: given }, timeout: 60_000 });
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stderr, /^easyfontkit: chrome did not start: CHROME_PATH is .*, which ended before it answered/, given);
    const [folder, ...rest] = fs.readFileSync(seen, "utf8").trim().split(d);
    assert.equal(path.basename(folder), "stand-ins", given);
    assert.deepEqual(rest, whole, given);
  }
  assert.equal(fs.existsSync(ran), false, "no program put in the folder the browser starts in ran");
});

test("on Linux, the browser starts with a session bus where nothing listens, a socket in its profile that is never made, and with no display, no DISPLAY and a Wayland display that is a socket in its profile that is never made, whatever bus and display this process has, so it cannot hand an address to the desktop's portal and a program it starts finds no display", { skip: ["darwin", "win32"].includes(process.platform) ? "Chrome asks the system on macOS and Windows" : !fs.existsSync("/bin/bash") && "no bash, which the stand-in browser reads the bus's address with" }, async (t) => {
  // A temp folder whose path has a space and a comma in it, which a D-Bus
  // address writes as %20 and %2c.
  const parent = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-bus-")), "te mp,1");
  fs.mkdirSync(parent);
  t.after(() => fs.rmSync(path.dirname(parent), { recursive: true, force: true }));
  // A bus of this process's that a connection would reach, as a desktop's
  // session bus is, and a display: a Wayland one that listens in a runtime
  // folder of the test's own, where a Wayland program looks for one with
  // WAYLAND_DISPLAY unset, and the names of an X one and a Wayland socket.
  // Both sockets are made where their paths fit a socket's address
  // (socketFolder): under a temp folder of 99 bytes, Node cut both paths to
  // one and the second could not listen (EADDRINUSE).
  const room = socketFolder("easyfontkit-bus-", path.join("run", "wayland-0"));
  if (room.skip) return t.skip(room.skip);
  t.after(() => fs.rmSync(room.folder, { recursive: true, force: true }));
  const desktop = path.join(room.folder, "desktop-bus");
  const listening = require("node:net").createServer().listen(desktop);
  await new Promise((resolve) => listening.once("listening", resolve));
  t.after(() => listening.close());
  const runtime = path.join(room.folder, "run");
  fs.mkdirSync(runtime, { mode: 0o700 });
  const wayland = require("node:net").createServer().listen(path.join(runtime, "wayland-0"));
  await new Promise((resolve) => wayland.once("listening", resolve));
  t.after(() => wayland.close());
  // Where Python can load libwayland-client, the browser asks it for a
  // display, as a program it started would.
  const probe = "import ctypes, ctypes.util; w = ctypes.CDLL(ctypes.util.find_library('wayland-client') or 'libwayland-client.so.0'); w.wl_display_connect.restype = ctypes.c_void_p; w.wl_display_connect.argtypes = [ctypes.c_char_p]; print('display' if w.wl_display_connect(None) else 'none')";
  const client = spawnSync("python3", ["-I", "-c", probe], { encoding: "utf8", env: { PATH: process.env.PATH, XDG_RUNTIME_DIR: runtime, WAYLAND_DISPLAY: "wayland-0" }, timeout: 10_000 });
  const canAsk = client.status === 0 && client.stdout.trim() === "display";
  // A browser that writes down the bus it was given, whether anything is at
  // the path that address names, its displays, whether anything is at its
  // Wayland one, and what a Wayland program it starts finds with no Wayland
  // socket handed to it, then quits. That program's answer is what it
  // prints; what it says on its error stream is let go, as libwayland's
  // words on a display path longer than a socket's address can be, which
  // the profile's is with a long temp folder.
  const seen = path.join(path.dirname(parent), "seen");
  const chrome = path.join(path.dirname(parent), "chrome");
  fs.writeFileSync(
    chrome,
    `#!/bin/bash
bus=$(printf '%b' "$(printf '%s' "\${DBUS_SESSION_BUS_ADDRESS#unix:path=}" | sed 's/%/\\\\x/g')")
{ printf '%s\\n' "$DBUS_SESSION_BUS_ADDRESS"; [ -e "$bus" ] && echo there || echo nothing; printf '%s|%s|%s\\n' "\${DISPLAY-unset}" "\${WAYLAND_DISPLAY-unset}" "\${WAYLAND_SOCKET-unset}"; [ -e "\${WAYLAND_DISPLAY-}" ] && echo there || echo nothing; ${canAsk ? `env -u WAYLAND_SOCKET python3 -I -c ${shText(probe)} 2>/dev/null` : "echo none"}; } > ${shText(seen)}
exit 3
`,
    { mode: 0o755 },
  );
  const names = ["CHROME_PATH", "TMPDIR", "DBUS_SESSION_BUS_ADDRESS", "DISPLAY", "WAYLAND_DISPLAY", "WAYLAND_SOCKET", "XDG_RUNTIME_DIR"];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  Object.assign(process.env, { CHROME_PATH: chrome, TMPDIR: parent, DBUS_SESSION_BUS_ADDRESS: `unix:path=${desktop}`, DISPLAY: ":99", WAYLAND_DISPLAY: "wayland-0", WAYLAND_SOCKET: "99", XDG_RUNTIME_DIR: runtime });
  setTimeLimit(30_000);
  await assert.rejects(launch({ width: 800, height: 600 }), /ended before it answered: it printed nothing and exited with 3\./);
  const [address, there, displays, waylandThere, found] = fs.readFileSync(seen, "utf8").trim().split("\n");
  const profile = /^unix:path=(.+)\/no-bus$/.exec(address);
  assert.ok(profile, address);
  assert.doesNotMatch(address, /[ ,]/, "a space and a comma are written as %xx");
  assert.equal(path.dirname(decodeURIComponent(profile[1])), parent);
  assert.match(path.basename(decodeURIComponent(profile[1])), /^easyfontkit-chrome-/);
  assert.equal(there, "nothing", "the bus the browser was given leads nowhere");
  assert.equal(displays, `unset|${path.join(decodeURIComponent(profile[1]), "no-display")}|unset`, "no X display, a Wayland display in the profile, and no Wayland socket");
  assert.equal(waylandThere, "nothing", "the Wayland display the browser was given leads nowhere");
  if (canAsk) assert.equal(found, "none", "a Wayland program the browser starts finds no display");
  else t.diagnostic("no Python with libwayland-client to ask for a Wayland display");
  assert.deepEqual(fs.readdirSync(parent), [], "the profile went");
});

test("on Linux, a temp folder whose path has a : in it, which parts the folders of PATH, stops the run before the browser starts, with nothing made there and no out folder, as the stand-ins could not come first on the browser's PATH: also a relative TMPDIR, by the whole path it names from a folder whose path has one, and a stand-ins' folder that has one however it came to; a relative TMPDIR in a folder removed before the run started is said to name none", { skip: ["darwin", "win32"].includes(process.platform) && "the stand-ins are for Linux" }, (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-colon-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  // A browser that writes down that it was started.
  const started = path.join(parent, "started");
  const chrome = path.join(parent, "chrome");
  fs.writeFileSync(chrome, `#!/bin/sh\necho started >> ${shText(started)}\n`, { mode: 0o755 });
  const parts = (what, folder) => `easyfontkit: chrome did not start: ${what}, ${folder}, has a : in it, which parts the folders of PATH, so the stand-ins that keep a site from starting a program of this machine could not come first on the browser's PATH. Set TMPDIR to a folder whose path has none.\n`;
  // Runs the kit from `cwd` with TMPDIR `given`, the temp folder `temp`
  // being where that leads, and node given `node` before the script: it
  // stops with 1 and starts no browser, and nothing is left in the temp
  // folder and no out folder is made. Gives what it printed.
  const refused = (cwd, given, temp, node = []) => {
    fs.mkdirSync(temp, { recursive: true });
    const out = path.join(parent, "out");
    const run = spawnSync(process.execPath, [...node, path.resolve(__dirname, "../skills/easyfontkit/scripts/easyfontkit.js"), "http://127.0.0.1:9/", "--out", out], { cwd, encoding: "utf8", env: { ...process.env, CHROME_PATH: chrome, TMPDIR: given }, timeout: 60_000 });
    assert.equal(run.status, 1, run.stderr);
    assert.equal(fs.existsSync(started), false, "the browser was not started");
    assert.deepEqual(fs.readdirSync(temp), [], "nothing was left in the temp folder");
    assert.equal(fs.existsSync(out), false, "no out folder");
    return run.stderr;
  };
  const temp = path.join(parent, "job:1");
  assert.equal(refused(parent, temp, temp), parts("the temp folder's path", temp));
  // A relative TMPDIR is the folder of that name in the one the run was
  // started in, whose path has the :, and so has the stand-ins' folder in
  // it: it is named by that whole path.
  const work = path.join(parent, "work:2");
  assert.equal(refused(work, "tmp", path.join(work, "tmp")), parts("the temp folder's path", path.join(work, "tmp")));
  // A profile whose own name has one, which no run makes today: the
  // stand-ins' folder in it is refused as it goes on PATH, named by its
  // path, and the profile goes.
  const plain = path.join(parent, "plain");
  const preload = path.join(parent, "colon-profile.js");
  fs.writeFileSync(preload, 'const fs = require("node:fs");\nconst made = fs.mkdtempSync;\nfs.mkdtempSync = (prefix, ...rest) => {\n  const dir = made(prefix, ...rest);\n  if (!String(prefix).includes("easyfontkit-chrome-")) return dir;\n  fs.renameSync(dir, `${dir}:x`);\n  return `${dir}:x`;\n};\n');
  const said = refused(plain, plain, plain, ["-r", preload]);
  const folder = /the path of the stand-ins' folder, (.+), has a : in it/.exec(said);
  assert.ok(folder, said);
  assert.match(folder[1], new RegExp(`^${plain.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/easyfontkit-chrome-\\w+:x/stand-ins$`));
  assert.equal(said, parts("the path of the stand-ins' folder", folder[1]));
  // A relative TMPDIR in a folder that was removed before the run started,
  // as by another shell, names no folder: the run says so, where it ended
  // with Node's own words.
  const gone = path.join(parent, "gone");
  fs.mkdirSync(gone);
  const out = path.join(parent, "out");
  const run = spawnSync("/bin/sh", ["-c", 'cd "$1" && rmdir "$1" && shift && exec "$@"', "sh", gone, process.execPath, path.resolve(__dirname, "../skills/easyfontkit/scripts/easyfontkit.js"), "http://127.0.0.1:9/", "--out", out], { encoding: "utf8", env: { ...process.env, CHROME_PATH: chrome, TMPDIR: "tmp" }, timeout: 60_000 });
  assert.equal(run.status, 1, run.stderr);
  assert.equal(run.stderr, "easyfontkit: chrome did not start: easyfontkit could not make the browser's profile in tmp, as the folder the run was started in is gone. Set TMPDIR to the full path of a folder this user may write in, with room to spare.\n");
  // One whose path the system does not give is told as that, and not as gone.
  const unnamed = path.join(parent, "unnamed.js");
  for (const [code, why] of [["EPERM", "the system does not give the path of the folder the run was started in (EPERM)"], ["ENOBUFS", "the folder the run was started in has a path longer than the system takes"]]) {
    fs.writeFileSync(unnamed, `process.cwd = () => {\n  throw Object.assign(new Error("${code}: uv_cwd"), { code: "${code}", syscall: "uv_cwd" });\n};\n`);
    const kept = spawnSync(process.execPath, ["-r", unnamed, path.resolve(__dirname, "../skills/easyfontkit/scripts/easyfontkit.js"), "http://127.0.0.1:9/", "--out", out], { encoding: "utf8", env: { ...process.env, CHROME_PATH: chrome, TMPDIR: "tmp" }, timeout: 60_000 });
    assert.equal(kept.stderr, `easyfontkit: chrome did not start: easyfontkit could not make the browser's profile in tmp, as ${why}. Set TMPDIR to the full path of a folder this user may write in, with room to spare.\n`);
    assert.equal(kept.status, 1);
  }
  assert.equal(fs.existsSync(started), false, "the browser was not started");
  assert.equal(fs.existsSync(out), false, "no out folder");
});

test("on Linux, a temp folder on a disk that takes no links, as a FAT or exFAT disk, stops the run before the browser starts and says the stand-ins need one that does, with nothing left there", { skip: ["darwin", "win32"].includes(process.platform) && "the stand-ins are for Linux" }, (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-nolinks-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const temp = path.join(parent, "tmp");
  fs.mkdirSync(temp);
  // Loaded before the kit: the disk refuses every link, as such a disk does,
  // with the system's EPERM.
  const preload = path.join(parent, "nolinks.js");
  fs.writeFileSync(preload, 'const fs = require("node:fs");\nfs.symlinkSync = (target, at) => {\n  throw Object.assign(new Error(`EPERM: operation not permitted, symlink \'${target}\' -> \'${at}\'`), { code: "EPERM", errno: -1, syscall: "symlink" });\n};\n');
  const started = path.join(parent, "started");
  const chrome = path.join(parent, "chrome");
  fs.writeFileSync(chrome, `#!/bin/sh\necho started >> ${shText(started)}\n`, { mode: 0o755 });
  const out = path.join(parent, "out");
  const run = spawnSync(process.execPath, ["-r", preload, path.resolve(__dirname, "../skills/easyfontkit/scripts/easyfontkit.js"), "http://127.0.0.1:9/", "--out", out], { encoding: "utf8", env: { ...process.env, CHROME_PATH: chrome, TMPDIR: temp }, timeout: 60_000 });
  assert.equal(run.status, 1, run.stderr);
  assert.equal(run.stderr, `easyfontkit: chrome did not start: the stand-ins that keep a site from starting a program of this machine are links, and the disk of the temp folder ${temp} takes none (operation not permitted). Set TMPDIR to a folder on a disk that takes links.\n`);
  assert.equal(fs.existsSync(started), false, "the browser was not started");
  assert.deepEqual(fs.readdirSync(temp), [], "nothing was left in the temp folder");
  assert.equal(fs.existsSync(out), false, "no out folder");
});

// The component updater downloads nothing during a run: a download it had
// begun when a run ends early leaves an empty folder in the temp folder.
// The browser of a run made more requests of its own: for its variations
// seed, for the accounts signed in, to sign up for Google's push messages
// and to report that it was used, and it tried the page's host over UDP.
// Each has its switch, and the three that no switch stops end inside the
// browser: two are given an address Chrome refuses to send to, and the third
// goes past the kit's proxy, where the browser's own lookup fails its name
// (see startBrowser in chrome.js). Everything else goes through that proxy,
// whatever proxy the environment names.
test("the browser is started with its component updater off and sent to a port Chrome refuses to send to (net::ERR_UNSAFE_PORT) besides, with no background networking and no HTTP/3, with Google's accounts and its check-in for push messages at a port it sends nothing to, and with the kit's own proxy for every address but the host its report of use goes to and every name failing in its own lookup, whatever proxy the environment names", { skip: process.platform === "win32" && "the stand-in browser is a shell script" }, async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-args-"));
  const saved = Object.fromEntries(["CHROME_PATH", "http_proxy", "https_proxy", "all_proxy"].map((name) => [name, process.env[name]]));
  Object.assign(process.env, { http_proxy: "http://127.0.0.1:9", https_proxy: "http://127.0.0.1:9", all_proxy: "socks5://127.0.0.1:9" });
  // A browser that writes down what it was started with, then quits.
  const seen = path.join(parent, "seen");
  process.env.CHROME_PATH = path.join(parent, "chrome");
  fs.writeFileSync(process.env.CHROME_PATH, `#!/bin/sh\nprintf '%s\\n' "$@" > ${shText(seen)}\n`, { mode: 0o755 });
  try {
    await assert.rejects(launch({ width: 800, height: 600 }), /did not start/);
    const lines = fs.readFileSync(seen, "utf8").split("\n");
    const given = (start) => lines.filter((line) => line.startsWith(start));
    assert.deepEqual(given("--component-updater"), ["--component-updater=url-source=http://127.0.0.1:9/"]);
    assert.deepEqual(given("--disable-component-update"), ["--disable-component-update"]);
    assert.deepEqual(given("--disable-background-networking"), ["--disable-background-networking"]);
    assert.deepEqual(given("--disable-quic"), ["--disable-quic"]);
    assert.deepEqual(given("--gaia-url"), ["--gaia-url=http://127.0.0.1:9/"]);
    assert.deepEqual(given("--gcm-checkin-url"), ["--gcm-checkin-url=http://127.0.0.1:9/"]);
    // Chrome reads one value of each of these switches as well, the last.
    assert.deepEqual(given("--host-resolver-rules"), ["--host-resolver-rules=MAP * ^NOTFOUND, EXCLUDE 127.0.0.1"]);
    assert.deepEqual(given("--proxy-bypass-list"), ["--proxy-bypass-list=<-loopback>;update.googleapis.com"]);
    const proxies = given("--proxy-server");
    assert.equal(proxies.length, 1, proxies.join(" "));
    assert.match(proxies[0], /^--proxy-server=http:\/\/127\.0\.0\.1:\d+$/);
    assert.notEqual(proxies[0], "--proxy-server=http://127.0.0.1:9");
    // A browser that did not start leaves no proxy of the kit's behind.
    await assert.rejects(fetch(proxies[0].slice("--proxy-server=".length)), (err) => err.cause && err.cause.code === "ECONNREFUSED");
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("the browser is driven over a pipe on its file descriptors 3 and 4, and is started with no DevTools port", { skip: process.platform === "win32" && "the stand-in browser is a shell script" }, async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-pipe-"));
  const saved = process.env.CHROME_PATH;
  // A browser that writes down what it was started with and which of its
  // file descriptors 3 and 4 are open, then quits.
  const seen = path.join(parent, "seen");
  process.env.CHROME_PATH = path.join(parent, "chrome");
  fs.writeFileSync(
    process.env.CHROME_PATH,
    `#!/bin/sh
printf '%s\\n' "$@" > ${shText(seen)}
for fd in 3 4; do if { : >&$fd; } 2>/dev/null; then echo "open $fd" >> ${shText(seen)}; fi; done
`,
    { mode: 0o755 },
  );
  try {
    await assert.rejects(launch({ width: 800, height: 600 }), /did not start/);
    const lines = fs.readFileSync(seen, "utf8").split("\n");
    assert.ok(lines.includes("--remote-debugging-pipe"), lines.join(" "));
    assert.deepEqual(lines.filter((line) => line.startsWith("--remote-debugging-port") || line.startsWith("--remote-debugging-address")), []);
    assert.ok(lines.includes("open 3") && lines.includes("open 4"), lines.join(" "));
  } finally {
    if (saved === undefined) delete process.env.CHROME_PATH;
    else process.env.CHROME_PATH = saved;
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// Chrome 156 and 157 turn their HTTPS-First mode on by themselves and then
// show its warning in place of a site that serves plain http only, so a
// run there stopped with "led to https://..., which could not be opened
// (net::ERR_BLOCKED_BY_CLIENT)" (see kit-fonts.test.js). The browser is
// started with that turn-on left off, as Chrome 155 has it, with no Media
// Router, which looks for screens to cast to on every network of the machine,
// and with no names of WebRTC's for the machine's own addresses, for which it
// joined mDNS's group on every network. The other ten are Chrome's own:
// Chrome 158 makes its certificate verifier anew whenever a time from the
// network reaches it, and closes its connections with each new one, so a
// run stopped now and then with "Could not open ...:
// net::ERR_CONNECTION_CLOSED". That is left off, and so are the browser's
// questions to Google that no page asked for: for the time, about the
// page's forms, about its AI Mode, for Safe Browsing's key and for the
// optimization guide's models, its connection to Google's search ahead of
// use, the HTTPS record it asked the DNS for beside each host's address,
// and the DNS over HTTPS server it asked by itself where the machine's
// resolver is a public resolver it knows; and so is its own visit of the
// host with or without www. that a site's certificate named in place of the
// page's, for which it left the run's page when that host answered with 200
// within about three seconds.
// Chrome reads one value of --disable-features, the last, so all thirteen
// are in the one. A page's WebRTC sent STUN requests to any address and port
// the page named: it sends UDP only through a proxy that carries UDP, by the
// switch and by the Preferences of its throwaway profile, which also give no
// site a handling of its own; behind an HTTP proxy, as the kit's is, the
// browser was seen to send none. The Preferences also turn off the help of a
// web service on Chrome's error pages, with which the browser asked Google's
// resolver and Google's connectivity check by itself after a name that was
// not found or a certificate error (see network.test.js), and the profile's
// Local State turns DNS over HTTPS off, a second hold beside the feature, as
// Chrome passes over a feature name it does not know without a word.
test("the browser is started with its try of https for an http address, HTTPS-First's own turn-on, the Media Router, WebRTC's names for its addresses, the certificate verifier's time from the network, DNS over HTTPS by itself, its own visit of the host with or without www. that a site's certificate names and Chrome's own questions to Google left off, in one --disable-features, with WebRTC sending UDP only through a proxy that carries UDP, by its switch and by the Preferences of its throwaway profile, which also turn off the help of a web service on its error pages, and with DNS over HTTPS off in the profile's Local State", { skip: process.platform === "win32" && "the stand-in browser is a shell script" }, async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-features-"));
  const saved = Object.fromEntries(["CHROME_PATH", "TMPDIR"].map((name) => [name, process.env[name]]));
  process.env.TMPDIR = parent;
  // A browser that writes down what it was started with and a copy of its
  // profile's Preferences and Local State, then quits.
  const seen = path.join(parent, "seen");
  const preferences = path.join(parent, "Preferences");
  const localState = path.join(parent, "Local State");
  process.env.CHROME_PATH = path.join(parent, "chrome");
  fs.writeFileSync(
    process.env.CHROME_PATH,
    `#!/bin/sh
printf '%s\\n' "$@" > ${shText(seen)}
for arg in "$@"; do case "$arg" in --user-data-dir=*) profile="\${arg#--user-data-dir=}";; esac; done
cp "$profile/Default/Preferences" ${shText(preferences)}
cp "$profile/Local State" ${shText(localState)}
`,
    { mode: 0o755 },
  );
  try {
    await assert.rejects(launch({ width: 800, height: 600 }), /did not start/);
    const lines = fs.readFileSync(seen, "utf8").split("\n");
    assert.deepEqual(
      lines.filter((line) => line.startsWith("--disable-features")),
      ["--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable,MediaRouter,WebRtcHideLocalIpsWithMdns,CertVerificationNetworkTime,NetworkTimeServiceQuerying,UseDnsHttpsSvcb,AutofillServerCommunication,AimEnabled,SafeBrowsingHashPrefixRealTimeLookups,PreconnectToSearch,OptimizationHints,DnsOverHttpsUpgrade,SSLCommonNameMismatchHandling"],
    );
    assert.deepEqual(lines.filter((line) => /^--(force-)?webrtc-/i.test(line)), ["--webrtc-ip-handling-policy=disable_non_proxied_udp"]);
    // A desktop set to subpixel smoothing gives letters red and blue edges.
    assert.ok(lines.includes("--disable-lcd-text"), "letters are smoothed in shades of their own color alone");
    assert.ok(fs.existsSync(preferences), "the profile has Preferences");
    assert.deepEqual(JSON.parse(fs.readFileSync(preferences, "utf8")), { webrtc: { ip_handling_policy: "disable_non_proxied_udp", ip_handling_url: [] }, alternate_error_pages: { enabled: false } });
    assert.ok(fs.existsSync(localState), "the profile has a Local State");
    assert.deepEqual(JSON.parse(fs.readFileSync(localState, "utf8")), { dns_over_https: { mode: "off" } });
    // The profile is the throwaway one, in the temp folder, and the
    // Preferences and the Local State go with it.
    const profile = lines.find((line) => line.startsWith("--user-data-dir=")).slice("--user-data-dir=".length);
    assert.ok(path.basename(profile).startsWith("easyfontkit-chrome-"), profile);
    assert.equal(path.dirname(path.resolve(profile)), parent);
    assert.equal(fs.existsSync(profile), false, "the profile is removed");
  } finally {
    for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("a page whose server does not answer gets the run's time less a minute, and a message with its address", async () => {
  for (const [limit, seconds] of [
    [120_000, 60],
    [300_000, 240],
    // Never less than 30 s, and never more than the run has left.
    [75_000, 30],
    [30_000, 30],
  ]) {
    setTimeLimit(limit);
    let given = 0;
    const cdp = {
      signIns: signIns(),
      on() {},
      send(method, params, timeoutMs) {
        given = timeoutMs;
        return Promise.reject(Object.assign(new Error(`${method} timed out`), { timedOut: true }));
      },
    };
    await assert.rejects(navigate(cdp, "https://acme.example/"), {
      message: `Could not open https://acme.example/: no answer in ${seconds} s. The site may be down or slow; try again later, or give it more time with --timeout.`,
      noAnswer: seconds,
    });
    assert.ok(Math.abs(given - seconds * 1000) < 1_000, `${given} ms for a ${limit} ms run`);
  }
  setTimeLimit(120_000);
});

// A turn of the event loop, in which navigate goes on with what it was
// answered or told.
const turn = () => new Promise((resolve) => setImmediate(resolve));

// A stand-in tab that navigate opens the address in. It keeps what it was
// sent and the time each Page.navigate was given, answers a Page.navigate
// when the test says so, with an error's text or as for a page that came,
// and has the browser say what the test tells it to. `outcome` is how
// navigate ended, and `ended` whether it has. The params of each call are in
// `with`.
function opening(address) {
  const listeners = {};
  const waiting = [];
  const tab = {
    signIns: signIns(),
    sent: [],
    with: [],
    given: [],
    ended: false,
    on(method, listener) {
      (listeners[method] ||= []).push(listener);
    },
    tell(method, params = {}) {
      for (const listener of listeners[method] || []) listener(params);
    },
    send(method, params, timeoutMs) {
      tab.sent.push(method);
      tab.with.push(params);
      if (method !== "Page.navigate") return Promise.resolve({ currentIndex: 0, entries: [{ url: address }] });
      tab.given.push(timeoutMs);
      return new Promise((resolve, reject) => waiting.push({ resolve, reject }));
    },
    async answer(errorText) {
      waiting.shift().resolve(errorText ? { frameId: "main", loaderId: "first", errorText } : { frameId: "main", loaderId: "second" });
      await turn();
    },
    async noAnswer() {
      waiting.shift().reject(Object.assign(new Error("Page.navigate timed out"), { timedOut: true }));
      await turn();
    },
  };
  tab.outcome = navigate(tab, address).then(
    (now) => ({ now }),
    (error) => ({ error }),
  );
  tab.outcome.then(() => (tab.ended = true));
  return tab;
}

// Chrome closes its connections as it makes its certificate verifier anew,
// which it does once as it starts, and as an address of the machine
// changes. A page whose connection was being made then is answered with
// one of four errors, and with that answer the navigation is over: a run
// stopped now and then with "Could not open ...:
// net::ERR_CONNECTION_CLOSED" on a site that was up. A fifth is what
// Chrome says on Windows where the site closed the connection in its
// handshake. The five are those chrome.js gives out as CLOSED_UNDER.
test("a page whose connection was closed under it is asked for once more and opened, and one that fails again, or fails at first in another way, stops the run, as any failure stopped it in 0.1.6", async () => {
  const address = "https://acme.example/";
  const page = { frame: { id: "main", loaderId: "second", url: address } };
  assert.deepEqual([...CLOSED_UNDER], ["net::ERR_CONNECTION_CLOSED", "net::ERR_SOCKET_NOT_CONNECTED", "net::ERR_CERT_VERIFIER_CHANGED", "net::ERR_NETWORK_CHANGED", "net::ERR_CONNECTION_ABORTED"]);
  for (const errorText of CLOSED_UNDER) {
    const tab = opening(address);
    await tab.answer(errorText);
    assert.deepEqual(tab.sent, ["Page.navigate", "Page.navigate"], errorText);
    await tab.answer();
    tab.tell("Page.frameNavigated", page);
    tab.tell("Page.loadEventFired");
    assert.deepEqual(await tab.outcome, { now: address }, errorText);
    assert.deepEqual(tab.sent, ["Page.navigate", "Page.navigate", "Page.getNavigationHistory"], errorText);
  }
  // A second failure is the run's, whatever its kind, with the message and
  // the error's text a first failure has. There is no third try.
  for (const second of ["net::ERR_CONNECTION_CLOSED", "net::ERR_CONNECTION_REFUSED"]) {
    const tab = opening(address);
    await tab.answer("net::ERR_NETWORK_CHANGED");
    await tab.answer(second);
    // Before the wait for the outcome, which a third try would hold up for
    // good with nobody to answer it.
    assert.deepEqual(tab.sent, ["Page.navigate", "Page.navigate"], "no third try");
    const { error } = await tab.outcome;
    assert.equal(error.message, `Could not open ${address}: ${second}`);
    assert.equal(error.errorText, second);
    assert.deepEqual(tab.sent, ["Page.navigate", "Page.navigate"]);
  }
  // A name that is not found is no connection that was closed: the run
  // stops at once.
  const unknown = opening(address);
  await unknown.answer("net::ERR_NAME_NOT_RESOLVED");
  assert.deepEqual(unknown.sent, ["Page.navigate"], "no second try");
  const { error } = await unknown.outcome;
  assert.equal(error.message, `Could not open ${address}: net::ERR_NAME_NOT_RESOLVED`);
  assert.equal(error.errorText, "net::ERR_NAME_NOT_RESOLVED");
  assert.deepEqual(unknown.sent, ["Page.navigate"]);
  // A page that comes at once is asked for once and waited for as it was:
  // its load event ends the wait, whatever else the tab says.
  const first = opening(address);
  await first.answer();
  assert.equal(first.ended, false, "the page has not loaded yet");
  first.tell("Page.loadEventFired");
  assert.deepEqual(await first.outcome, { now: address });
  assert.deepEqual(first.sent, ["Page.navigate", "Page.getNavigationHistory"]);
});

// The browser asks for the user name and the password of a site by itself, so
// a page asked for once more, whose first try can have ended before or after
// it was given them, is signed as the first was.
test("an address with a user name and a password in it is opened without them, the tab is told once, before the page is asked for, to ask for them, and each try of the page gets them", async () => {
  const tab = opening("https://ann:p%40w@acme.example/a?b=c#d");
  await turn();
  assert.deepEqual(tab.sent, ["Fetch.enable", "Page.navigate"]);
  assert.deepEqual(tab.with, [{ patterns: [{ urlPattern: "*", resourceType: "Document", requestStage: "Request" }, { urlPattern: "https://acme.example/*", requestStage: "Request" }], handleAuthRequests: true }, { url: "https://acme.example/a?b=c#d" }]);
  const ask = (requestId, origin = "https://acme.example", resourceType = "Document") => {
    tab.tell("Fetch.requestPaused", { requestId, resourceType });
    tab.tell("Fetch.authRequired", { requestId, resourceType, authChallenge: { source: "Server", origin, scheme: "basic", realm: "Acme" } });
    assert.deepEqual(tab.sent.splice(0).slice(-2), ["Fetch.continueRequest", "Fetch.continueWithAuth"]);
    const [on, answer] = tab.with.splice(0).slice(-2);
    assert.deepEqual([on, answer.requestId], [{ requestId }, requestId]);
    return answer.authChallengeResponse;
  };
  assert.deepEqual(ask("first"), { response: "ProvideCredentials", username: "ann", password: "p@w" });
  await tab.answer("net::ERR_CONNECTION_CLOSED");
  assert.deepEqual(tab.sent, ["Page.navigate"]);
  assert.deepEqual(tab.with, [{ url: "https://acme.example/a?b=c#d" }]);
  assert.deepEqual(ask("frame", "https://other.example"), { response: "Default" });
  assert.deepEqual(ask("sheet", "https://acme.example", "Stylesheet"), { response: "ProvideCredentials", username: "ann", password: "p@w" });
  assert.deepEqual(ask("second"), { response: "ProvideCredentials", username: "ann", password: "p@w" });
  await tab.answer("net::ERR_CONNECTION_REFUSED");
  const { error } = await tab.outcome;
  assert.equal(error.message, "Could not open https://acme.example/a?b=c#d: net::ERR_CONNECTION_REFUSED");
});

// The first try leaves Chrome's error page in the tab, and that page's own
// commit and load event come after the second Page.navigate was sent: with
// a server slow to answer the second, long before the page comes. A wait
// that took that load event would have the page read before it was there.
test("the page asked for once more is waited for until its own load event, and not until the one of the error page the first try left in the tab", async () => {
  const address = "https://acme.example/";
  const errorPage = { frame: { id: "main", loaderId: "first", url: "chrome-error://chromewebdata/", unreachableUrl: address } };
  // The error page's events come before the browser answers the second
  // Page.navigate, or after.
  for (const before of [true, false]) {
    const tab = opening(address);
    await tab.answer("net::ERR_CONNECTION_CLOSED");
    assert.deepEqual(tab.sent, ["Page.navigate", "Page.navigate"]);
    if (!before) await tab.answer();
    // A load event with no page taken yet, one after the error page's
    // commit, and one after the commit of a frame inside a page.
    tab.tell("Page.loadEventFired");
    tab.tell("Page.frameNavigated", errorPage);
    tab.tell("Page.loadEventFired");
    tab.tell("Page.frameNavigated", { frame: { id: "inner", parentId: "main", loaderId: "third", url: `${address}frame` } });
    tab.tell("Page.loadEventFired");
    if (before) await tab.answer();
    await turn();
    assert.equal(tab.ended, false, `a load event that was not the page's ended the wait (told ${before ? "before" : "after"} the answer)`);
    tab.tell("Page.frameNavigated", { frame: { id: "main", loaderId: "second", url: address } });
    await turn();
    assert.equal(tab.ended, false, "the page's commit ended the wait before the page had loaded");
    tab.tell("Page.loadEventFired");
    assert.deepEqual(await tab.outcome, { now: address });
    assert.deepEqual(tab.sent, ["Page.navigate", "Page.navigate", "Page.getNavigationHistory"]);
  }
});

test("the second try gets the run's time to answer as it is left then, and a server that does not answer it is told as one that did not answer the first", async () => {
  const address = "https://acme.example/";
  setTimeLimit(300_000);
  const tab = opening(address);
  // The first try took 200 s of the run's 300.
  setTimeLimit(100_000);
  await tab.answer("net::ERR_CONNECTION_CLOSED");
  assert.equal(tab.given.length, 2);
  assert.ok(Math.abs(tab.given[0] - 240_000) < 1_000, `${tab.given[0]} ms for the first try`);
  assert.ok(Math.abs(tab.given[1] - 40_000) < 1_000, `${tab.given[1]} ms for the second try`);
  await tab.noAnswer();
  const { error } = await tab.outcome;
  assert.equal(error.message, `Could not open ${address}: no answer in 40 s. The site may be down or slow; try again later, or give it more time with --timeout.`);
  assert.equal(error.noAnswer, 40);
  assert.deepEqual(tab.sent, ["Page.navigate", "Page.navigate"]);
  setTimeLimit(120_000);
});

const busy = (name, what, seconds) =>`${name} did not ${what} in ${seconds} s, so no kit was made. The machine may be busy; try again, or give it more time with --timeout.`;
// The message of a wait given a run with three seconds left, which on a
// busy machine can be two by the time the wait begins.
const inThreeSeconds = (what) => (err) => [3, 2].some((seconds) => err.message === busy("chrome", what, seconds)) || assert.fail(err.message);
const SCREEN = { width: 800, height: 600 };

test("a browser gets the run's time less a minute to open its page, as the page's server gets to answer, and one that does not is named in a plain message", async () => {
  // A browser that never answers, told without waiting for it.
  const given = [];
  const pipe = {
    send(method, params, timeoutMs) {
      given.push(timeoutMs);
      return Promise.reject(Object.assign(new Error(`${method} timed out`), { timedOut: true }));
    },
  };
  try {
    for (const [limit, seconds] of [
      [120_000, 60],
      [300_000, 240],
      [75_000, 30],
      [30_000, 30],
    ]) {
      setTimeLimit(limit);
      await assert.rejects(openPage({ pipe, name: "chrome" }, SCREEN), { message: busy("chrome", "open a page", seconds) });
      assert.ok(Math.abs(given.at(-1) - seconds * 1000) < 1_000, `${given.at(-1)} ms for a ${limit} ms run`);
    }
  } finally {
    setTimeLimit(120_000);
  }
});

// The stand-in browser's end of a pipe, and the run's end of it.
async function standInPipe(t, calls) {
  const endpoint = await devtools({ calls });
  const socket = await pipeTo(endpoint);
  const pipe = connect(socket, socket);
  t.after(() => {
    pipe.close();
    endpoint.close();
  });
  return { endpoint, pipe, sent: () => endpoint.received.map(({ to, method }) => `${to} ${method}`) };
}

test("a browser slow to open its page gets it opened, and one that does not open it, or does not answer on it, in the time it has is named in a plain message", async (t) => {
  t.after(() => setTimeLimit(120_000));
  // More than the ten seconds a tab had in 0.1.2.
  setTimeLimit(60_000);
  const late = await standInPipe(t, { "Target.createTarget": () => new Promise((resolve) => setTimeout(() => resolve({ targetId: "1" }), 10_500)) });
  const started = Date.now();
  const cdp = await openPage({ pipe: late.pipe, name: "chrome" }, SCREEN);
  assert.ok(Date.now() - started >= 10_000, `opened after ${Date.now() - started} ms`);
  assert.deepEqual(late.sent(), ["browser Target.createTarget", "browser Target.attachToTarget", "tab Page.enable", "tab Inspector.enable", "tab Page.addScriptToEvaluateOnNewDocument", "tab Target.setAutoAttach", "tab Emulation.setDeviceMetricsOverride", "browser Browser.getVersion"]);
  cdp.close();
  // The tab that is not made, the session that is not given for it, and
  // its first call that gets no answer, with three seconds left.
  for (const calls of [{ "Target.createTarget": "hold" }, { "Target.attachToTarget": "hold" }, { "Page.enable": "hold" }]) {
    const { pipe } = await standInPipe(t, calls);
    const begun = Date.now();
    setTimeLimit(3_000);
    await assert.rejects(openPage({ pipe, name: "chrome" }, SCREEN), inThreeSeconds("open a page"), JSON.stringify(calls));
    assert.ok(Date.now() - begun < 15_000, `${JSON.stringify(calls)}: ${Date.now() - begun} ms`);
  }
});


// A process that has ended, or that is a zombie waiting for its parent.
const ended = (pid) => {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    return /^[ZX]/.test(stat.slice(stat.lastIndexOf(")") + 2));
  } catch {
    return true;
  }
};
const waitFor = async (pid) => {
  for (let waited = 0; waited < 2_000 && !ended(pid); waited += 50) await new Promise((resolve) => setTimeout(resolve, 50));
  return ended(pid);
};

// Stands in for Chrome with a helper that writes into the profile until it
// is killed, as Chrome's network service does on its way out. The browser
// answers on its pipe at once; its helper does not hold the pipe, as
// Chrome's do not.
const WITH_HELPER = `#!/bin/sh
for arg in "$@"; do
  case "$arg" in --user-data-dir=*) profile="\${arg#--user-data-dir=}" ;; esac
done
"$NODE_BIN" -e 'const fs = require("fs"); setInterval(() => { try { fs.mkdirSync(process.argv[1] + "/Default", { recursive: true }); fs.writeFileSync(process.argv[1] + "/Default/state", "x"); } catch {} }, 20)' "$profile" 3>&- 4>&- &
echo $! > "$HELPER_PID"
exec "$NODE_BIN" "$BROWSER_JS" answer "$@"
`;

test("a browser that is closed or stopped takes its helpers with it, and its profile stays gone", { skip: process.platform !== "linux" && "a browser's processes are told on Linux only" }, async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-helpers-"));
  const temp = path.join(parent, "temp");
  fs.mkdirSync(temp);
  const names = ["CHROME_PATH", "TMPDIR", "HELPER_PID", "NODE_BIN", "BROWSER_JS"];
  const env = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  const started = [];
  t.after(() => {
    for (const pid of started) if (!ended(pid)) process.kill(pid, "SIGKILL");
    for (const [name, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(parent, { recursive: true, force: true });
  });
  const chrome = path.join(parent, "chrome");
  fs.writeFileSync(chrome, WITH_HELPER, { mode: 0o755 });
  Object.assign(process.env, { CHROME_PATH: chrome, TMPDIR: temp, HELPER_PID: path.join(parent, "helper.pid"), NODE_BIN: process.execPath, BROWSER_JS: BROWSER });
  for (const end of ["closed", "stopped"]) {
    const browser = await launch({ width: 800, height: 600 });
    const helper = Number(fs.readFileSync(process.env.HELPER_PID, "utf8"));
    started.push(helper);
    if (end === "closed") await browser.close();
    else killBrowsers();
    assert.ok(await waitFor(helper), `the helper of a browser ${end}`);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(fs.readdirSync(temp), [], `a browser ${end}`);
  }
});

// Off Linux the kit cannot tell a browser's helpers, and one that ends late
// makes the profile anew: on macOS it came back 0.2 s after it was removed,
// with Crash Reports in it, and up to 0.2.9 it then stayed, also after a run
// that ended well.
test("off Linux the profile of a browser closed, stopped or stopped as it is closed is looked for half a second longer: one a helper makes anew goes too, and what others put at its name stays; on Linux a browser closed has it removed once", { skip: process.platform === "win32" && "the stand-in browser is a shell script" }, async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-anew-"));
  const [chrome, seen] = ["chrome", "seen"].map((name) => path.join(parent, name));
  fs.writeFileSync(chrome, `#!/bin/sh
for arg in "$@"; do case "$arg" in --user-data-dir=*) printf %s "\${arg#--user-data-dir=}" > ${shText(seen)};; esac; done
exec ${shText(process.execPath)} ${shText(BROWSER)} answer "$@"
`, { mode: 0o755 });
  const env = { CHROME_PATH: process.env.CHROME_PATH, TMPDIR: process.env.TMPDIR };
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  const { rmSync } = fs;
  t.after(() => {
    Object.defineProperty(process, "platform", platform);
    for (const [name, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(parent, { recursive: true, force: true });
  });
  let n = 0;
  const started = async (mode) => {
    const temp = path.join(parent, `t${++n}`);
    fs.mkdirSync(temp);
    fs.chmodSync(temp, mode);
    Object.assign(process.env, { CHROME_PATH: chrome, TMPDIR: temp });
    const browser = await launch({ width: 800, height: 600 });
    return { temp, browser, profile: fs.readFileSync(seen, "utf8") };
  };
  // In a temp folder of this user's alone, and in one others may write in.
  for (const [mode, theirs, ends] of [
    [0o700, false, ["closed", "stopped", "stopped as it is closed"]],
    [0o777, false, ["closed", "stopped"]],
    [0o777, true, ["closed", "stopped"]],
  ]) {
    for (const end of ends) {
      const what = `${end}, ${mode.toString(8)}${theirs ? ", by others" : ""}`;
      const { temp, browser, profile } = await started(mode);
      let first = 0;
      let came = false;
      const come = () => {
        if (came) return;
        came = true;
        if (theirs) fs.renameSync(path.dirname(profile), path.join(parent, `away${n}`));
        fs.mkdirSync(path.join(profile, "Crash Reports"), { recursive: true });
      };
      const { mock } = t.mock.method(fs, "rmSync", (at, ...rest) => {
        rmSync(at, ...rest);
        if (at !== profile) return;
        first ||= performance.now();
        if (performance.now() - first >= 150) come();
      });
      Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
      const closing = end === "stopped" ? null : browser.close();
      while (end === "stopped as it is closed" && !first) await new Promise((resolve) => setTimeout(resolve, 5));
      if (end !== "closed") {
        killBrowsers();
        // By itself, as the run ends right after it.
        assert.ok(came, what);
      }
      await closing;
      Object.defineProperty(process, "platform", platform);
      mock.restore();
      // Where the run had looked for the last time by then.
      come();
      if (theirs) assert.deepEqual(fs.readdirSync(profile), ["Crash Reports"], what);
      else assert.deepEqual(fs.readdirSync(temp), [], what);
    }
  }
  if (process.platform !== "linux") return;
  const { browser, profile } = await started(0o700);
  const { mock } = t.mock.method(fs, "rmSync");
  await browser.close();
  assert.equal(mock.calls.filter((call) => call.arguments[0] === profile).length, 1);
});

// Stands in for Chrome and the crash handler it starts apart from itself:
// the handler is no child of the browser's, and a helper names it as
// Chrome's helpers do, in a command line rewritten with its arguments apart
// by spaces. A handler already running can be named instead of a new one.
// The browser answers on its pipe at once, and neither of the others holds
// the pipe, as Chrome's helpers and handler do not. The handler, a Node.js
// started through a link named as Chrome's handler is, gives itself the name
// /proc shows for that link, the first 15 characters of its file's name, as
// Node.js 24 names its main thread MainThread, where Chrome's own handler
// keeps the name of its program.
const NAMED_AFTER_LINK = 'require("fs").writeFileSync("/proc/self/comm", require("path").basename(process.argv0).slice(0, 15)); setTimeout(() => {}, 30000)';
const WITH_CRASH_HANDLER = `#!/bin/sh
for arg in "$@"; do
  case "$arg" in --user-data-dir=*) profile="\${arg#--user-data-dir=}" ;; esac
done
if [ -z "$HANDLER_GIVEN" ]; then
  ( "$HANDLER_BIN" -e '${NAMED_AFTER_LINK}' 3>&- 4>&- & echo $! > "$HANDLER_PID" )
else
  echo "$HANDLER_GIVEN" > "$HANDLER_PID"
fi
"$NODE_BIN" -e 'process.title = process.argv.join(" "); require("fs").writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 30000)' -- "$profile/helper.pid" "--crashpad-handler-pid=$(cat "$HANDLER_PID")" "--user-data-dir=$profile" 3>&- 4>&- &
while [ ! -s "$profile/helper.pid" ]; do sleep 0.01; done
exec "$NODE_BIN" "$BROWSER_JS" answer "$@"
`;

test("a browser's crash handler goes with it, also once its helpers have ended, and no other process it names does", { skip: process.platform !== "linux" && "a browser's processes are told on Linux only" }, async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-handler-"));
  const temp = path.join(parent, "temp");
  fs.mkdirSync(temp);
  const names = ["CHROME_PATH", "TMPDIR", "NODE_BIN", "BROWSER_JS", "HANDLER_BIN", "HANDLER_PID", "HANDLER_GIVEN"];
  const env = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  const started = [];
  t.after(() => {
    for (const pid of started) if (!ended(pid)) process.kill(pid, "SIGKILL");
    for (const [name, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(parent, { recursive: true, force: true });
  });
  const chrome = path.join(parent, "chrome");
  fs.writeFileSync(chrome, WITH_CRASH_HANDLER, { mode: 0o755 });
  const handlerBin = path.join(parent, "chrome_crashpad_handler");
  fs.symlinkSync(process.execPath, handlerBin);
  fs.symlinkSync(process.execPath, path.join(parent, "something_else"));
  Object.assign(process.env, { CHROME_PATH: chrome, TMPDIR: temp, NODE_BIN: process.execPath, BROWSER_JS: BROWSER, HANDLER_PID: path.join(parent, "handler.pid") });
  const helperOf = () => {
    const profile = fs.readdirSync(temp).find((name) => name.startsWith("easyfontkit-chrome-"));
    return Number(fs.readFileSync(path.join(temp, profile, "helper.pid"), "utf8"));
  };
  // A browser asked to quit, one stopped, and one stopped once its helpers
  // have ended, as a crash or Ctrl-\ can end them: its handler is the one it
  // started.
  for (const end of ["closed", "stopped", "stopped after its helpers"]) {
    process.env.HANDLER_BIN = handlerBin;
    delete process.env.HANDLER_GIVEN;
    const browser = await launch({ width: 800, height: 600 });
    const handler = Number(fs.readFileSync(process.env.HANDLER_PID, "utf8"));
    const helper = helperOf();
    started.push(handler, helper);
    assert.equal(ended(handler), false);
    if (end === "closed") await browser.close();
    else {
      if (end !== "stopped") {
        process.kill(helper, "SIGKILL");
        assert.ok(await waitFor(helper));
      }
      killBrowsers();
    }
    assert.ok(await waitFor(handler), `the crash handler of a browser ${end}`);
  }
  // A process that is no crash handler, or one that ran before the browser,
  // as the user's own browser's handler does, is not the browser's to end.
  const before = spawn(handlerBin, ["-e", NAMED_AFTER_LINK], { stdio: "ignore" });
  started.push(before.pid);
  await new Promise((resolve) => setTimeout(resolve, 100));
  for (const [bin, given] of [
    [path.join(parent, "something_else"), ""],
    [handlerBin, String(before.pid)],
  ]) {
    process.env.HANDLER_BIN = bin;
    if (given) process.env.HANDLER_GIVEN = given;
    await launch({ width: 800, height: 600 });
    const named = Number(fs.readFileSync(process.env.HANDLER_PID, "utf8"));
    started.push(named, helperOf());
    killBrowsers();
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(ended(named), false, given ? "a handler that ran before the browser" : "a process that is no crash handler");
  }
});

// Chrome's helpers have a process open files for them, the broker, whose
// command line names its type alone. After Ctrl-\, which reaches it too, it
// went on for 5 s once the browser and its helpers were gone.
test("a broker, which names no profile, goes with its browser once its helper has ended, and one whose helper runs, or in another process group, stays", { skip: process.platform !== "linux" && "a browser's processes are told on Linux only" }, async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-broker-"));
  const given = process.env.CHROME_PATH;
  const pids = {};
  t.after(() => {
    for (const pid of Object.values(pids)) if (!ended(pid)) process.kill(pid, "SIGKILL");
    if (given === undefined) delete process.env.CHROME_PATH;
    else process.env.CHROME_PATH = given;
    fs.rmSync(parent, { recursive: true, force: true });
  });
  const broker = ["-e", "setTimeout(() => {}, 30000)", "--", "--type=broker"];
  const kept = path.join(parent, "kept.pid");
  const helper = spawn(process.execPath, ["-e", `const { pid } = require("child_process").spawn(process.execPath, ${JSON.stringify(broker)}, { stdio: "ignore" }); require("fs").writeFileSync(${JSON.stringify(kept)}, String(pid)); setTimeout(() => {}, 30000)`, "--", "--type=gpu-process"], { stdio: "ignore" });
  pids["another browser's helper"] = helper.pid;
  pids["a broker of another process group"] = spawn(process.execPath, broker, { stdio: "ignore", detached: true }).pid;
  for (let waited = 0; waited < 10_000 && !(fs.existsSync(kept) && fs.readFileSync(kept, "utf8")); waited += 20) await new Promise((resolve) => setTimeout(resolve, 20));
  pids["the broker of a helper that runs"] = Number(fs.readFileSync(kept, "utf8"));
  // A browser that ends at once and leaves its broker, as one that Ctrl-\
  // ended does.
  const chrome = path.join(parent, "chrome");
  const left = path.join(parent, "left.pid");
  fs.writeFileSync(chrome, `#!/bin/sh\n'${process.execPath}' -e 'setTimeout(() => {}, 30000)' -- --type=broker 3>&- 4>&- &\necho $! > '${left}'\nexit 0\n`, { mode: 0o755 });
  process.env.CHROME_PATH = chrome;
  await assert.rejects(launch({ width: 800, height: 600 }), /^Error: chrome did not start: /);
  const its = Number(fs.readFileSync(left, "utf8"));
  pids["the browser's own broker"] = its;
  assert.ok(ended(its), "the broker of a browser that has ended");
  delete pids["the browser's own broker"];
  for (const [name, pid] of Object.entries(pids)) assert.equal(ended(pid), false, name);
});

// Stands in for Chrome: carries its pipe to the stand-in DevTools end at
// DEVTOOLS_PORT, unless SILENT is set, when it never answers on it and stays
// until it is killed, as a browser that is slow to answer does.
const STAND_IN = `#!/bin/sh
echo $$ > "$STANDIN_PID"
[ -z "$SILENT" ] && exec "$NODE_BIN" "$BROWSER_JS" pass "$@"
exec sleep 60
`;

// A test's own temp folder and stand-in browser, with the environment put
// back and anything left of the browser killed once the test has ended.
function standIn(t) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-busy-"));
  const temp = path.join(parent, "temp");
  fs.mkdirSync(temp);
  const names = ["CHROME_PATH", "TMPDIR", "STANDIN_PID", "DEVTOOLS_PORT", "SILENT", "NODE_BIN", "BROWSER_JS"];
  const env = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  const endpoints = [];
  const pidFile = path.join(parent, "browser.pid");
  const pid = () => Number(fs.readFileSync(pidFile, "utf8"));
  t.after(() => {
    for (const endpoint of endpoints) endpoint.close();
    try {
      process.kill(pid(), "SIGKILL");
    } catch {
      // Ended already, or never started.
    }
    for (const [name, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    setTimeLimit(120_000);
    fs.rmSync(parent, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(parent, "chrome"), STAND_IN, { mode: 0o755 });
  // The names a run is given are found here, on the public internet, and no
  // DNS is asked: the browser of these tests opens nothing.
  t.mock.method(dns.promises, "lookup", async () => [{ address: "93.184.216.34", family: 4 }]);
  Object.assign(process.env, { CHROME_PATH: path.join(parent, "chrome"), TMPDIR: temp, STANDIN_PID: pidFile, NODE_BIN: process.execPath, BROWSER_JS: BROWSER });
  // A browser asked to quit quits, unless it has already, as the kit closed
  // its pipe.
  const quit = (which = pid) => {
    try {
      process.kill(which(), "SIGKILL");
    } catch {
      // It has quit.
    }
  };
  const serve = async (options) => {
    const endpoint = await devtools({ ...options, onClose: () => quit() });
    endpoints.push(endpoint);
    process.env.DEVTOOLS_PORT = String(endpoint.port);
    return endpoint;
  };
  return { parent, temp, pid, quit, serve };
}

// What a run said to the stand-in, to the browser or to a tab, before it let
// go of its tab and closed the browser.
const asked = (endpoint) =>
  endpoint.received.map(({ to, method }) => `${to} ${method}`).filter((call) => call !== "browser Target.detachFromTarget" && call !== "browser Browser.close");

test("a browser slow to start gets the run's time less a minute, and is told to refuse downloads before a run goes on in it; one that does not start, or does not answer as it starts, in that time is named in a plain message, ended, and its profile removed", { skip: process.platform === "win32" && "the stand-in browser is a shell script" }, async (t) => {
  const { temp, pid, serve } = standIn(t);
  // The download refusal, the first thing said on the pipe, answered after
  // three seconds, where 0.1.2 gave up after two and went on without it.
  setTimeLimit(60_000);
  const slow = await serve({ calls: { "Browser.setDownloadBehavior": (times) => (times ? {} : 3_000) } });
  const browser = await launch(SCREEN);
  assert.equal(browser.name, "chrome");
  assert.deepEqual(slow.received, [{ to: "browser", method: "Browser.setDownloadBehavior" }]);
  await browser.close();
  assert.ok(ended(pid()), "the browser asked to quit");
  assert.deepEqual(slow.received.map(({ method }) => method), ["Browser.setDownloadBehavior", "Browser.close"]);
  assert.deepEqual(fs.readdirSync(temp), []);
  // A browser that never answers on its pipe, and one that does not answer
  // the download refusal, with three seconds left.
  for (const [what, options] of [
    ["no answer", null],
    ["the download refusal", { calls: { "Browser.setDownloadBehavior": "hold" } }],
  ]) {
    if (options) {
      delete process.env.SILENT;
      await serve(options);
    } else process.env.SILENT = "1";
    const begun = Date.now();
    setTimeLimit(3_000);
    await assert.rejects(launch(SCREEN), inThreeSeconds("start"), what);
    assert.ok(Date.now() - begun < 20_000, `${what}: ${Date.now() - begun} ms`);
    assert.ok(await waitFor(pid()), `${what}: the browser is ended`);
    assert.deepEqual(fs.readdirSync(temp), [], `${what}: no profile is left`);
  }
});

test("a browser that quits as it starts is told apart from one that is slow, as in 0.1.2", { skip: process.platform === "win32" && "the stand-in browser is a shell script" }, async (t) => {
  const { parent } = standIn(t);
  fs.writeFileSync(process.env.CHROME_PATH, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  setTimeLimit(3_000);
  await assert.rejects(launch(SCREEN), { message: `chrome did not start: CHROME_PATH is ${process.env.CHROME_PATH}, which ended before it answered: it printed nothing and exited with 1. Point CHROME_PATH at the program of a Chrome, Chromium, Edge or Brave that runs, or unset it and install one.` });
  assert.deepEqual(fs.readdirSync(path.join(parent, "temp")), []);
});

test("a browser that answers that it cannot be told to refuse downloads is not used, as a site could save files through it, and is ended with its profile removed", { skip: process.platform === "win32" && "the stand-in browser is a shell script" }, async (t) => {
  const { temp, pid, serve } = standIn(t);
  setTimeLimit(60_000);
  const endpoint = await serve({ calls: { "Browser.setDownloadBehavior": new Error("Browser.setDownloadBehavior is not supported") } });
  await assert.rejects(launch(SCREEN), {
    message: "chrome cannot be told to refuse the downloads a page starts (Browser.setDownloadBehavior is not supported), so no kit was made: a site could save files on this machine through it. Point CHROME_PATH at another browser.",
  });
  assert.deepEqual(endpoint.received.map(({ method }) => method), ["Browser.setDownloadBehavior", "Browser.close"]);
  assert.ok(await waitFor(pid()), "the browser is ended");
  assert.deepEqual(fs.readdirSync(temp), []);
});

test("a browser that stops answering once it has started, or quits, ends the run with a plain message, and the earlier kit stays", { skip: process.platform === "win32" && "the stand-in browser is a shell script" }, async (t) => {
  const { parent, temp, pid, serve } = standIn(t);
  const dir = path.join(parent, "kit");
  fs.mkdirSync(dir);
  const kit = { "fonts.json": JSON.stringify({ version: 1, generator: "easyfontkit 0.1.2", url: "https://acme.example/", families: [] }), "FONTS.md": "# Fonts of acme.example\n", "fonts.css": ":root {}\n" };
  for (const [name, text] of Object.entries(kit)) fs.writeFileSync(path.join(dir, name), text);
  const stopped = "chrome stopped answering, so no kit was made. The machine may be busy; try again.";
  // The calls that start the browser and open its tab, and those after
  // them.
  const opening = ["browser Browser.setDownloadBehavior", "browser Target.createTarget", "browser Target.attachToTarget", "tab Page.enable", "tab Inspector.enable", "tab Page.addScriptToEvaluateOnNewDocument", "tab Target.setAutoAttach", "tab Emulation.setDeviceMetricsOverride", "browser Browser.getVersion"];
  const read = ["tab Network.enable", "tab DOM.enable", "tab CSS.enable", "tab Page.getFrameTree"];
  const quits = { calls: { "Page.getFrameTree": { frameTree: { frame: { id: "1" } } }, "Page.navigate": "close" } };
  for (const [what, options, timeLimit, calls, message, address = "https://acme.example/"] of [
    // A call that gets no answer until the run's time is out, and the
    // browser itself, asked then.
    ["a call", { calls: { "Network.enable": "hold" } }, 4_000, [...opening, "tab Network.enable", "browser Browser.getVersion"], "chrome did not answer before the run's time ran out, so no kit was made. The machine may be busy; try again, or give it more time with --timeout."],
    // A browser that drops its pipe before the page is asked for or as it
    // is, or as it is asked for a tab, as one that has quit.
    ["the pipe", { calls: { "Network.enable": "close" } }, 60_000, [...opening, "tab Network.enable"], stopped],
    ["the first navigation", quits, 60_000, [...opening, ...read, "tab Page.navigate"], stopped],
    // The tab is told to ask for a user name and a password only where the
    // address has them.
    ["the first navigation with a sign-in", quits, 60_000, [...opening, ...read, "tab Fetch.enable", "tab Page.navigate"], stopped, "https://ann:pw@acme.example/"],
    ["the tab", { calls: { "Target.createTarget": "close" } }, 60_000, opening.slice(0, 2), stopped],
  ]) {
    const endpoint = await serve(options);
    await assert.rejects(makeFontKit(address, { dir, timeLimit }), { message }, what);
    assert.deepEqual(asked(endpoint), calls, `${what}: the calls`);
    assert.ok(await waitFor(pid()), `${what}: the browser is ended`);
    assert.deepEqual(fs.readdirSync(temp), [], `${what}: no profile is left`);
    assert.deepEqual(Object.fromEntries(fs.readdirSync(dir).map((name) => [name, fs.readFileSync(path.join(dir, name), "utf8")])), kit, `${what}: the earlier kit is as it was`);
  }
});

// A browser held still, as a busy machine can hold it, until it is asked
// whether it still answers and three seconds have gone by. It then answers
// that question, and a moment later each call it was sent while it was
// held, as Chrome does once it goes on: by then the call has been given its
// wait again. Answered together with the question, the call's answer would
// be taken while the browser is asked, and that second wait never tried.
function heldStill() {
  let goOn;
  const wentOn = new Promise((resolve) => (goOn = resolve));
  return {
    // A call sent while it is held, answered with this once it goes on.
    until: (result) => wentOn.then(() => result),
    // The question, answered three seconds after it is asked, and the calls
    // held a fifth of a second after that.
    asked: () =>
      new Promise((resolve) =>
        setTimeout(() => {
          resolve({});
          setTimeout(goOn, 200);
        }, 3_000),
      ),
  };
}

test("a call to a tab that gets no answer is put down to the browser only when the browser itself, asked at once on the pipe, does not answer either in ten seconds, or in what is left of the run's time when that is less, and every call then fails at once; a browser that takes more than two seconds to answer was held still, and the call it was sent gets its wait again and is not sent twice", async (t) => {
  t.after(() => setTimeLimit(120_000));
  setTimeLimit(60_000);
  // A tab's session on a pipe to a stand-in browser.
  const open = async (calls) => {
    const { pipe, endpoint } = await standInPipe(t, calls);
    return { pipe, cdp: pipe.session("S1"), sent: () => endpoint.received.map(({ method }) => method) };
  };
  // A server or a page that does not answer, in a browser that does: the
  // call says so, and the next one goes through.
  const answering = await open({ "Page.navigate": "hold" });
  await assert.rejects(answering.cdp.send("Page.navigate", { url: "https://acme.example/" }, 1_000), { message: "Page.navigate timed out", timedOut: true });
  assert.equal(answering.cdp.lost, null);
  assert.deepEqual(await answering.cdp.send("Page.enable"), {});
  assert.deepEqual(answering.sent(), ["Page.navigate", "Browser.getVersion", "Page.enable"]);
  // A browser held still for longer than the calls waited. Two calls that
  // ran out together share one question, and each gets its wait again and,
  // in it, the answer the browser gives it once it goes on, sent only once.
  // A call still unanswered after its second wait fails as before when the
  // browser answers again, and with what says the browser stopped when it
  // does not. An answer that comes while the browser is asked is taken.
  const busy = heldStill();
  const navigated = { frameId: "1", loaderId: "2" };
  const evaluated = { result: { type: "number", value: 1 } };
  const held = await open({ "Page.navigate": () => busy.until(navigated), "Runtime.evaluate": () => busy.until(evaluated), "Browser.getVersion": busy.asked });
  const twice = await open({ "Page.navigate": "hold", "Browser.getVersion": 3_000 });
  const stops = await open({ "Page.navigate": "hold", "Browser.getVersion": (times) => (times ? "hold" : 3_000) });
  const slow = await open({ "Page.navigate": 2_500, "Browser.getVersion": 3_000 });
  const url = { url: "https://acme.example/" };
  const [evaluation, navigation, failed, gone, meanwhile] = await Promise.all([
    held.cdp.send("Runtime.evaluate", {}, 2_000),
    held.cdp.send("Page.navigate", url, 2_000),
    twice.cdp.send("Page.navigate", url, 1_000).catch((err) => err),
    stops.cdp.send("Page.navigate", url, 1_000).catch((err) => err),
    slow.cdp.send("Page.navigate", url, 1_000),
  ]);
  assert.deepEqual(evaluation, evaluated);
  assert.deepEqual(navigation, navigated);
  assert.equal(held.cdp.lost, null);
  assert.deepEqual(held.sent(), ["Runtime.evaluate", "Page.navigate", "Browser.getVersion"]);
  assert.deepEqual(meanwhile, {});
  assert.deepEqual(slow.sent(), ["Page.navigate", "Browser.getVersion"]);
  assert.equal(failed.message, "Page.navigate timed out");
  assert.equal(failed.timedOut, true);
  assert.equal(twice.cdp.lost, null);
  assert.deepEqual(await twice.cdp.send("Page.enable"), {});
  assert.deepEqual(twice.sent(), ["Page.navigate", "Browser.getVersion", "Browser.getVersion", "Page.enable"]);
  assert.equal(gone.timedOut, true);
  assert.equal(stops.cdp.lost, gone);
  assert.deepEqual(stops.sent(), ["Page.navigate", "Browser.getVersion", "Browser.getVersion"]);
  // A browser that does not answer either: the call, and one that waits
  // with it, fail with what says so once the browser has had its ten
  // seconds, and a call after them fails at once and is not sent.
  const silent = await open({ "Page.navigate": "hold", "Runtime.evaluate": "hold", "Browser.getVersion": "hold" });
  const waiting = silent.cdp.send("Runtime.evaluate", {}, 30_000).catch((err) => err);
  const begun = Date.now();
  const lost = await silent.cdp.send("Page.navigate", { url: "https://acme.example/" }, 1_000).catch((err) => err);
  assert.equal(lost.message, "Page.navigate timed out");
  assert.equal(lost.timedOut, true);
  assert.equal(silent.cdp.lost, lost);
  assert.equal(await waiting, lost);
  assert.ok(Date.now() - begun < 20_000, `the call that waited with it failed after ${Date.now() - begun} ms`);
  const after = Date.now();
  assert.equal(await silent.cdp.send("Page.enable").catch((err) => err), lost);
  assert.ok(Date.now() - after < 1_000, `a call after them failed after ${Date.now() - after} ms`);
  assert.deepEqual(silent.sent(), ["Runtime.evaluate", "Page.navigate", "Browser.getVersion"]);
  // A call to the browser itself, one of the browser's own or not, that
  // gets no answer says that by itself, as does one of the browser's own
  // said to a tab.
  for (const [method, to] of [
    ["Browser.setDownloadBehavior", "browser"],
    ["Target.createTarget", "browser"],
    ["Browser.getVersion", "tab"],
  ]) {
    const own = await open({ [method]: "hold" });
    const unanswered = await (to === "tab" ? own.cdp : own.pipe).send(method, {}, 1_000).catch((err) => err);
    assert.equal(unanswered.timedOut, true, method);
    assert.equal(own.pipe.lost, unanswered, method);
    assert.equal(own.cdp.lost, unanswered, method);
    assert.deepEqual(own.sent(), [method]);
  }
  // With three seconds of the run left, the browser has what is left to
  // answer, not ten seconds more.
  const late = await open({ "Page.navigate": "hold", "Browser.getVersion": "hold" });
  setTimeLimit(3_000);
  const cut = Date.now();
  const unanswered = await late.cdp.send("Page.navigate", { url: "https://acme.example/" }, 1_000).catch((err) => err);
  assert.equal(late.cdp.lost, unanswered);
  assert.ok(Date.now() - cut < 8_000, `told after ${Date.now() - cut} ms`);
  assert.deepEqual(late.sent(), ["Page.navigate", "Browser.getVersion"]);
});

test("a tab let go of fails the calls still waiting on it at once and is detached from, while the browser goes on answering; a long answer comes whole; a pipe that closes fails every call", async (t) => {
  const { pipe, endpoint } = await standInPipe(t, { "Page.navigate": "hold", "Network.getResponseBody": { body: "x".repeat(300_000), base64Encoded: false } });
  const cdp = pipe.session("S1");
  const { body } = await cdp.send("Network.getResponseBody", { requestId: "1" });
  assert.equal(body.length, 300_000);
  const waiting = cdp.send("Page.navigate", { url: "https://acme.example/" }, 30_000).catch((err) => err);
  const begun = Date.now();
  cdp.close();
  const dropped = await waiting;
  assert.equal(dropped.closed, true);
  assert.ok(Date.now() - begun < 1_000, `failed after ${Date.now() - begun} ms`);
  assert.equal(pipe.lost, null);
  assert.deepEqual(await pipe.send("Browser.getVersion"), {});
  assert.equal((await cdp.send("Page.enable").catch((err) => err)).closed, true);
  assert.deepEqual(
    endpoint.received.map(({ to, method }) => `${to} ${method}`),
    ["tab Network.getResponseBody", "tab Page.navigate", "browser Target.detachFromTarget", "browser Browser.getVersion"],
  );
  // The browser's end of the pipe closes, as when it quits.
  const other = pipe.session("S2");
  const held = other.send("Page.navigate", { url: "https://acme.example/" }, 30_000).catch((err) => err);
  endpoint.close();
  const gone = await held;
  assert.equal(gone.closed, true);
  assert.equal(pipe.lost, gone);
  assert.equal(await pipe.send("Browser.getVersion").catch((err) => err), gone);
});

// A page whose text is all drawn with Arial, as the browser tells it, with
// a world of easyfontkit's own to read it in.
const ARIAL = { fonts: [{ familyName: "Arial", postScriptName: "ArialMT", isCustomFont: false, glyphCount: 12 }] };
const PAGE = {
  "Page.getFrameTree": { frameTree: { frame: { id: "1" } } },
  "Page.createIsolatedWorld": { executionContextId: 1 },
  "DOM.getDocument": { root: { nodeId: 1 } },
  "DOM.querySelectorAll": { nodeIds: [2] },
  "CSS.getPlatformFontsForNode": ARIAL,
  "CSS.getComputedStyleForNode": { computedStyle: [{ name: "font-family", value: "Arial, sans-serif" }] },
};

test("a page whose own scripts hold up the read of a node's text, which tells a fallback for characters a web font lacks from a late font, is asked for it once, with a short wait, and the kit is made", { skip: process.platform === "win32" && "the stand-in browser is a shell script" }, async (t) => {
  const { parent, pid, serve } = standIn(t);
  // Every node is drawn with a font of the visitor's own, and the page
  // never answers the call that reads a node's text.
  const endpoint = await serve({ calls: { ...PAGE, "DOM.resolveNode": { object: { objectId: "text" } }, "Runtime.callFunctionOn": "hold" } });
  const started = Date.now();
  const { kit } = await makeFontKit("https://acme.example/", { dir: path.join(parent, "kit"), timeLimit: 60_000 });
  assert.deepEqual(Object.keys(kit.roles), ["heading", "body", "button", "code"]);
  assert.equal(asked(endpoint).filter((call) => call === "tab Runtime.callFunctionOn").length, 1, "asked once");
  assert.ok(Date.now() - started < 30_000, `the run took ${Date.now() - started} ms`);
  assert.ok(await waitFor(pid()), "the browser is ended");
});

// The run's time spent before the roles are read, as by a font that never
// comes or a browser slow to start: a call answered only once the run has
// less than the 15 s a role is read in.
const whenTimeIsShort = (value) =>
  new Promise((resolve) => {
    const check = () => (timeLeft() < 14_000 ? resolve(value) : setTimeout(check, 100).unref());
    check();
  });

test("a run whose time runs out before any of the page's text could be read makes no kit and says so, and the earlier kit stays, where it saved a kit that said the page had no text; one whose time runs out after some roles were read saves them with a note that names the others", { skip: process.platform === "win32" && "the stand-in browser is a shell script" }, async (t) => {
  const { parent, temp, pid, serve } = standIn(t);
  const dir = path.join(parent, "kit");
  fs.mkdirSync(dir);
  const kit = { "fonts.json": JSON.stringify({ version: 1, generator: "easyfontkit 0.1.3", url: "https://acme.example/", families: [] }), "FONTS.md": "# Fonts of acme.example\n", "fonts.css": ":root {}\n" };
  for (const [name, text] of Object.entries(kit)) fs.writeFileSync(path.join(dir, name), text);
  await serve({ calls: { ...PAGE, "DOM.querySelectorAll": () => whenTimeIsShort({ nodeIds: [2] }) } });
  await assert.rejects(makeFontKit("https://acme.example/", { dir, timeLimit: 30_000 }), { message: "The run's time ran out before the text of https://acme.example/ could be read, so no kit was made. The machine or the site may be slow; try again, or give it more time with --timeout." });
  assert.deepEqual(Object.fromEntries(fs.readdirSync(dir).map((name) => [name, fs.readFileSync(path.join(dir, name), "utf8")])), kit, "the earlier kit is as it was");
  assert.ok(await waitFor(pid()), "the browser is ended");
  assert.deepEqual(fs.readdirSync(temp), [], "no profile is left");
  // The headings read at once, and the rest once the time is short.
  await serve({ calls: { ...PAGE, "DOM.querySelectorAll": (times) => (times ? whenTimeIsShort({ nodeIds: [2] }) : { nodeIds: [2] }) } });
  const { kit: made } = await makeFontKit("https://acme.example/", { dir: path.join(parent, "some"), timeLimit: 30_000 });
  assert.deepEqual(Object.keys(made.roles), ["heading"]);
  assert.deepEqual(made.notes, ["The run's time ran out before the body text, buttons and code could be read: give it more time with --timeout."]);
  assert.ok(await waitFor(pid()), "the browser is ended");
});

test("a browser that stops answering, or quits, as its page is opened, scrolled or read ends the run naming it, where the site or the page was named or a kit made of what had been read, and the earlier kit stays; a server or a page that does not answer in a browser that does is named as before", { skip: process.platform === "win32" && "the stand-in browser is a shell script" }, async (t) => {
  const { parent, temp, pid, serve } = standIn(t);
  const dir = path.join(parent, "kit");
  fs.mkdirSync(dir);
  const kit = { "fonts.json": JSON.stringify({ version: 1, generator: "easyfontkit 0.1.2", url: "https://acme.example/", families: [] }), "FONTS.md": "# Fonts of acme.example\n", "fonts.css": ":root {}\n" };
  for (const [name, text] of Object.entries(kit)) fs.writeFileSync(path.join(dir, name), text);
  // In a browser that answers, it gives a kit.
  await serve({ calls: PAGE });
  const { kit: made } = await makeFontKit("https://acme.example/", { dir: path.join(parent, "answered"), timeLimit: 30_000 });
  assert.deepEqual(Object.keys(made.roles), ["heading", "body", "button", "code"]);
  assert.ok(await waitFor(pid()), "the browser that answered is ended");
  // A browser that answers what its tab asks as it opens, and nothing after.
  const silent = (times) => (times ? "hold" : {});
  const stopped = "chrome stopped answering, so no kit was made. The machine may be busy; try again.";
  const ranOut = "chrome did not answer before the run's time ran out, so no kit was made. The machine may be busy; try again, or give it more time with --timeout.";
  for (const [what, calls, timeLimit, last, said] of [
    // The first navigation, which has all of a short run: told as a stop, or
    // as the end of the run's time when that came a millisecond before.
    ["the first navigation", { "Page.navigate": "hold", "Browser.getVersion": silent }, 5_000, ["tab Page.navigate", "browser Browser.getVersion"], [stopped, ranOut]],
    // The scroll back to the top, which has ten seconds.
    ["the scroll", { "Input.dispatchMouseEvent": "hold", "Browser.getVersion": silent }, 25_000, ["tab Input.dispatchMouseEvent", "browser Browser.getVersion"], [stopped]],
    // The fonts of the body text, once the headings' were read, which have
    // what is left of the run.
    ["the reading", { "CSS.getPlatformFontsForNode": (times) => (times ? "hold" : ARIAL), "Browser.getVersion": silent }, 25_000, ["tab CSS.getPlatformFontsForNode", "browser Browser.getVersion"], [ranOut]],
    // A browser that quits there.
    ["a quit as the page is read", { "CSS.getPlatformFontsForNode": (times) => (times ? "close" : ARIAL) }, 25_000, ["tab CSS.getPlatformFontsForNode"], [stopped]],
    // A server and a page that do not answer, in a browser that does.
    ["the server", { "Page.navigate": "hold" }, 5_000, ["tab Page.navigate", "browser Browser.getVersion"], [/^Could not open https:\/\/acme\.example\/: no answer in \d+ s\. The site may be down or slow; try again later, or give it more time with --timeout\.$/]],
    ["the page", { "Input.dispatchMouseEvent": "hold" }, 25_000, ["tab Input.dispatchMouseEvent", "browser Browser.getVersion"], ["https://acme.example/ stopped answering the browser while it was read, so no kit was made. Try again later, or check the page in a normal browser."]],
  ]) {
    const endpoint = await serve({ calls: { ...PAGE, ...calls } });
    await assert.rejects(makeFontKit("https://acme.example/", { dir, timeLimit }), (err) => said.some((text) => (typeof text === "string" ? err.message === text : text.test(err.message))) || assert.fail(`${what}: ${err.message}`));
    assert.deepEqual(asked(endpoint).slice(-last.length), last, `${what}: the last calls`);
    assert.ok(await waitFor(pid()), `${what}: the browser is ended`);
    assert.deepEqual(fs.readdirSync(temp), [], `${what}: no profile is left`);
    assert.deepEqual(Object.fromEntries(fs.readdirSync(dir).map((name) => [name, fs.readFileSync(path.join(dir, name), "utf8")])), kit, `${what}: the earlier kit is as it was`);
  }
});

test("a browser held still for longer than a call waits, as a busy machine can hold it, that answers more than two seconds after it is asked and within ten, gives the call its answer in the wait the call then gets again, and the run saves its whole kit wherever it was held: at the wait for the page's fonts, as 0.1.2 did, and at the navigation, the scroll, a layout read or the reading of a role, where 0.1.2 named the site or the page, or saved a kit without that role; the call is not sent twice", { skip: process.platform === "win32" && "the stand-in browser is a shell script" }, async (t) => {
  // One run for each call, all at once, each in a browser of its own, held
  // still from the first time the call is sent: the call gets no answer in
  // its wait, and the browser, asked then, answers three seconds later, and
  // the call a moment after that. Every run has ended before the first is
  // checked, so a check that fails leaves none going on to save its kit
  // after the test's temp folder is removed. What is left of their browsers
  // is ended before that folder, with their pids, is removed.
  const runs = [];
  t.after(() => {
    for (const { endpoint, pid } of runs) {
      endpoint.close();
      try {
        if (!ended(pid())) process.kill(pid(), "SIGKILL");
      } catch {
        // Never started.
      }
    }
  });
  const { parent, temp, quit } = standIn(t);
  // A page whose headings are all h1, h2 or h3, so a heading not read
  // there is not read at all.
  const page = { ...PAGE, "DOM.querySelectorAll": (times, { selector }) => ({ nodeIds: selector.startsWith("h4") ? [] : [2] }) };
  for (const method of ["Runtime.evaluate", "Page.navigate", "Input.dispatchMouseEvent", "Page.getLayoutMetrics", "CSS.getPlatformFontsForNode"]) {
    const pidFile = path.join(parent, `${method}.pid`);
    const pid = () => Number(fs.readFileSync(pidFile, "utf8"));
    const busy = heldStill();
    const answer = page[method] || {};
    const endpoint = await devtools({ calls: { ...page, [method]: (times) => (times ? answer : busy.until(answer)), "Browser.getVersion": (times) => (times ? busy.asked() : {}) }, onClose: () => quit(pid) });
    // The browser is started with these, a moment after the run begins,
    // once the kit's proxy listens: the next run sets its own after that.
    Object.assign(process.env, { DEVTOOLS_PORT: String(endpoint.port), STANDIN_PID: pidFile });
    const made = makeFontKit("https://acme.example/", { dir: path.join(parent, method), timeLimit: 60_000 }).catch((err) => err);
    runs.push({ method, pid, endpoint, made });
    for (const until = Date.now() + 30_000; Date.now() < until && !fs.existsSync(pidFile); ) await new Promise((resolve) => setTimeout(resolve, 5));
  }
  // Each run gives its kit or its error, so this does not throw.
  await Promise.all(runs.map(({ made }) => made));
  for (const { method, pid, endpoint, made } of runs) {
    const { kit, message } = await made;
    assert.ok(kit, `${method}: ${message}`);
    assert.deepEqual(Object.keys(kit.roles), ["heading", "body", "button", "code"], method);
    const sent = asked(endpoint);
    const held = sent.indexOf(`tab ${method}`);
    assert.deepEqual(sent.slice(held, held + 2), [`tab ${method}`, "browser Browser.getVersion"], `${method}: the browser is asked`);
    assert.notEqual(sent[held + 2], `tab ${method}`, `${method}: not sent twice`);
    assert.ok(await waitFor(pid()), `${method}: the browser is ended`);
  }
  assert.deepEqual(fs.readdirSync(temp), [], "no profile is left");
});
