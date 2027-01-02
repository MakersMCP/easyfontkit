"use strict";

// What the galleries of other agents read of this package. Pi's and TanStack's find it on
// npm by a keyword, and show its skill and its picture; Pi's counts it among the skills by
// "skills". DeepSeek Harness adds the rows of the file its "dsh" key names to a profile,
// which hand its model the skill of the copy installed there. This file is the same in
// every kit.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const ROOT = path.join(__dirname, "..");
const pkg = require("../package.json");

test("the galleries that read npm find the package by their keywords, its skill where it says and its picture in the repository", () => {
  for (const word of ["skills", "pi-package", "tanstack-intent", "dsh-plugin", "deepseek-harness"]) assert.ok(pkg.keywords.includes(word), word);
  assert.deepEqual(pkg.pi.skills, ["./skills"]);
  assert.ok(pkg.files.includes("skills"));
  assert.ok(fs.statSync(path.join(ROOT, "skills", pkg.name, "SKILL.md")).isFile());
  const from = `https://raw.githubusercontent.com/MakersMCP/${pkg.name}/main/`;
  for (const address of [pkg.pi.image, pkg.pi.video].filter(Boolean)) {
    assert.ok(address.startsWith(from), address);
    assert.ok(fs.statSync(path.join(ROOT, address.slice(from.length))).isFile(), address);
  }
});

test("the rows DeepSeek Harness adds to a profile name the skills of the copy installed there", (t) => {
  assert.deepEqual(pkg.dsh, { bundle: { patch: "./cordis.patch.yml" } });
  assert.ok(pkg.files.includes("cordis.patch.yml"));
  const where = `process.getBuiltinModule('node:module').createRequire(baseUrl + 'package.json').resolve('${pkg.name}/package.json').replace(/package\\.json$/, 'skills')`;
  assert.equal(fs.readFileSync(path.join(ROOT, "cordis.patch.yml"), "utf8").replace(/\r\n/g, "\n"), `- insert:
    - id: ${pkg.name}
      name: '@deepseek-ai/dsh-skill-filesystem'
      config:
        providerName: ${pkg.name}
        includeDefaultRoots: false
        customSkillDirs:
          - !!js ${where}
`);
  const profile = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "galleries-")));
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  const copy = path.join(profile, "node_modules", pkg.name);
  fs.mkdirSync(copy, { recursive: true });
  fs.copyFileSync(path.join(ROOT, "package.json"), path.join(copy, "package.json"));
  // The harness works the line out with its profile's folder as baseUrl.
  assert.equal(new Function("baseUrl", `return ${where}`)(`${pathToFileURL(profile)}/`), path.join(copy, "skills"));
});
