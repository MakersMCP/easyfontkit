"use strict";

// The kit's links.js on real folders and links. The file is the same in every
// kit, as links.js is: a change to one is a change to all.

const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const LIB = [["skills", require("../package.json").name, "scripts", "lib"], ["src"]].map((at) => path.join(__dirname, "..", ...at, "links.js")).find((file) => fs.existsSync(file));
const { throughLink, linkOnWay, holdWay } = require(LIB);

const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "links-test-")));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const posix = { skip: process.platform === "win32" ? "Windows lets few users make a link that is not a junction" : false };
const linux = { skip: process.platform === "linux" ? false : "only Linux takes a name of any bytes" };
const users = { skip: process.platform === "win32" ? "Windows names no user of a file" : false };

const ITSELF = "it is a link, and the kit writes to no folder that is one: give the folder it leads to as --out";
const OUT = "a link that leads out of the folder the kit runs in: give the folder by its real path as --out";
const THEIRS = "a link another user made: give the folder by its real path as --out";
const LOST = "is a link the kit cannot follow to its end: give a folder that is not below it as --out";

let made = 0;
// A place of its own for a test: `project`, the folder the run is started in,
// and `elsewhere` beside it.
function place() {
  const root = path.join(dir, `place-${++made}`);
  const project = path.join(root, "project");
  const elsewhere = path.join(root, "elsewhere");
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(elsewhere);
  return { root, project, elsewhere };
}

const judged = (start, at, more = {}) => throughLink(at, { kit: "the kit", start, ...more });

// Runs `body` with some of fs answering in another way: each of `other` gets
// go(), the answer of the system itself, and the path that is asked for.
function withFs(other, body) {
  const kept = Object.fromEntries(Object.keys(other).map((name) => [name, fs[name]]));
  for (const name of Object.keys(other)) fs[name] = (at, ...rest) => other[name](() => kept[name](at, ...rest), String(at));
  try {
    return body();
  } finally {
    Object.assign(fs, kept);
  }
}
const refusing = (code) => {
  throw Object.assign(new Error(code), { code });
};

// Whether the system goes from `at`, read from `start`, to the folder
// `where`: a folder made there by that path is looked for in it.
function goesTo(start, at, where) {
  const name = "made-to-see";
  const by = path.resolve(start, at, name);
  fs.mkdirSync(by);
  try {
    return fs.existsSync(path.join(where, name));
  } finally {
    fs.rmdirSync(by);
  }
}

test("a folder with no link on the way to it is taken, there or not, named from the start folder or whole", () => {
  const { root, project } = place();
  fs.mkdirSync(path.join(project, "own", "deeper"), { recursive: true });
  for (const at of ["own", "own/deeper", "new", "new/and/deeper", ".", "../beside", path.join(root, "beside", "new"), path.parse(root).root]) assert.equal(judged(project, at), null, at);
});

test("a folder that is a link itself is refused wherever it leads, with a slash after it too", posix, () => {
  const { root, project, elsewhere } = place();
  fs.mkdirSync(path.join(project, "real"));
  fs.symlinkSync("real", path.join(project, "inside"));
  fs.symlinkSync("../elsewhere", path.join(project, "outside"));
  fs.symlinkSync("nowhere", path.join(project, "lost"));
  fs.symlinkSync(elsewhere, path.join(root, "users"));
  for (const at of ["inside", "outside", "outside/", "lost", path.join(root, "users"), "../users"]) assert.equal(judged(project, at), ITSELF, at);
});

test("the same goes for a junction, which every user of Windows can make, and the folder it leads to is taken by its own path", () => {
  const { project, elsewhere } = place();
  fs.mkdirSync(path.join(project, "real"));
  fs.symlinkSync(elsewhere, path.join(project, "media"), "junction");
  fs.symlinkSync(path.join(project, "real"), path.join(project, "inside"), "junction");
  assert.equal(judged(project, "media"), ITSELF);
  assert.equal(judged(project, "media/fit"), `media, on its way, is ${OUT}`);
  assert.equal(judged(project, "inside/fit"), null);
  for (const at of ["media", "media/fit"]) assert.equal(judged(project, path.join(fs.realpathSync.native(path.join(project, "media")), path.relative("media", at))), null, at);
});

test("a folder below a link in the start folder that leads out of it is refused, by the name of the link as the user gave it", posix, () => {
  const { root, project, elsewhere } = place();
  fs.mkdirSync(path.join(project, "sub"));
  fs.mkdirSync(path.join(elsewhere, "kits"));
  fs.symlinkSync("../elsewhere", path.join(project, "media"));
  fs.symlinkSync(elsewhere, path.join(project, "sub", "whole"));
  // Through another link of the project's, which leads out itself.
  fs.symlinkSync("media/kits", path.join(project, "chain"));
  assert.ok(goesTo(project, "media", elsewhere) && goesTo(project, "chain", path.join(elsewhere, "kits")));
  for (const [at, by] of [
    ["media/fit", "media"],
    ["media/new/fit", "media"],
    ["./sub/../media/fit", "media"],
    ["sub/whole/fit", path.join("sub", "whole")],
    ["chain/fit", "chain"],
    [path.join(project, "media", "fit"), path.join(project, "media")],
  ]) assert.equal(judged(project, at), `${by}, on its way, is ${OUT}`, at);
  // The start folder named by a link of the user's: the project's still leads
  // out of it.
  fs.symlinkSync("project", path.join(root, "alias"));
  assert.equal(judged(project, path.join(root, "alias", "media", "fit")), `${path.join(root, "alias", "media")}, on its way, is ${OUT}`);
  assert.equal(judged(project, "../alias/media/fit"), `${path.join("..", "alias", "media")}, on its way, is ${OUT}`);
});

test("a link that stays in the start folder, one that folder is reached by and one of the user's outside it are gone through", posix, () => {
  const { root, project, elsewhere } = place();
  fs.mkdirSync(path.join(project, "real", "deeper"), { recursive: true });
  fs.symlinkSync("real", path.join(project, "inside"));
  fs.symlinkSync(path.join(project, "real", "deeper"), path.join(project, "whole"));
  fs.symlinkSync("inside/../real/./deeper//", path.join(project, "round"));
  fs.symlinkSync("project", path.join(root, "alias"));
  fs.symlinkSync("elsewhere", path.join(root, "users"));
  fs.symlinkSync("users", path.join(root, "again"));
  assert.ok(goesTo(project, "round", path.join(project, "real", "deeper")) && goesTo(project, "../again", elsewhere));
  for (const at of ["inside/fit", "whole/fit", "round/fit", "inside/deeper/new/fit", "../alias/fit", "../alias/inside/fit", "../users/fit", "../again/new/fit", path.join(root, "users", "fit")]) assert.equal(judged(project, at), null, at);
});

test("a link of the user's that leads through one in the start folder that leads out is refused", posix, () => {
  const { root, project, elsewhere } = place();
  fs.symlinkSync("../elsewhere", path.join(project, "media"));
  fs.symlinkSync("project/media", path.join(root, "users"));
  assert.ok(goesTo(project, "../users", elsewhere));
  assert.equal(judged(project, "../users/fit"), `${path.join("..", "users")}, on its way, leads through ${OUT}`);
});

test("a link in the folder a file of the run's is in that leads out of that folder is refused, wherever the run was started", posix, () => {
  const { root, project, elsewhere } = place();
  fs.mkdirSync(path.join(project, "takes"));
  fs.symlinkSync("../elsewhere", path.join(project, "media"));
  fs.symlinkSync("takes", path.join(project, "inside"));
  fs.symlinkSync("project", path.join(root, "alias"));
  assert.ok(goesTo(root, "project/media", elsewhere));
  const out = (file) => `a link that leads out of the folder ${file} is in: give the folder by its real path as --out`;
  const from = (start, at, ...files) => judged(start, at, { files });
  const media = path.join("project", "media");
  assert.equal(from(root, "project/media/fit", "project/clip.mp4"), `${media}, on its way, is ${out("project/clip.mp4")}`);
  assert.equal(from(root, "project/media/fit", "elsewhere/voice.wav", "alias/clip.mp4"), `${media}, on its way, is ${out("alias/clip.mp4")}`);
  assert.equal(from(root, "alias/media/fit", "project/clip.mp4"), `${path.join("alias", "media")}, on its way, is ${out("project/clip.mp4")}`);
  const clip = path.join(project, "clip.mp4");
  for (const start of [elsewhere, null]) assert.equal(from(start, path.join(project, "media", "fit"), clip), `${path.join(project, "media")}, on its way, is ${out(clip)}`);
  // The start folder is told of first, and a path as the kit shows one.
  assert.equal(from(project, "media/fit", "clip.mp4"), `media, on its way, is ${OUT}`);
  assert.equal(judged(root, "project/media/fit", { files: ["project/clip.mp4"], shown: (at) => `<${at}>` }), `<${media}>, on its way, is ${out("<project/clip.mp4>")}`);
  // One that stays in that folder is gone through, as is one of a folder no
  // file of the run's is in, which the run cannot tell from the user's own.
  assert.equal(from(root, "project/inside/fit", "project/clip.mp4"), null);
  assert.equal(from(root, "project/media/fit", "project/takes/clip.mp4", "elsewhere/voice.wav"), null);
  assert.equal(from(root, "project/media/fit"), null);
});

test("a folder the run is given is known as the one it is in is, and a name from a start folder that is gone is not", posix, () => {
  const { root, project } = place();
  fs.mkdirSync(path.join(project, "brand"));
  fs.symlinkSync("../elsewhere", path.join(project, "media"));
  fs.symlinkSync("../media", path.join(project, "brand", "more"));
  const out = (folder) => `a link that leads out of the folder ${folder}: give the folder by its real path as --out`;
  const media = path.join("project", "media");
  // In the folder above it both the link and its end are.
  assert.equal(judged(root, "project/media/fit", { files: ["project"] }), `${media}, on its way, is ${out("project")}`);
  assert.equal(judged(root, "project/media/fit", { files: ["project/brand"] }), `${media}, on its way, is ${out("project/brand is in")}`);
  assert.equal(judged(root, "project/brand/more/fit", { files: ["project/brand"] }), `${path.join("project", "brand", "more")}, on its way, is ${out("project/brand")}`);
  assert.equal(judged(root, "project/media/fit", { files: ["project"], shown: (at) => `<${at}>` }), `<${media}>, on its way, is ${out("<project>")}`);
  assert.equal(judged(null, path.join(project, "media", "fit"), { files: ["project", "project/clip.mp4"] }), null);
  // One in a folder that is not there.
  assert.equal(judged(root, "project/media/fit", { files: ["lost/clip.mp4"] }), null);
});

test("a folder beside the start folder whose name begins with that one's is outside it", posix, () => {
  const { root, project } = place();
  fs.mkdirSync(path.join(root, "project-beside"));
  fs.symlinkSync("../project-beside", path.join(project, "media"));
  assert.equal(judged(project, "media/fit"), `media, on its way, is ${OUT}`);
});

test("with the start folder given by a link, its own links are judged by the folder that leads to", posix, () => {
  const { root, project } = place();
  const alias = path.join(root, "alias");
  fs.mkdirSync(path.join(project, "real"));
  fs.symlinkSync("project", alias);
  fs.symlinkSync("../elsewhere", path.join(project, "media"));
  fs.symlinkSync("real", path.join(project, "inside"));
  assert.equal(judged(alias, "media/fit"), `media, on its way, is ${OUT}`);
  assert.equal(judged(alias, "inside/fit"), null);
  const { readlinkSync } = fs;
  withFs({ readlinkSync: (go, at) => (at === alias ? refusing("EACCES") : readlinkSync(at, { encoding: "buffer" })) }, () => assert.equal(judged(alias, "fit"), `${alias}, on its way, ${LOST}`));
});

test("the start folder is known by whichever whole path it is named", posix, () => {
  const { root, project, elsewhere } = place();
  const mirror = path.join(root, "mirror");
  fs.mkdirSync(path.join(mirror, "real"), { recursive: true });
  fs.symlinkSync(elsewhere, path.join(mirror, "media"));
  fs.symlinkSync("real", path.join(mirror, "inside"));
  const { ino } = fs.statSync(project, { bigint: true });
  // As the system answers of one disk in two places.
  const look = (go, at) => (at === mirror ? Object.assign(go(), { ino }) : go());
  withFs({ lstatSync: look, statSync: look }, () => {
    assert.equal(judged(project, "../mirror/media/fit"), `${path.join("..", "mirror", "media")}, on its way, is ${OUT}`);
    assert.equal(judged(project, "../mirror/inside/fit"), null);
  });
});

test("started in the root, no link leads out of it, whoever made it and with no numbers of the disk's too", posix, (t) => {
  const link = fs.readdirSync("/").map((name) => `/${name}`).find((at) => fs.lstatSync(at).isSymbolicLink() && fs.existsSync(at));
  if (!link) return t.skip("no link in the root");
  const mine = () => ownedBy((at) => (at === link || at === "/" ? process.getuid() : undefined), () => judged("/", `${link}/fit`));
  assert.equal(judged("/", `${link}/fit`), null);
  assert.equal(mine(), null);
  assert.equal(withFs({ statSync: (go) => Object.assign(go(), { ino: 0n }) }, mine), null);
  // The root of another user, as in a container, with that user's link in it,
  // by its own name and by the text of this user's, one with more ".." than
  // there are folders to go up.
  const { project } = place();
  const theirs = (body) => ownedBy((at) => (at === link || at === "/" ? ANOTHER : undefined), body);
  fs.symlinkSync(link, path.join(project, "whole"));
  fs.symlinkSync("../".repeat(60) + link.slice(1), path.join(project, "over"));
  assert.equal(theirs(() => judged("/", `${link}/fit`)), null);
  for (const name of ["whole", "over"]) {
    assert.equal(theirs(() => judged(project, `${name}/fit`)), `${name}, on its way, is ${OUT}`);
    assert.equal(theirs(() => judged("/", path.join(project, name, "fit"))), null);
  }
});

test("a link is named where it is on the way, though the names before it hold its own", posix, () => {
  const { project } = place();
  fs.mkdirSync(path.join(project, "media", "media"), { recursive: true });
  fs.symlinkSync("../../../elsewhere", path.join(project, "media", "media", "media"));
  assert.equal(judged(project, "media/media/media/fit"), `${path.join("media", "media", "media")}, on its way, is ${OUT}`);
});

test("a backslash in a link's text is a letter of a name", posix, () => {
  const { project } = place();
  fs.mkdirSync(path.join(project, "a\\b"));
  fs.symlinkSync("a\\b", path.join(project, "inside"));
  assert.equal(judged(project, "inside/fit"), null);
});

test("a .. in a link's text goes up from where the name before it leads, as the system goes, not back over that name", posix, () => {
  const { root, project } = place();
  // By its text, x is y/../z, the z in the folder x is in; y leads to the
  // project, so the system goes to the z beside the project.
  const deep = path.join(project, "a", "b", "c");
  fs.mkdirSync(path.join(deep, "z"), { recursive: true });
  fs.mkdirSync(path.join(root, "z"));
  fs.symlinkSync("../../..", path.join(deep, "y"));
  fs.symlinkSync("y/../z", path.join(deep, "x"));
  assert.ok(goesTo(project, "a/b/c/x", path.join(root, "z")));
  assert.equal(judged(project, "a/b/c/x/fit"), `${path.join("a", "b", "c", "x")}, on its way, is ${OUT}`);
});

test("a link that leads nowhere, below a file or round in a loop is left to the kit's own words, as the system finds nothing there", posix, () => {
  const { project } = place();
  fs.writeFileSync(path.join(project, "file"), "");
  fs.symlinkSync("nowhere/at/all", path.join(project, "lost"));
  fs.symlinkSync("lost/more", path.join(project, "again"));
  fs.symlinkSync("file/below", path.join(project, "below"));
  fs.symlinkSync("loop", path.join(project, "loop"));
  fs.symlinkSync("n".repeat(300), path.join(project, "long"));
  fs.symlinkSync(".", path.join(project, "inside"));
  fs.symlinkSync("inside/nowhere", path.join(project, "through"));
  for (const at of ["lost/fit", "again/fit", "below/fit", "loop/fit", "long/fit", "through/fit", "file/fit", `${"n".repeat(300)}/fit`]) {
    assert.equal(judged(project, at), null, at);
    assert.throws(() => fs.mkdirSync(path.join(project, at), { recursive: true }), at);
  }
  // Told of all the same where a link on that way leads out.
  fs.symlinkSync("../elsewhere", path.join(project, "media"));
  fs.symlinkSync("media/nowhere", path.join(project, "out"));
  assert.equal(judged(project, "out/fit"), `out, on its way, leads through ${OUT}`);
  // The first name of the whole path as such a link.
  const first = path.join(path.parse(project).root, path.relative(path.parse(project).root, project).split(path.sep)[0]);
  const link = fs.lstatSync(path.join(project, "lost"), { bigint: true });
  withFs({ lstatSync: (go, at) => (at === first ? link : null), statSync: () => null, readlinkSync: () => Buffer.from("nowhere") }, () => assert.equal(judged(project, "fit"), null));
});

test("a link whose text goes on past a file, or is not to be read, is refused and throws nothing", posix, () => {
  const { project } = place();
  fs.writeFileSync(path.join(project, "file"), "");
  fs.mkdirSync(path.join(project, "real"));
  fs.symlinkSync("file/../real", path.join(project, "past"));
  fs.symlinkSync("real", path.join(project, "shut"));
  assert.equal(judged(project, "past/fit"), `past, on its way, ${LOST}`);
  fs.symlinkSync(".", path.join(project, "inside"));
  withFs({ readlinkSync: (go, at) => (path.basename(at) === "shut" ? refusing("EACCES") : go()) }, () => {
    for (const at of ["shut", path.join("inside", "shut")]) assert.equal(judged(project, `${at}/fit`), `${at}, on its way, ${LOST}`);
  });
});

test("a folder the system gives no look at is gone past, and what is below it judged", posix, () => {
  const { root, project, elsewhere } = place();
  fs.mkdirSync(path.join(project, "real"));
  fs.symlinkSync(elsewhere, path.join(project, "media"));
  fs.symlinkSync("real", path.join(project, "inside"));
  fs.symlinkSync(path.join(project, "real"), path.join(project, "whole"));
  // As Windows and a sandbox answer of a folder that can be gone through.
  const shut = (closed, body) => {
    for (const code of ["EACCES", "EPERM"]) {
      const look = (go, at) => (closed.includes(at) ? refusing(code) : go());
      withFs({ lstatSync: look, statSync: look }, body);
    }
  };
  shut([root], () => {
    assert.equal(judged(project, "media/fit"), `media, on its way, is ${OUT}`);
    for (const at of ["inside/fit", "whole/fit", "new/fit"]) assert.equal(judged(project, at), null, at);
  });
  // A folder below a link too, and the end of a link, which none can tell.
  fs.mkdirSync(path.join(project, "real", "closed"));
  shut([path.join(project, "real", "closed")], () => assert.equal(judged(project, "inside/closed/fit"), null));
  const looks = { lstatSync: (go, at) => (at === elsewhere ? refusing("EPERM") : go()), statSync: (go, at) => ([elsewhere, path.join(project, "media")].includes(at) ? refusing("EPERM") : go()) };
  withFs(looks, () => assert.equal(judged(project, "media/fit"), `media, on its way, ${LOST}`));
  // Where the system goes no further than the walk, the kit has its own words.
  fs.symlinkSync("../lost/more", path.join(project, "lost"));
  fs.symlinkSync("../lost", path.join(project, "gone"));
  withFs({ lstatSync: (go, at) => (at === path.join(root, "lost") ? refusing("EPERM") : go()) }, () => {
    for (const at of ["lost/fit", "gone/fit"]) assert.equal(judged(project, at), null, at);
  });
});

test("as many links as the system follows are followed, and past them there is nothing to be led to", posix, () => {
  const { root, project, elsewhere } = place();
  fs.symlinkSync("elsewhere", path.join(root, "link-1"));
  for (let n = 2; n <= 45; n++) fs.symlinkSync(`link-${n - 1}`, path.join(root, `link-${n}`));
  let most = 0;
  while (most < 45 && fs.existsSync(path.join(root, `link-${most + 1}`))) most++;
  assert.ok(most >= 8 && most < 45, `${most}`);
  // Each of them the user's, but for the last, in the start folder.
  fs.symlinkSync(`../link-${most - 1}`, path.join(project, "last"));
  fs.symlinkSync(`../link-${most}`, path.join(project, "past"));
  assert.ok(goesTo(project, "last", elsewhere));
  assert.equal(judged(project, "last/fit"), `last, on its way, is ${OUT}`);
  assert.equal(judged(project, `../link-${most}/fit`), null);
  assert.equal(judged(project, "past/fit"), null);
  assert.ok(!fs.existsSync(path.join(project, "past")));
});

// Folders below `base`, one in another, whose whole path is longer than any
// system takes, made from inside, with a link in the last to `to`. `steps`
// links lead down there, each by a text short enough for its system:
// step-1 four folders down, step-2 four below that, and so on.
function deepBelow(base, to) {
  const name = "d".repeat(200);
  const from = process.cwd();
  const count = 24;
  process.chdir(base);
  try {
    for (let n = 1; n <= count; n++) {
      fs.mkdirSync(name);
      process.chdir(name);
    }
    fs.symlinkSync(to, "end");
  } finally {
    process.chdir(from);
  }
  const four = Array(4).fill(name).join("/");
  const steps = count / 4;
  for (let n = 1; n <= steps; n++) fs.symlinkSync(n === 1 ? four : `step-${n - 1}/${four}`, path.join(base, `step-${n}`));
  return {
    name,
    steps,
    // Cut in pieces, each of a path the system takes, so all can be removed.
    undo: () => {
      for (let n = 1; n < steps; n++) fs.renameSync(path.join(base, n === 1 ? "" : `piece-${n - 1}`, four), path.join(base, `piece-${n}`));
    },
  };
}

// Whether the system gives a path its real one, or a look at it.
const reaches = (at, ask = fs.realpathSync.native) => {
  try {
    return Boolean(ask(at));
  } catch {
    return false;
  }
};

test("a link that leads by a folder whose whole path is longer than the system takes is refused, as the system follows it to its end and the walk cannot", posix, (t) => {
  const { project, elsewhere } = place();
  const deep = deepBelow(project, elsewhere);
  try {
    fs.symlinkSync(`step-${deep.steps}/end`, path.join(project, "media"));
    if (process.platform !== "linux" && !reaches(path.join(project, `step-${deep.steps}`, "."), fs.statSync)) return t.skip("the system goes no such way");
    assert.ok(goesTo(project, "media", elsewhere));
    assert.throws(() => fs.realpathSync.native(path.join(project, "media")), { code: "ENAMETOOLONG" });
    assert.equal(judged(project, "media/fit"), `media, on its way, ${LOST}`);
    assert.equal(judged(project, path.join(project, "media", "new", "fit")), `${path.join(project, "media")}, on its way, ${LOST}`);
    // Down the same folders by the user's own names, from the last step whose
    // end the system still names, however long the temporary folder's path is.
    let near = deep.steps;
    while (near > 1 && !reaches(path.join(project, `step-${near}`))) near--;
    assert.ok(near < deep.steps);
    const down = `step-${near}/${Array(4).fill(deep.name).join("/")}/fit`;
    assert.equal(judged(project, down), `step-${near}, on its way, ${LOST}`);
    fs.symlinkSync(".", path.join(project, "inside"));
    assert.equal(judged(project, `inside/${down}`), `${path.join("inside", `step-${near}`)}, on its way, ${LOST}`);
    withFs({ lstatSync: (go, at) => (at === path.join(project, down.slice(0, -4)) ? refusing("EPERM") : go()) }, () => assert.equal(judged(project, down), `step-${near}, on its way, ${LOST}`));
    // A link among them whose end the walk reaches is gone through.
    assert.equal(judged(project, "step-1/fit"), null);
  } finally {
    deep.undo();
  }
});

test("a link whose text is not UTF-8 is refused where it leads somewhere, and never taken for the folder that text reads as", linux, () => {
  const { root, project, elsewhere } = place();
  const bytes = Buffer.from([0x66, 0xff]);
  // f and a byte that is no UTF-8 leads out, and a plain folder has the name
  // it reads as.
  fs.symlinkSync("../elsewhere", Buffer.concat([Buffer.from(`${project}/`), bytes]));
  fs.mkdirSync(path.join(project, bytes.toString("utf8")));
  fs.symlinkSync(bytes, path.join(project, "media"));
  assert.ok(goesTo(project, "media", elsewhere));
  assert.equal(judged(project, "media/fit"), `media, on its way, ${LOST}`);
  assert.equal(judged(project, `${bytes.toString("utf8")}/fit`), null);
  // Nor where the disk gives no numbers to tell two folders by whose real
  // paths read alike.
  const [here, beside] = ["p\ufffd", Buffer.from([0x70, 0xff])];
  const own = path.join(root, here);
  fs.mkdirSync(path.join(own, "more"), { recursive: true });
  fs.mkdirSync(Buffer.concat([Buffer.from(`${root}/`), beside, Buffer.from("/more")]), { recursive: true });
  fs.symlinkSync(Buffer.concat([Buffer.from("../"), beside, Buffer.from("/more")]), path.join(own, "media"));
  assert.ok(!goesTo(own, "media", path.join(own, "more")));
  const none = { statSync: (go) => { const s = go(); return s && Object.assign(s, { ino: 0n }); } };
  const media = path.join(own, "media");
  withFs(none, () => assert.equal(judged(null, path.join(media, "fit"), { files: [path.join(own, "clip.mp4")] }), `${media}, on its way, ${LOST}`));
});

test("a link whose end is another place for the system than for the walk is refused", posix, () => {
  const { project } = place();
  fs.mkdirSync(path.join(project, "one"));
  fs.mkdirSync(path.join(project, "two"));
  fs.symlinkSync("one", path.join(project, "media"));
  const read = fs.readlinkSync;
  // As a system that reads a link in a way of its own would answer.
  fs.readlinkSync = (at, ...rest) => (path.basename(String(at)) === "media" ? Buffer.from("two") : read(at, ...rest));
  fs.symlinkSync(".", path.join(project, "two", "inside"));
  fs.symlinkSync(".", path.join(project, "one", "inside"));
  try {
    for (const at of ["media/fit", "media/inside/fit"]) assert.equal(judged(project, at), `media, on its way, ${LOST}`, at);
  } finally {
    fs.readlinkSync = read;
  }
  for (const at of ["media/fit", "media/inside/fit"]) assert.equal(judged(project, at), null, at);
});

test("a disk that gives no numbers for its folders, or others at each look, has their real paths compared", posix, () => {
  const { project } = place();
  fs.mkdirSync(path.join(project, "one"));
  fs.mkdirSync(path.join(project, "two"));
  fs.symlinkSync("one", path.join(project, "media"));
  const kept = { statSync: fs.statSync, readlinkSync: fs.readlinkSync };
  let looks = 0n;
  try {
    for (const ino of [() => 0n, () => ++looks]) {
      fs.statSync = (...args) => {
        const s = kept.statSync(...args);
        return s && Object.assign(s, { ino: ino() });
      };
      fs.readlinkSync = kept.readlinkSync;
      assert.equal(judged(project, "media/fit"), null);
      fs.readlinkSync = () => Buffer.from("two");
      assert.equal(judged(project, "media/fit"), `media, on its way, ${LOST}`);
    }
  } finally {
    Object.assign(fs, kept);
  }
});

test("on a disk that gives no numbers, what a link leads out of is told by the real paths", posix, () => {
  const { root, project } = place();
  const alias = path.join(root, "alias");
  fs.mkdirSync(path.join(project, "real"));
  fs.symlinkSync("project", alias);
  fs.symlinkSync("../elsewhere", path.join(project, "media"));
  fs.symlinkSync("../media", path.join(project, "real", "more"));
  fs.symlinkSync("real", path.join(project, "inside"));
  const none = (body) => withFs({ statSync: (go) => { const s = go(); return s && Object.assign(s, { ino: 0n }); } }, body);
  none(() => {
    for (const start of [project, alias]) {
      assert.equal(judged(start, "media/fit"), `media, on its way, is ${OUT}`);
      assert.equal(judged(start, "real/more/fit"), `${path.join("real", "more")}, on its way, is ${OUT}`);
      assert.equal(judged(start, "inside/fit"), null);
    }
  });
  // Named with other letters than the system names it with, where it takes both.
  const { native } = fs.realpathSync;
  const other = path.join(root, "PROJECT");
  const both = fs.existsSync(other);
  if (!both) {
    fs.mkdirSync(other);
    fs.symlinkSync("../elsewhere", path.join(other, "media"));
    fs.realpathSync.native = (at, ...rest) => native(String(at) === other ? project : at, ...rest);
  }
  try {
    none(() => assert.equal(judged(project, "../PROJECT/media/fit"), `${path.join("..", "PROJECT", "media")}, on its way, is ${OUT}`));
    if (both) assert.equal(judged(project, "../PROJECT/media/fit"), `${path.join("..", "PROJECT", "media")}, on its way, is ${OUT}`);
  } finally {
    fs.realpathSync.native = native;
  }
});

test("no path is given to the realpath Node has of its own, which reads a .. after a link by the text and can go on without end", posix, () => {
  const { root, project } = place();
  // out is y/../out, and y leads to a folder with another out beside it.
  fs.mkdirSync(path.join(root, "deep", "er"), { recursive: true });
  fs.mkdirSync(path.join(root, "deep", "out"));
  fs.symlinkSync("deep/er", path.join(root, "y"));
  fs.symlinkSync("y/../out", path.join(root, "out"));
  fs.symlinkSync("../../elsewhere", path.join(root, "deep", "out", "media"));
  const kept = fs.realpathSync;
  let asked = 0;
  fs.realpathSync = Object.assign((at) => {
    asked++;
    return at;
  }, { native: kept.native });
  try {
    assert.equal(judged(path.join(root, "out"), "media/fit", { files: ["clip.mp4"] }), `media, on its way, is ${OUT}`);
    withFs({ statSync: (go) => Object.assign(go(), { ino: 0n }) }, () => assert.equal(judged(project, "../out/media"), ITSELF));
    withFs({ statSync: (go) => Object.assign(go(), { ino: 0n }) }, () => assert.equal(judged(path.join(root, "out"), "../out/fit"), null));
  } finally {
    fs.realpathSync = kept;
  }
  assert.equal(asked, 0);
});

test("two folders of one number on two disks are two, and one real path is one folder only where the numbers do not hold", posix, () => {
  const { project } = place();
  fs.symlinkSync("../elsewhere", path.join(project, "out"));
  for (const name of ["one", "two"]) fs.mkdirSync(path.join(project, name));
  fs.symlinkSync("one", path.join(project, "media"));
  const wrong = { readlinkSync: () => Buffer.from("two") };
  const disks = { statSync: (go, at) => Object.assign(go(), { ino: 7n, dev: fs.realpathSync.native(at).endsWith("two") ? 2n : 1n }) };
  withFs(disks, () => assert.equal(judged(project, "media/fit"), null));
  withFs({ ...disks, ...wrong }, () => assert.equal(judged(project, "media/fit"), `media, on its way, ${LOST}`));
  // As a link in /proc to a folder in another process's view of the disks,
  // which has another disk in the place of one that is here.
  const view = { statSync: (go, at) => (path.basename(at) === "media" ? Object.assign(go(), { ino: 7n }) : go()) };
  const on = Object.getOwnPropertyDescriptor(process, "platform");
  try {
    for (const [platform, said] of [["linux", `media, on its way, ${LOST}`], ["win32", null], ["darwin", null]]) {
      // Elsewhere a system can count a disk in one way for a link and in
      // another for a folder, and one real path is one folder.
      Object.defineProperty(process, "platform", { ...on, value: platform });
      withFs(view, () => assert.equal(judged(project, "media/fit"), said, platform));
      withFs({ ...disks, ...wrong }, () => assert.equal(judged(project, "media/fit"), `media, on its way, ${LOST}`, platform));
      withFs({ lstatSync: (go) => { const s = go(); return s && Object.assign(s, { dev: s.dev + 1n }); } }, () => {
        assert.equal(judged(project, "out/fit"), `out, on its way, is ${OUT}`, platform);
        assert.equal(judged(project, "media/fit"), null, platform);
      });
    }
  } finally {
    Object.defineProperty(process, "platform", on);
  }
});

test("the names after a link are held against the system too", posix, () => {
  const { root, project, elsewhere } = place();
  fs.mkdirSync(path.join(project, "real", "deeper"), { recursive: true });
  fs.symlinkSync("project", path.join(root, "alias"));
  const stat = fs.statSync;
  // The same with a link to another process's own folder.
  const view = (name) => ({ statSync: (go, at) => (at === path.join(root, "alias", name) ? stat(elsewhere, { bigint: true }) : go()) });
  // Only on Linux: elsewhere one real path is one folder, whatever numbers a
  // look gives.
  const onLinux = (said) => (process.platform === "linux" ? said : null);
  const lost = onLinux(`${path.join("..", "alias")}, on its way, ${LOST}`);
  withFs(view("real"), () => {
    for (const at of ["../alias/real", "../alias/real/fit"]) assert.equal(judged(project, at), lost, at);
  });
  withFs(view(path.join("real", "deeper")), () => assert.equal(judged(project, "../alias/real/deeper/new/fit"), lost));
  assert.equal(judged(project, "../alias/real/deeper/new/fit"), null);
  // One of them a link itself, and the last link named.
  fs.symlinkSync("real", path.join(project, "inside"));
  const inside = onLinux(`${path.join("..", "alias", "inside")}, on its way, ${LOST}`);
  withFs(view("inside"), () => assert.equal(judged(project, "../alias/inside/fit"), inside));
  withFs(view(path.join("inside", "deeper")), () => assert.equal(judged(project, "../alias/inside/deeper/fit"), inside));
});

test("where the system gives no real path, a link's end is told by the numbers and what it leads out of by the paths as they are", posix, () => {
  const { project } = place();
  fs.mkdirSync(path.join(project, "one"));
  fs.symlinkSync("one", path.join(project, "inside"));
  fs.symlinkSync("../elsewhere", path.join(project, "media"));
  const { native } = fs.realpathSync;
  fs.realpathSync.native = () => {
    throw Object.assign(new Error("EACCES"), { code: "EACCES" });
  };
  try {
    assert.equal(judged(project, "inside/fit"), null);
    assert.equal(judged(project, "media/fit"), `media, on its way, is ${OUT}`);
  } finally {
    fs.realpathSync.native = native;
  }
});

// Runs `body` with each path that `whose` gives a user for, by its number, as
// that user's, as the system would say of one another user put in a folder
// they may write in too. This user cannot make one.
function ownedBy(whose, body) {
  const kept = { lstatSync: fs.lstatSync, statSync: fs.statSync };
  for (const name of Object.keys(kept)) {
    fs[name] = (at, ...rest) => {
      const s = kept[name](at, ...rest);
      const uid = s && whose(path.resolve(String(at)));
      return uid === undefined || !s ? s : Object.assign(s, { uid: typeof s.uid === "bigint" ? BigInt(uid) : uid });
    };
  }
  try {
    return body();
  } finally {
    Object.assign(fs, kept);
  }
}
const ANOTHER = 54321;

test("a link another user put on the way is not gone through, one below another link either, but where the folder it is in is theirs, or where it is the system's", users, () => {
  const { root, project } = place();
  const way = path.join(root, "way");
  fs.symlinkSync("elsewhere", way);
  fs.symlinkSync("way", path.join(root, "users"));
  const by = (whose, at) => ownedBy(whose, () => judged(project, at));
  const theirs = (at) => (at === way ? ANOTHER : undefined);
  assert.equal(by(theirs, "../way/fit"), `${path.join("..", "way")}, on its way, is ${THEIRS}`);
  assert.equal(by(theirs, "../users/fit"), `${path.join("..", "users")}, on its way, leads through ${THEIRS}`);
  // Linux gives no way through such a link in a folder like /tmp.
  const stat = fs.statSync;
  fs.statSync = (at, ...rest) => {
    if ([way, path.join(root, "users")].includes(String(at))) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
    return stat(at, ...rest);
  };
  try {
    assert.equal(by(theirs, "../users/fit"), `${path.join("..", "users")}, on its way, leads through ${THEIRS}`);
  } finally {
    fs.statSync = stat;
  }
  // The first of two, and one in a folder that tells of no user.
  assert.equal(by((at) => (at === way || at === path.join(root, "users") ? ANOTHER : undefined), "../users/fit"), `${path.join("..", "users")}, on its way, is ${THEIRS}`);
  const shut = (go, at) => (at === root ? refusing("EPERM") : go());
  withFs({ lstatSync: shut, statSync: shut }, () => assert.equal(by(theirs, "../way/fit"), `${path.join("..", "way")}, on its way, is ${THEIRS}`));
  assert.equal(by((at) => (at === way || at === root ? ANOTHER : undefined), "../way/fit"), null);
  assert.equal(by((at) => (at === way ? 0 : undefined), "../way/fit"), null);
  assert.equal(judged(project, "../way/fit"), null);
});

test("this user's own link in a folder of another, as one in /tmp, is gone through", users, () => {
  const { root, project } = place();
  fs.symlinkSync("elsewhere", path.join(root, "way"));
  assert.equal(ownedBy((at) => (at === root ? ANOTHER : undefined), () => judged(project, "../way/fit")), null);
});

test("in a sandbox that has one number for every other user, a link of that number is not taken for the folder's own where others may write", users, () => {
  const { root, project } = place();
  const way = path.join(root, "way");
  fs.symlinkSync("elsewhere", way);
  const by = (mode, map, user = 65534) => {
    fs.chmodSync(root, mode);
    const read = { readFileSync: (go, at) => (at === "/proc/self/uid_map" ? map() : go()) };
    return withFs(read, () => ownedBy((at) => (at === way || at === root ? user : undefined), () => judged(project, "../way/fit")));
  };
  const sandbox = () => "      1000       1000          1\n";
  const theirs = `${path.join("..", "way")}, on its way, is ${THEIRS}`;
  assert.deepEqual([0o755, 0o775, 0o757, 0o1777].map((mode) => by(mode, sandbox)), [null, theirs, theirs, theirs]);
  // One the sandbox does know, and where every user has a number of their own.
  assert.equal(by(0o777, sandbox, ANOTHER), null);
  assert.equal(by(0o777, () => "         0          0 4294967295\n"), null);
  assert.equal(by(0o777, () => refusing("ENOENT")), process.platform === "linux" ? theirs : null);
});

test("a link of root's in a folder only root may write in is how the machine is laid out, and gone through where it leads out too, but in a run of root's own", users, () => {
  const { project } = place();
  const media = path.join(project, "media");
  fs.symlinkSync("../elsewhere", media);
  const { getuid } = process;
  const by = (uid, owner, folder = owner, mode = 0o755) => {
    process.getuid = () => uid;
    fs.chmodSync(project, mode);
    try {
      return ownedBy((at) => ({ [media]: owner, [project]: folder })[at], () => judged(project, "media/fit", { files: ["clip.mp4"] }));
    } finally {
      process.getuid = getuid;
    }
  };
  const out = `media, on its way, is ${OUT}`;
  assert.equal(by(1000, 0), null);
  assert.equal(by(1000, 1000), out);
  assert.equal(by(0, 0), out);
  // As a container run as root leaves one in the project it was given.
  assert.equal(by(1000, 0, 1000), out);
  for (const mode of [0o775, 0o757, 0o1777]) assert.equal(by(1000, 0, 0, mode), out, mode.toString(8));
  // One of this user's own there, and one in a folder that tells of no user.
  assert.equal(by(1000, 1000, 0), out);
  const shut = (go, at) => (at === project ? refusing("EPERM") : go());
  withFs({ lstatSync: shut, statSync: shut }, () => assert.equal(by(1000, 0), out));
  // On a system that names no user of a file, as Windows, each is this one's.
  process.getuid = undefined;
  try {
    assert.equal(ownedBy((at) => (at === media ? ANOTHER : undefined), () => judged(project, "media/fit")), `media, on its way, is ${OUT}`);
    assert.equal(ownedBy((at) => (at === media ? 0 : undefined), () => judged(project, "media/fit")), `media, on its way, is ${OUT}`);
  } finally {
    process.getuid = getuid;
  }
});

test("with the start folder gone a whole path is judged all the same, and names are shown as the kit shows them", posix, () => {
  const { root, project } = place();
  fs.symlinkSync("../elsewhere", path.join(project, "media"));
  fs.symlinkSync("elsewhere", path.join(root, "way"));
  assert.equal(judged(null, path.join(project, "media", "fit")), null);
  assert.equal(judged(null, path.join(root, "way")), ITSELF);
  assert.equal(ownedBy((at) => (at === path.join(root, "way") ? ANOTHER : undefined), () => judged(null, path.join(root, "way", "fit"))), `${path.join(root, "way")}, on its way, is ${THEIRS}`);
  assert.equal(judged(project, "media/fit", { shown: (at) => `<${at}>` }), `<media>, on its way, is ${OUT}`);
});

// What the rule says of each of `asked` in a process of its own, started by
// `sh` once `before` has run there with `at` as $1.
function started(before, at, ...asked) {
  const ask = `for (const at of ${JSON.stringify(asked)}) console.log(require(${JSON.stringify(LIB)}).throughLink(at, { kit: "the kit", files: ["clip.mp4"] }))`;
  const run = spawnSync("/bin/sh", ["-c", `${before} && exec "$2" -e "$3"`, "sh", at, process.execPath, ask], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.trimEnd().split("\n");
}
const unread = (why) => `it is named from the folder the kit runs in, which ${why}: give a whole path as --out`;
const NAMELESS = unread("has a name that is not UTF-8");
const GONE = unread("is gone");

test("the start folder is the one the process runs in where none is given", posix, () => {
  const { project } = place();
  fs.symlinkSync("../elsewhere", path.join(project, "media"));
  assert.deepEqual(started('cd "$1"', project, "media/fit", "fit"), [`media, on its way, is ${OUT}`, "null"]);
});

test("a name from a start folder that is gone, or whose own name is not UTF-8, is refused, and a whole path judged", posix, () => {
  const { root, project } = place();
  const way = path.join(root, "way");
  fs.symlinkSync("elsewhere", way);
  assert.deepEqual(started('cd "$1" && rmdir "$1"', project, "fit", path.join(way, "fit"), way), [GONE, "null", ITSELF]);
  // A name with the sign such a one is read with is a name as any other.
  const sign = path.join(root, "p\ufffd");
  fs.mkdirSync(sign);
  fs.symlinkSync("../elsewhere", path.join(sign, "media"));
  assert.deepEqual(started('cd "$1"', sign, "fit", "media/fit"), ["null", `media, on its way, is ${OUT}`]);
  // It is known all the same where the run has gone elsewhere since.
  assert.equal(judged(sign, "fit"), NAMELESS);
  assert.equal(judged(sign, path.join(sign, "media", "fit")), `${path.join(sign, "media")}, on its way, is ${OUT}`);
});

test("a start folder whose name is not UTF-8 is not taken for the one its name reads as", linux, () => {
  const { root } = place();
  const bytes = Buffer.concat([Buffer.from(`${root}/p`), Buffer.from([0xff])]);
  fs.mkdirSync(bytes);
  assert.deepEqual(started(`cd "$(printf '%s/p\\377' "$1")"`, root, "fit"), [NAMELESS]);
  fs.symlinkSync("elsewhere", bytes.toString("utf8"));
  assert.deepEqual(started(`cd "$(printf '%s/p\\377' "$1")"`, root, "fit", path.join(root, "fit")), [NAMELESS, "null"]);
  // The same where the kit names the folder itself.
  assert.equal(judged(bytes.toString("utf8"), "fit"), NAMELESS);
});

test("a name from a start folder whose path the system does not give, as one longer than it takes, is refused in words of its own", linux, () => {
  const { root } = place();
  const deep = `at=$1; cd "$at"; n=$(printf 'd%.0s' $(seq 200)); for i in $(seq 22); do mkdir "$n" && cd -P "$n" || exit 1; done`;
  try {
    assert.deepEqual(started(`{ ${deep}; }`, root, "fit", path.join(root, "fit")), [unread("has a path the system does not give"), "null"]);
  } finally {
    // Node 22's own removal goes by whole paths, which the system does not take
    // here.
    spawnSync("rm", ["-rf", "--", path.join(root, "d".repeat(200))]);
  }
});

test("the walk looks once at each name on the way, those in the texts of links among them", posix, () => {
  const { project } = place();
  fs.mkdirSync(path.join(project, "real"));
  // macOS counts the texts of links inside links against the 1,024 bytes of
  // one path, and the eighth of these holds the other seven's.
  const times = process.platform === "darwin" ? 12 : 100;
  const back = "real/../".repeat(times);
  for (let n = 1; n <= 8; n++) fs.symlinkSync(n === 1 ? `${back}real` : `back-${n - 1}/../${back}real`, path.join(project, `back-${n}`));
  assert.ok(goesTo(project, "back-8", path.join(project, "real")));
  const lstat = fs.lstatSync;
  let looks = 0;
  fs.lstatSync = (...args) => {
    looks++;
    return lstat(...args);
  };
  try {
    assert.equal(judged(project, `back-8/${"a/".repeat(400)}fit`), null);
  } finally {
    fs.lstatSync = lstat;
  }
  // 8 links, one name more in the text of each than it goes back, and the
  // names of the folder.
  assert.ok(looks < 8 * (times + 2) + project.split(path.sep).length + 10, `${looks} looks`);
});

test("the reason and what helps can be had apart, for a kit that says them of something else than --out", posix, () => {
  const { root, project, elsewhere } = place();
  fs.symlinkSync(elsewhere, path.join(project, "media"));
  const apart = (at, start = project) => linkOnWay(at, { kit: "the kit", start });
  assert.equal(apart("new/fit"), null);
  assert.deepEqual(apart("media"), { why: "it is a link, and the kit writes to no folder that is one", give: "itself" });
  assert.deepEqual(apart("media/params.json"), { why: "media, on its way, is a link that leads out of the folder the kit runs in", give: "real" });
  assert.deepEqual(apart("fit", null), { why: "it is named from the folder the kit runs in, which is gone", give: "whole" });
  fs.symlinkSync("real", path.join(project, "shut"));
  fs.mkdirSync(path.join(project, "real"));
  withFs({ readlinkSync: () => refusing("EACCES") }, () => assert.deepEqual(apart("shut/fit"), { why: "shut, on its way, is a link the kit cannot follow to its end", give: "other" }));
  assert.ok(fs.existsSync(root));
});

// Runs `body` with `dir` as the folder the process runs in, as a kit's is.
function runIn(dir, body) {
  const from = process.cwd();
  process.chdir(dir);
  try {
    return body();
  } finally {
    process.chdir(from);
  }
}
const held = (start, at, more = {}) => holdWay(at, { kit: "the kit", start, ...more });

test("the way to a name with no start folder to read it from is refused as the name is", posix, () => {
  const { project } = place();
  assert.equal(held(null, "fit").wrong(), GONE);
  assert.equal(held(null, path.join(project, "fit")).wrong(), null);
});

test("nothing is wrong with a way that is kept while its folders stay the ones they were, whatever the run makes, moves and removes in them", () => {
  const { root, project } = place();
  fs.mkdirSync(path.join(project, "own"));
  fs.writeFileSync(path.join(project, "clip.mp4"), "");
  runIn(project, () => {
    const ways = ["own", "own/new/fit", "new", path.join(project, "own"), path.join(root, "beside", "fit"), "."].map((at) => held(project, at, { files: ["clip.mp4", "own"] }));
    const right = () => ways.forEach((way, n) => assert.equal(way.wrong(), null, `${n}`));
    right();
    fs.mkdirSync(path.join(project, "own", "new", "fit"), { recursive: true });
    fs.mkdirSync(path.join(project, "new"));
    fs.mkdirSync(path.join(root, "beside"));
    right();
    fs.renameSync(path.join(project, "own", "new"), path.join(project, "own", "old"));
    fs.rmSync(path.join(project, "new"), { recursive: true });
    fs.writeFileSync(path.join(project, "own", "made.wav"), "");
    fs.rmSync(path.join(project, "clip.mp4"));
    right();
  });
});

test("the folder a run was started in, moved away with a link or another folder put at its name, is told of before a file goes there", posix, () => {
  const { root, project, elsewhere } = place();
  const IN = "the folder the kit runs in was moved or removed, or another came in its place, while the run worked";
  fs.mkdirSync(path.join(project, "fit"));
  fs.mkdirSync(path.join(elsewhere, "fit"));
  runIn(project, () => {
    const [near, far, whole, beside] = ["fit", "new/fit", path.join(project, "fit"), path.join(root, "other", "fit")].map((at) => held(project, at));
    const away = path.join(root, "away");
    fs.renameSync(project, away);
    for (const way of [near, far, whole]) assert.equal(way.wrong(), IN);
    // By its name the run would now write behind that link, and no link on
    // that way leads out of a folder it knows.
    fs.symlinkSync(elsewhere, project);
    assert.equal(judged(project, "fit"), null);
    for (const way of [near, far, whole]) assert.equal(way.wrong(), IN);
    // One it was not told of when it looked first is told of all the same.
    assert.equal(held(project, "fit").wrong(), IN);
    fs.rmSync(project);
    fs.mkdirSync(path.join(project, "fit"), { recursive: true });
    for (const way of [near, far, whole]) assert.equal(way.wrong(), IN);
    // A folder elsewhere is none of its.
    assert.equal(beside.wrong(), null);
    fs.rmSync(project, { recursive: true });
    fs.renameSync(away, project);
    for (const way of [near, far, whole]) assert.equal(way.wrong(), null);
  });
});

test("the folder a run is to write in, or the nearest one there on its way, is told of once it is moved, removed or another", () => {
  const { root, project } = place();
  const own = path.join(project, "own");
  runIn(root, () => {
    for (const [at, name, gone, other] of [
      ["project/own", null, "it was moved or removed while the run worked", "another folder came in its place while the run worked"],
      ["project/own/new/fit", path.join("project", "own"), null, null],
      [path.join(own, "new"), own, null, null],
    ]) {
      fs.mkdirSync(own);
      const way = held(root, at);
      const shown = held(root, at, { shown: (one) => `<${one}>` });
      assert.equal(way.wrong(), null);
      fs.renameSync(own, `${own}-away`);
      assert.equal(way.wrong(), gone || `${name} was moved or removed while the run worked`);
      assert.equal(shown.wrong(), gone || `<${name}> was moved or removed while the run worked`);
      fs.mkdirSync(own);
      assert.equal(way.wrong(), other || `another folder came in the place of ${name} while the run worked`);
      fs.rmdirSync(own);
      fs.writeFileSync(own, "");
      assert.equal(way.wrong(), other || `another folder came in the place of ${name} while the run worked`);
      fs.rmSync(own);
      fs.renameSync(`${own}-away`, own);
      assert.equal(way.wrong(), null);
      fs.rmdirSync(own);
    }
  });
});

test("the nearest folder on the way, gone before the run has made anything there, is made anew by the run, and the way is kept from the one above it", () => {
  const { root, project } = place();
  runIn(project, () => {
    fs.mkdirSync("launch");
    const [way, own] = ["launch/kit", "launch"].map((at) => held(project, at));
    // As another run does with a folder it made for itself, once it has failed.
    fs.rmdirSync("launch");
    assert.equal(way.wrong(), "launch was moved or removed while the run worked");
    assert.equal(way.wrong({ made: false }), null);
    assert.equal(way.wrong(), null);
    fs.mkdirSync(path.join("launch", "kit"), { recursive: true });
    assert.equal(way.wrong(), null);
    // Another one in its place is told of all the same.
    const next = held(project, "launch/kit/fit");
    fs.rmSync("launch", { recursive: true });
    fs.mkdirSync(path.join("launch", "kit"), { recursive: true });
    assert.equal(next.wrong({ made: false }), `another folder came in the place of ${path.join("launch", "kit")} while the run worked`);
    // The folder the run writes in itself is the one it looked at, or none.
    fs.rmSync("launch", { recursive: true });
    assert.equal(own.wrong({ made: false }), "it was moved or removed while the run worked");
    // What is kept is told of with `made` false too. Windows renames no folder
    // a process runs in.
    if (process.platform === "win32") return;
    fs.renameSync(project, path.join(root, "away"));
    assert.notEqual(way.wrong({ made: false }), null);
    fs.mkdirSync(project);
    assert.notEqual(way.wrong({ made: false }), null);
    fs.rmdirSync(project);
    fs.renameSync(path.join(root, "away"), project);
    assert.equal(way.wrong({ made: false }), null);
  });
});

test("on a disk that gives a folder another number once the system has let it go, as FAT does, the way stays the same one, as its folders are held open", linux, () => {
  const { project } = place();
  for (const at of ["own", "new/kit"]) fs.mkdirSync(path.join(project, at), { recursive: true });
  fs.writeFileSync(path.join(project, "own", "clip.mp4"), "");
  runIn(project, () => {
    const before = fs.readdirSync("/proc/self/fd").length;
    const ways = ["own/fit", path.join(project, "own"), "own", "new/kit/fit"].map((at) => held(project, at, { files: ["own/clip.mp4"] }));
    const openNow = fs.readdirSync("/proc/self/fd").map((fd) => {
      try {
        return fs.readlinkSync(`/proc/self/fd/${fd}`);
      } catch {
        return null;
      }
    });
    // Each of the two once, however many ways go by it.
    const folders = [project, path.join(project, "own"), path.join(project, "new", "kit")];
    for (const at of folders) assert.equal(openNow.filter((one) => one === at).length, 1, at);
    assert.equal(fs.readdirSync("/proc/self/fd").length, before + folders.length);
    for (const way of ways) assert.equal(way.wrong(), null);
    // Another at its name has a number of its own, as the one held keeps its.
    for (const at of ["own", "new"]) fs.rmSync(at, { recursive: true });
    for (const at of ["own", "new/kit"]) fs.mkdirSync(at, { recursive: true });
    for (const way of ways) assert.notEqual(way.wrong(), null);
  });
});

test("a link that comes on a way that is kept is told of in the words throughLink() has for it", posix, () => {
  const { project, elsewhere } = place();
  runIn(project, () => {
    const way = held(project, "media/fit");
    assert.equal(way.wrong(), null);
    fs.symlinkSync(elsewhere, path.join(project, "media"));
    assert.equal(way.wrong(), `media, on its way, is ${OUT}`);
    fs.rmSync(path.join(project, "media"));
    fs.mkdirSync(path.join(project, "media"));
    assert.equal(way.wrong(), null);
    fs.symlinkSync(elsewhere, path.join(project, "media", "fit"));
    assert.equal(way.wrong(), ITSELF);
  });
});

test("the folder of a file the run was given, and a folder it was given, are kept too, the first from when the kit opened the file where it says so", posix, () => {
  const { root, project, elsewhere } = place();
  const clip = path.join(project, "clip.mp4");
  fs.writeFileSync(clip, "");
  const IN = `the folder ${clip} is in was moved or removed, or another came in its place, while the run worked`;
  runIn(root, () => {
    const opened = fs.statSync(project, { bigint: true });
    const files = [clip];
    const before = held(root, path.join(project, "fit"), { files });
    fs.renameSync(project, path.join(root, "away"));
    fs.symlinkSync(elsewhere, project);
    assert.equal(before.wrong(), IN);
    // Looked at first once the link is there, it is known only by the kit.
    assert.equal(held(root, path.join(project, "fit"), { files }).wrong(), null);
    assert.equal(held(root, path.join(project, "fit"), { files, homeOf: (file) => (file === clip ? opened : null) }).wrong(), IN);
    // A folder that is not named by it, and one the run was given itself.
    assert.equal(held(root, path.join(elsewhere, "fit"), { files, homeOf: () => opened }).wrong(), null);
    fs.rmSync(project);
    fs.renameSync(path.join(root, "away"), project);
    const given = held(root, path.join(project, "fit"), { files: ["project"] });
    assert.equal(given.wrong(), null);
    fs.renameSync(project, path.join(root, "away"));
    fs.mkdirSync(project);
    assert.equal(given.wrong(), "the folder project was moved or removed, or another came in its place, while the run worked");
  });
});

test("a folder on a disk that numbers it anew at each look, or not at all, is told by its real path, and one that gives no look is let be", posix, () => {
  const { root, project, elsewhere } = place();
  fs.mkdirSync(path.join(project, "own"));
  let n = 1000n;
  for (const ino of [() => n++, () => 0n]) {
    runIn(project, () => withFs({ statSync: (go) => Object.assign(go(), { ino: ino() }) }, () => {
      const ways = ["own", "own/new", path.join(root, "new")].map((at) => held(project, at));
      for (const way of ways) assert.equal(way.wrong(), null);
      fs.renameSync(path.join(project, "own"), path.join(project, "away"));
      fs.symlinkSync(elsewhere, path.join(project, "own"));
      for (const way of ways.slice(0, 2)) assert.notEqual(way.wrong(), null);
      assert.equal(ways[2].wrong(), null);
      fs.rmSync(path.join(project, "own"));
      fs.renameSync(path.join(project, "away"), path.join(project, "own"));
    }));
  }
  runIn(project, () => {
    const way = held(project, "own/new");
    withFs({ statSync: (go, at) => (at === path.join(project, "own") ? refusing("EACCES") : go()) }, () => {
      assert.equal(way.wrong(), null);
      assert.equal(held(project, "own/new").wrong(), null);
    });
    assert.equal(way.wrong(), null);
  });
});
