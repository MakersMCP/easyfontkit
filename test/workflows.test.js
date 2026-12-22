"use strict";

// The workflows that test the kit on every push and before every release,
// held to what the README's Requirements say it is tested on: the Ubuntu
// runners and the Node.js versions of test.yml and of publish.yml's tests,
// the step that lets Chrome's sandbox start placed before the tests, and a
// publish that waits for every test job and takes only a tag that is the
// package's version. Each job ends after a time of its own, and one more runs
// the tests where there is no browser. Read as text: Node comes with no YAML parser. No test
// read them before, so a workflow edit that dropped a runner or a Node.js,
// or let publish run without the tests, would have shown only at a release.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const read = (...parts) => fs.readFileSync(path.join(__dirname, "..", ...parts), "utf8");
const workflow = (name) => read(".github", "workflows", name);

// The runners and the Node.js versions of a workflow's test job, none of
// which stops the others when it fails.
function matrix(name) {
  const found = /\n {2}test:\n[\s\S]*?\n {6}fail-fast: false\n {6}matrix:\n {8}os: \[([^\]\n]*)\]\n {8}node: \[([^\]\n]*)\]\n {4}runs-on: \$\{\{ matrix\.os \}\}\n/.exec(workflow(name));
  assert.ok(found, `${name} has a test job whose matrix gives its runners and its Node.js versions, with fail-fast off`);
  return { os: found[1].split(", "), node: found[2].split(", ") };
}

// A list as the README writes one: "a, b and c".
const words = (list) => (list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}` : list[0]);
const runner = (os) => (os === "ubuntu-latest" ? "on GitHub's ubuntu-latest runner" : `on Ubuntu ${os.replace(/^ubuntu-/, "")}`);

test("test.yml and publish.yml test on Ubuntu 22.04, 24.04 and ubuntu-latest, each with Node.js 22, the lowest the kit takes, and 24, which the README's Requirements name, on every push and before every release, and let Chrome's sandbox start before the tests", () => {
  const tested = matrix("test.yml");
  assert.deepEqual(tested, { os: ["ubuntu-22.04", "ubuntu-24.04", "ubuntu-latest"], node: ["22", "24"] });
  assert.equal(`>=${tested.node[0]}`, require("../package.json").engines.node, "the lowest Node.js tested is the lowest the kit takes");
  assert.deepEqual(matrix("publish.yml"), tested, "a release is tested as every push is");
  // A push to a branch, and no tag, whose release has publish.yml run them.
  assert.match(workflow("test.yml"), /\non:\n {2}push:\n {4}branches: \["\*\*"\]\n {2}pull_request:\n\njobs:\n/);
  assert.match(workflow("publish.yml"), /\non:\n {2}release:\n {4}types: \[created\]\n/);
  for (const name of ["test.yml", "publish.yml"]) {
    const text = workflow(name);
    assert.match(text, /\n {10}node-version: \$\{\{ matrix\.node \}\}\n/, `${name} sets up the matrix's Node.js for its tests`);
    // 22.04 has no such setting, and sysctl fails on a key it does not have.
    const sandbox = text.indexOf("if [ -e /proc/sys/kernel/apparmor_restrict_unprivileged_userns ]; then sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0; fi");
    const tests = text.indexOf("npm test");
    assert.ok(sandbox !== -1 && tests !== -1 && sandbox < tests, `${name} lets Chrome's sandbox start before npm test`);
  }
  const readme = read("README.md");
  const line = `- Linux, where it is tested: ${words(tested.os.map(runner))}, each with Node.js ${words(tested.node)}, on every push and before every release.`;
  assert.ok(readme.includes(`\n${line} `), `the README's Requirements say: ${line}`);
  const chrome = `the ones GitHub's ${words(tested.os)} runners come with`;
  assert.ok(readme.includes(chrome), `the README's Requirements say the Chrome it is tested with is ${chrome}`);
});

// apt-get hung for 26 minutes twice on 2026-12-22 in another kit's run, and
// GitHub's own limit for a job is six hours.
test("every job of test.yml and publish.yml ends after a time of its own, and so does a step that runs apt-get", () => {
  const limits = {};
  for (const name of ["test.yml", "publish.yml"]) {
    for (const job of workflow(name).split("\njobs:\n")[1].split(/^ {2}(?=[\w-]+:$)/m).slice(1)) {
      const [, minutes] = /^ {4}timeout-minutes: (\d+)$/m.exec(job) || [];
      limits[`${name} ${/^[\w-]+/.exec(job)[0]}`] = Number(minutes);
      for (const step of job.split(/^ {6}- /m).filter((text) => text.includes("apt-get"))) assert.match(step, /^ {8}timeout-minutes: 10$/m, `${name}: ${step}`);
    }
  }
  assert.deepEqual(limits, { "test.yml test": 30, "test.yml without-a-browser": 20, "publish.yml test": 30, "publish.yml publish": 15 });
});

// A job that said it runs without a browser where one is there would have the
// tests that start one passed over, should the browser go from its runner.
test("one job alone, test.yml's in a container that has no browser, tells the tests that it runs without one", () => {
  const jobs = Object.fromEntries(["test.yml", "publish.yml"].flatMap((name) => workflow(name).split("\njobs:\n")[1].split(/^ {2}(?=[\w-]+:$)/m).slice(1).map((job) => [`${name} ${/^[\w-]+/.exec(job)[0]}`, job])));
  assert.deepEqual(Object.keys(jobs).filter((name) => /EASYFONTKIT_TESTS_WITHOUT_BROWSER/.test(jobs[name])), ["test.yml without-a-browser"]);
  assert.match(jobs["test.yml without-a-browser"], /^ {6}EASYFONTKIT_TESTS_WITHOUT_BROWSER: \S/m);
  assert.match(jobs["test.yml without-a-browser"], /^ {6}- run: npm test$/m);
  assert.match(jobs["test.yml without-a-browser"], new RegExp(`^ {4}container: node:${/\d+/.exec(require("../package.json").engines.node)[0]}$`, "m"), "the lowest Node.js the kit takes");
});

test("publish.yml publishes only once every test job has passed, and only a tag that is the package's version, as every manifest that carries the version says it too", () => {
  const text = workflow("publish.yml");
  assert.match(text, /\n {2}publish:\n {4}needs: test\n/);
  assert.match(text, /test "\$\{GITHUB_REF_NAME#v\}" = "\$version"/);
  // Each manifest a store or a plugin list reads the version from, held to
  // package.json's by the versions test in kit-fonts.test.js.
  const loop = /\n {10}for file in ([^;\n]+); do\n/.exec(text);
  assert.ok(loop, "publish.yml checks the manifests against the tag");
  assert.deepEqual(loop[1].split(" ").sort(), [".claude-plugin/marketplace.json", ".claude-plugin/plugin.json", ".codex-plugin/plugin.json", "gemini-extension.json", "plugin.json"]);
  const checked = text.indexOf("Check the tag matches the version");
  assert.ok(checked !== -1 && checked < text.indexOf("npm publish --provenance"), "the tag is checked before the publish");
});
