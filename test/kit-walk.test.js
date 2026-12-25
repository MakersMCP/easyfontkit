"use strict";

// The kit end to end in a real headless browser (skipped when none is
// installed), against pages served from this process: the walk down the page,
// in its window or in an element that scrolls it, past what takes the wheel,
// from the top, and on a page that stops its own scrolling.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { makeFontKit } = require("../skills/easyfontkit/scripts/lib/kit");
const { findChrome } = require("../skills/easyfontkit/scripts/lib/chrome");
const { interAs } = require("./helpers");
const { serve, PLAIN_RULES } = require("./kit-helpers");

const noBrowser = !findChrome() && "no Chrome, Chromium, Edge or Brave installed";

test("a page that keeps the wheel from moving it gets no note on the walk when the run is short of time before its first step, as it gets none with time enough, and one the wheel can move is said to have run short, where neither got a note", { skip: noBrowser, timeout: 120_000 }, async (t) => {
  // Pages exactly 18,000 pixels high in a window 900 high; one whose html
  // hides what overflows it, and one whose body does, with html leaving both
  // ways visible, so that the window takes the body's overflow.
  const page = (more) => ({ body: `<!doctype html><html><head><meta charset="utf-8"><title>Tall</title>${PLAIN_RULES}<style>html,body,h1,p{margin:0}body{height:18000px}${more}</style></head><body><h1>Tall</h1><p>A page higher than the window.</p></body></html>` });
  const { server, origin } = await serve({ "/still": page("html{overflow:hidden}"), "/still-body": page("body{overflow:hidden}"), "/moves": page("") });
  t.after(() => server.close());
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-still-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  // The least time a run is given, as by --timeout 30, which leaves the walk
  // less than the 30 s it keeps for reading the page.
  const still = await makeFontKit(`${origin}/still`, { dir: path.join(parent, "still"), timeLimit: 30_000 });
  assert.deepEqual(still.kit.notes, []);
  const stillBody = await makeFontKit(`${origin}/still-body`, { dir: path.join(parent, "still-body"), timeLimit: 30_000 });
  assert.deepEqual(stillBody.kit.notes, [], "a page whose body hides what overflows it");
  const moves = await makeFontKit(`${origin}/moves`, { dir: path.join(parent, "moves"), timeLimit: 30_000 });
  assert.deepEqual(moves.kit.notes, ["The run's time ran short before the page was scrolled to its end (read down to 900 of 18,000 pixels): fonts used only further down may be missing from the kit. Give it more time with --timeout."]);
});

// An app shell as many are: html and body hide what overflows them, and the
// content scrolls in an element that fills the window. A script adds a code
// block in a web font once a mark 6,000 pixels down that element comes into
// view, as pages that render their sections on the way down do. On Chrome
// 155 the kit of such a page had no code role, no file of its font and no
// note, where the same content in a page whose window scrolls gave both.
// The element can stand in an open shadow root, as Ionic's ion-content has
// its scroller: with the content slotted into it (/slotted), with a spacer in
// the shadow root of an element inside it (/nested), or in the shadow root
// of an element that stands in the shadow root of the page's element
// (/deep); or the page's own element scrolls and holds an element whose
// shadow root holds the spacer (/host-out). The walk looks for the large
// elements that scroll in the document and in every open shadow root in it,
// and without the look into shadow roots it found none of /slotted, /nested
// and /deep on Chrome 155. In /shell-pre the element holds a block of code
// 300 pixels high with 3,000 inside across the window's middle at the first
// step, too small to be walked: the element is walked past it to its end, so
// the code block the script adds is in the kit, while the code role stays
// the browser's monospace that the block's lines are drawn in.
test("a page that scrolls in an element filling the window, in the page or in an open shadow root, is walked in that element, so a code block its script adds on the way down, in a web font, is in the kit, as it is where the window scrolls, where it was missing and nothing said so", { skip: noBrowser, timeout: 120_000 }, async (t) => {
  const mono = interAs({ names: { 1: "Probe Mono", 2: "Regular", 4: "Probe Mono Regular", 6: "ProbeMono-Regular" } });
  const lazy = `<script>new IntersectionObserver((entries, observer) => { if (!entries.some((entry) => entry.isIntersecting)) return; observer.disconnect(); const code = document.createElement("code"); code.style.fontFamily = '"Probe Mono", monospace'; code.textContent = "const answer = 42;"; const pre = document.createElement("pre"); pre.append(code); document.getElementById("s").append(pre); }).observe(document.getElementById("s"));</script>`;
  const page = (shell) => ({ body: `<!doctype html><html><head><meta charset="utf-8"><title>Lazy</title>${PLAIN_RULES}<style>@font-face { font-family: "Probe Mono"; src: url("/m.ttf") format("truetype"); }${shell ? "html, body { overflow: hidden; height: 100%; margin: 0; }" : ""}</style></head><body><div style="${shell ? "height:100%;overflow:auto" : ""}"><h1>Lazy</h1><p>The code comes further down.</p><div style="height:6000px"></div><div id="s"></div></div>${lazy}</body></html>` });
  // An element with an open shadow root that holds the given markup.
  const define = (name, inside) => `<script>customElements.define(${JSON.stringify(name)}, class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: "open" }).innerHTML = ${JSON.stringify(inside)}; } });</script>`;
  const scroller = (inside) => `<div style="height:100%;overflow-y:auto">${inside}</div>`;
  const shadowPage = (body) => ({ body: `<!doctype html><html><head><meta charset="utf-8"><title>Lazy</title>${PLAIN_RULES}<style>@font-face { font-family: "Probe Mono"; src: url("/m.ttf") format("truetype"); }html, body { overflow: hidden; height: 100%; margin: 0; } app-content, app-spacer, app-root { display: block; } app-content, app-root { height: 100%; }</style></head><body>${body}${lazy}</body></html>` });
  const slotted = shadowPage(`${define("app-content", scroller("<slot></slot>"))}<app-content><h1>Lazy</h1><p>The code comes further down.</p><div style="height:6000px"></div><div id="s"></div></app-content>`);
  const nested = shadowPage(`${define("app-spacer", '<div style="height:6000px"></div>')}${define("app-content", scroller('<slot name="top"></slot><app-spacer></app-spacer><slot></slot>'))}<app-content><div slot="top"><h1>Lazy</h1><p>The code comes further down.</p></div><div id="s"></div></app-content>`);
  const deep = shadowPage(`${define("app-layout", scroller('<slot name="top"></slot><div style="height:6000px"></div><slot></slot>'))}${define("app-root", '<style>app-layout { display: block; height: 100%; }</style><app-layout><slot name="top" slot="top"></slot><slot></slot></app-layout>')}<app-root><div slot="top"><h1>Lazy</h1><p>The code comes further down.</p></div><div id="s"></div></app-root>`);
  const hostOut = shadowPage(`${define("app-spacer", '<div style="height:6000px"></div>')}<div style="height:100%;overflow:auto"><h1>Lazy</h1><p>The code comes further down.</p><app-spacer></app-spacer><div id="s"></div></div>`);
  const block = `<pre style="max-height:300px;overflow:auto;margin:0">${Array.from({ length: 200 }, (_, i) => `line ${i} of a long block`).join("\n")}</pre>`;
  const shellPre = { body: `<!doctype html><html><head><meta charset="utf-8"><title>Lazy</title>${PLAIN_RULES}<style>@font-face { font-family: "Probe Mono"; src: url("/m.ttf") format("truetype"); }html, body { overflow: hidden; height: 100%; margin: 0; } body > div { padding: 0 8px; }</style></head><body><div style="height:100%;overflow:auto"><h1>Lazy</h1><p>The code comes further down.</p><div style="height:200px"></div>${block}<div style="height:6000px"></div><div id="s"></div></div>${lazy}</body></html>` };
  const { server, origin } = await serve({ "/shell": page(true), "/window": page(false), "/slotted": slotted, "/nested": nested, "/deep": deep, "/host-out": hostOut, "/shell-pre": shellPre, "/m.ttf": { type: "font/ttf", body: mono } });
  t.after(() => server.close());
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-shell-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  for (const route of ["/window", "/shell", "/slotted", "/nested", "/deep", "/host-out"]) {
    const { kit } = await makeFontKit(`${origin}${route}`, { dir: path.join(parent, route.slice(1)), timeLimit: 60_000 });
    assert.equal(kit.roles.code && kit.roles.code.family, "Probe Mono", `${route}: the code block's font is the code role's`);
    assert.ok(kit.families.some((family) => family.name === "Probe Mono" && family.files.length === 1), `${route}: its file is in the kit`);
    assert.deepEqual(kit.notes, [], route);
  }
  const { kit } = await makeFontKit(`${origin}/shell-pre`, { dir: path.join(parent, "shell-pre"), timeLimit: 60_000 });
  assert.ok(kit.families.some((family) => family.name === "Probe Mono" && family.files.length === 1), "/shell-pre: the code block's font and its file are in the kit");
  assert.deepEqual(kit.notes, [], "/shell-pre");
});

// The pages of the walk's tests below, as pages that render their sections on
// the way down: each holds a mark (#s) past which a script adds a code block
// in Probe Mono, a web font, once the mark comes into view. walkKits serves
// them and makes the kit of each route, a path with a fragment where given,
// and hasMono says whether a kit holds that font's file.
const WALK_MONO = interAs({ names: { 1: "Probe Mono", 2: "Regular", 4: "Probe Mono Regular", 6: "ProbeMono-Regular" } });
const WALK_LAZY = `<script>new IntersectionObserver((entries, observer) => { if (!entries.some((entry) => entry.isIntersecting)) return; observer.disconnect(); const code = document.createElement("code"); code.style.fontFamily = '"Probe Mono", monospace'; code.textContent = "const answer = 42;"; const pre = document.createElement("pre"); pre.append(code); document.getElementById("s").append(pre); }).observe(document.getElementById("s"));</script>`;
const walkPage = (style, body, more = "") => ({ body: `<!doctype html><html><head><meta charset="utf-8"><title>Lazy</title>${PLAIN_RULES}<style>@font-face { font-family: "Probe Mono"; src: url("/m.ttf") format("truetype"); }${style}</style></head><body>${body}${WALK_LAZY}${more}</body></html>` });
const WALK_SHELL = "html, body { overflow: hidden; height: 100%; margin: 0; }";
const WALK_TOP = "<h1>Lazy</h1><p>The code comes further down.</p>";
// A block of code 300 pixels high with 200 lines in it, about 3,000 pixels.
const WALK_BLOCK = `<pre style="max-height:300px;overflow:auto;margin:0">${Array.from({ length: 200 }, (_, i) => `line ${i} of a long block`).join("\n")}</pre>`;
// A frame 400 pixels high, as wide as the page, whose document scrolls.
const walkFrame = (inside) => `<iframe style="display:block;width:100%;height:400px;border:0" srcdoc="${inside.replace(/"/g, "&quot;")}"></iframe>`;
const WALK_FRAMED = `<div style="height:300px;overflow:hidden">${WALK_TOP}</div>${walkFrame(`<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0">${Array.from({ length: 300 }, (_, i) => `<p>Inside ${i}</p>`).join("")}</body></html>`)}<div style="height:6000px"></div><div id="s"></div>`;
// A script that takes every wheel over the element of the given class and
// moves nothing, as a map or a code editor of its own does.
const walkTaker = (name) => `<script>document.querySelector(${JSON.stringify(`.${name}`)}).addEventListener("wheel", (event) => event.preventDefault(), { passive: false });</script>`;
async function walkKits(t, pages, routes) {
  const { server, origin } = await serve({ ...pages, "/m.ttf": { type: "font/ttf", body: WALK_MONO } });
  t.after(() => server.close());
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-walk-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const kits = {};
  for (const route of routes) {
    const { kit } = await makeFontKit(`${origin}${route}`, { dir: path.join(parent, route.slice(1).replace(/[^a-z0-9-]/g, "-")), timeLimit: 60_000 });
    kits[route] = kit;
  }
  return kits;
}
const hasMono = (kit) => kit.families.some((family) => family.name === "Probe Mono" && family.files.length === 1);

// A page whose window scrolls, with something at the window's middle that
// takes the wheel on the way down: a block of code as wide as the body under
// its default margins, where it lies across the middle at the first step
// (/pre) or at the second (/pre-low), or at the first step of a page 27,622
// pixels high (/mid-pre); a frame as wide as the window (/frame); a box that
// takes every wheel and moves nothing, as a map does (/map); and a block of
// code in the content beside a nav fixed at the left, across the middle at
// the fourth step (/docs-wheel). The step the wheel does not make is made by
// scrollBy in easyfontkit's own world, and the window walked on to its end.
// On Chrome 155 0.1.6 stopped at each of them but the map, which its try at
// the window's left edge passed, and those kits had no file of the code
// block's font and no note.
test("a page whose window scrolls past a block of code, a frame or a map at the window's middle that takes the wheel is walked on to its end by scrollBy, so a code block its script adds further down, in a web font, is in the kit with no note, where the walk stopped at the block of code and the frame", { skip: noBrowser, timeout: 180_000 }, async (t) => {
  const kits = await walkKits(t, {
    "/pre": walkPage("", `${WALK_TOP}<div style="height:200px"></div>${WALK_BLOCK}<div style="height:6000px"></div><div id="s"></div>`),
    "/pre-low": walkPage("", `${WALK_TOP}<div style="height:900px"></div>${WALK_BLOCK}<div style="height:6000px"></div><div id="s"></div>`),
    "/mid-pre": walkPage("", `${WALK_TOP}<div style="height:200px"></div>${WALK_BLOCK}<div style="height:27000px"></div><div id="s"></div>`),
    "/frame": walkPage("html, body { margin: 0; }", WALK_FRAMED),
    "/map": walkPage("html, body { margin: 0; }", `${WALK_TOP}<div style="height:200px"></div><div class="map" style="width:600px;height:400px;margin:0 auto">Map</div><div style="height:6000px"></div><div id="s"></div>`, walkTaker("map")),
    "/docs-wheel": walkPage("html, body { margin: 0; } nav { position: fixed; top: 0; left: 0; width: 250px; height: 100vh; overflow-y: auto; } main { margin-left: 260px; }", `<nav><div style="height:12000px">Nav</div></nav><main>${WALK_TOP}<div style="height:2400px"></div>${WALK_BLOCK}<div style="height:18000px"></div><div id="s"></div></main>`),
  }, ["/pre", "/pre-low", "/mid-pre", "/frame", "/map", "/docs-wheel"]);
  for (const [route, kit] of Object.entries(kits)) {
    assert.ok(hasMono(kit), `${route}: the code block's font and its file are in the kit`);
    assert.deepEqual(kit.notes, [], route);
  }
});

// Pages that scroll their content in a large element: app shells whose html
// and body hide what overflows them, with the element filling the window and
// holding a frame as wide as it (/shell-frame), a box at its middle that
// takes the wheel, as a map does (/shell-map), a box 600 pixels wide that
// scrolls with such content in it (/shell-narrow), a block of code across the
// middle 900 pixels down (/shell-pre-low), or an element as wide that scrolls
// 600 pixels high with a frame in it whose document 40 steps never take to
// its end (/shell-nested); one whose element is 100vh high under the body's
// default margins, so the window's content is 916 pixels high and cannot move
// (/margin-frame); one beside a nav 250 pixels wide that scrolls
// (/shell-sidebar); a page under the body's default margins whose element
// beside a nav that does not scroll leaves the window 16 pixels to move
// (/margin-nav); and one whose body scrolls under html that hides what
// overflows it (/body-scroller). Each large element is walked from its top to
// its end by its scrollTop, the largest first, after the window. On Chrome
// 155 0.1.6 walked none of them, and its kits had no file of the code
// block's font and no note.
test("a page that scrolls its content in a large element, as an app shell does, beside a nav or holding a frame, a map, a box that scrolls or a second large element, is walked in each such element to its end, so a code block its script adds further down, in a web font, is in the kit with no note, where it was not walked and the code block's font was missing from the kit, with no note", { skip: noBrowser, timeout: 180_000 }, async (t) => {
  const shell = (inside) => walkPage(WALK_SHELL, `<div style="height:100%;overflow:auto">${inside}</div>`);
  const endless = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;height:200000px"><p>Inside</p></body></html>`;
  const kits = await walkKits(t, {
    "/shell-frame": shell(WALK_FRAMED),
    "/shell-map": walkPage(WALK_SHELL, `<div style="height:100%;overflow:auto">${WALK_TOP}<div style="height:200px"></div><div class="map" style="width:600px;height:400px;margin:0 auto">Map</div><div style="height:6000px"></div><div id="s"></div></div>`, walkTaker("map")),
    "/shell-narrow": walkPage(WALK_SHELL, `<div style="height:100%;overflow:auto">${WALK_TOP}<div style="height:200px"></div><div style="width:600px;height:300px;margin:0 auto;overflow:auto"><div class="editor" style="height:3000px">Editor</div></div><div style="height:6000px"></div><div id="s"></div></div>`, walkTaker("editor")),
    "/shell-pre-low": shell(`${WALK_TOP}<div style="height:900px"></div>${WALK_BLOCK}<div style="height:6000px"></div><div id="s"></div>`),
    "/shell-nested": shell(`<div style="height:300px;overflow:hidden">${WALK_TOP}</div><div style="max-height:600px;overflow:auto">${walkFrame(endless)}<div style="height:1000px"></div></div><div style="height:6000px"></div><div id="s"></div>`),
    "/margin-frame": walkPage("html, body { overflow: hidden; }", `<div style="height:100vh;overflow:auto">${WALK_FRAMED}</div>`),
    "/shell-sidebar": walkPage(WALK_SHELL, `<div style="display:flex;height:100%"><nav style="width:250px;overflow:auto"><div style="height:3000px">Nav</div></nav><div style="flex:1;overflow:auto">${WALK_FRAMED}</div></div>`),
    "/margin-nav": walkPage("", `<div style="display:flex;height:100vh"><nav style="width:250px">Nav</nav><main style="flex:1;overflow:auto">${WALK_TOP}<div style="height:6000px"></div><div id="s"></div></main></div>`),
    "/body-scroller": walkPage("html { overflow: hidden; height: 100%; } body { overflow: auto; height: 100%; margin: 0; }", `${WALK_TOP}<div style="height:6000px"></div><div id="s"></div>`),
  }, ["/shell-frame", "/shell-map", "/shell-narrow", "/shell-pre-low", "/shell-nested", "/margin-frame", "/shell-sidebar", "/margin-nav", "/body-scroller"]);
  for (const [route, kit] of Object.entries(kits)) {
    assert.ok(hasMono(kit), `${route}: the code block's font and its file are in the kit`);
    assert.deepEqual(kit.notes, [], route);
  }
});

// What the walk leaves out: a nav fixed at the left, 250 pixels wide with
// 12,000 inside, that the page scrolls to 1,500 on load as a docs site scrolls
// its active link into view (/docs-scrolled); a box 400 pixels high with
// 12,000 inside at the page's foot, which the page scrolls to 1,500
// (/end-box); an element as large as the one that holds the content, first in
// the document, with 60,000 pixels inside, hidden (/hidden-first) or with its
// overflow hidden (/stage-first); body with overflow-y auto where the window
// takes its overflow, as html leaves both ways visible (/body-window); a
// window whose html hides what overflows it, which a visitor cannot scroll,
// with the mark 6,000 pixels down (/still-mark); and a block of code 600
// pixels wide and 300 high at the foot of a page whose window scrolls
// (/window-pre-end), too small to be walked. Walked, the nav and the box
// would be read once the window is at its end: on Chrome 155, with the rule
// on an element's size taken out of the walk, the kit of /docs-scrolled said
// that the run stopped at its 40th screen, 9,540 pixels down the nav's
// 12,000, though the page was read to its end. 0.1.6, which walked no
// element, gave both the file and no note. Walked, the hidden element or the
// one whose overflow is hidden would take the 40 steps or stop the walk
// before the content is read.
test("the walk leaves out a nav at the side and a box at the page's foot, though the page scrolled them, an element hidden or whose overflow is hidden, body where the window takes its overflow, and a window that hides what overflows it, so a page read to its end gets no note", { skip: noBrowser, timeout: 180_000 }, async (t) => {
  const kits = await walkKits(t, {
    "/docs-scrolled": walkPage("html, body { margin: 0; } nav { position: fixed; top: 0; left: 0; width: 250px; height: 100vh; overflow-y: auto; } main { margin-left: 260px; }", `<nav><div style="height:12000px">Nav</div></nav><main>${WALK_TOP}<div style="height:20000px"></div><div id="s"></div></main>`, `<script>document.querySelector("nav").scrollTop = 1500;</script>`),
    "/end-box": walkPage("html, body { margin: 0; }", `${WALK_TOP}<div style="height:20000px"></div><div id="s"></div><div class="log" style="height:400px;overflow:auto"><div style="height:12000px">Log</div></div><div style="height:250px"></div>`, `<script>document.querySelector(".log").scrollTop = 1500;</script>`),
    "/hidden-first": walkPage(WALK_SHELL, `<div style="position:absolute;inset:0;overflow:auto;visibility:hidden"><div style="height:60000px">Hidden</div></div><div style="height:100%;overflow:auto">${WALK_TOP}<div style="height:6000px"></div><div id="s"></div></div>`),
    "/stage-first": walkPage(WALK_SHELL, `<div style="position:absolute;inset:0;overflow:hidden"><div style="height:60000px">Stage</div></div><div style="position:relative;height:100%;overflow:auto">${WALK_TOP}<div style="height:6000px"></div><div id="s"></div></div>`),
    "/body-window": walkPage("html { height: 100%; } body { overflow-y: auto; height: 100%; margin: 0; }", `${WALK_TOP}<div style="height:6000px"></div><div id="s"></div>`),
    "/still-mark": walkPage("html { overflow: hidden; } html, body { margin: 0; }", `${WALK_TOP}<div style="height:6000px"></div><div id="s"></div>`),
    "/window-pre-end": walkPage("", `${WALK_TOP}<div style="height:6000px"></div><div id="s"></div><div style="height:200px"></div>${WALK_BLOCK.replace("margin:0", "width:600px;margin:0 auto")}<div style="height:300px"></div>`),
  }, ["/docs-scrolled", "/end-box", "/hidden-first", "/stage-first", "/body-window", "/still-mark", "/window-pre-end"]);
  for (const route of ["/docs-scrolled", "/end-box", "/hidden-first", "/stage-first", "/body-window", "/window-pre-end"]) {
    assert.ok(hasMono(kits[route]), `${route}: the code block's font and its file are in the kit`);
    assert.deepEqual(kits[route].notes, [], route);
  }
  assert.ok(!hasMono(kits["/still-mark"]), "/still-mark: the window a visitor cannot scroll is not scrolled to the mark");
  assert.deepEqual(kits["/still-mark"].notes, [], "/still-mark");
});

// The walk starts from the top, brings each element it walks into view, and
// walks the largest first. A page asked for with a fragment that names an
// element at its foot (/end-anchor#end) opens there, with the mark 3,000
// pixels down: on Chrome 155 0.1.6 walked it from its foot, and its kit had no
// file of the code block's font and no note. A panel 600 pixels high that
// scrolls, with the mark at its foot, 3,000 pixels down a page whose window
// scrolls (/window-panel), is out of view once the window is at its end;
// walked there, the mark would never come into view. Two sections side by side
// that scroll, each with 20,000 pixels inside, the one 600 pixels wide first
// in the document and the one 1,000 wide, which holds the mark, second
// (/two-panels): the larger one, 20,400 pixels of fixed heights inside, is
// walked to its end first in 28 steps and the other gets the 12 left of the
// 40, so the note names it with its figures. An app shell whose script scrolls
// its element 3,000 pixels down as the page loads, as one that puts back where
// a visitor was, with the mark 1,500 pixels down (/shell-restored): the
// element too is walked from its top.
test("the walk starts from the top of the page, brings each element it walks into view and walks the largest first, so a page asked for with a fragment near its foot and a panel further up the page give their code blocks, and a walk cut at its 40th step names the element it ended in, where the walk went down from the fragment", { skip: noBrowser, timeout: 180_000 }, async (t) => {
  const kits = await walkKits(t, {
    "/end-anchor": walkPage("html, body { margin: 0; }", `${WALK_TOP}<div style="height:3000px"></div><div id="s"></div><div style="height:6000px"></div><p id="end">The end</p><div style="height:300px"></div>`),
    "/window-panel": walkPage("html, body { margin: 0; }", `${WALK_TOP}<div style="height:3000px"></div><div style="height:600px;overflow:auto"><div style="height:5000px">Panel</div><div id="s"></div></div><div style="height:3000px"></div>`),
    "/two-panels": walkPage(WALK_SHELL, `<div style="display:flex;height:100%"><section id="small" style="width:600px;height:100%;overflow:auto"><div style="height:20000px">Small</div></section><section id="big" style="flex:1;height:100%;overflow:auto"><div style="height:300px;overflow:hidden">${WALK_TOP}</div><div style="height:20000px"></div><div style="height:100px;overflow:hidden"><div id="s"></div></div></section></div>`),
    "/shell-restored": walkPage(WALK_SHELL, `<div id="app" style="height:100%;overflow:auto">${WALK_TOP}<div style="height:1500px"></div><div id="s"></div><div style="height:6000px"></div></div>`, `<script>document.getElementById("app").scrollTop = 3000;</script>`),
  }, ["/end-anchor#end", "/window-panel", "/two-panels", "/shell-restored"]);
  for (const route of ["/end-anchor#end", "/window-panel", "/shell-restored"]) {
    assert.ok(hasMono(kits[route]), `${route}: the code block's font and its file are in the kit`);
    assert.deepEqual(kits[route].notes, [], route);
  }
  assert.ok(hasMono(kits["/two-panels"]), "/two-panels: the larger section walked first");
  assert.deepEqual(kits["/two-panels"].notes, ["The run scrolls at most 40 screens, of the page and of the elements that scroll inside it, which took it 9,540 of the 20,000 pixels of the element section#small down: fonts used only further down in it may be missing from the kit."]);
});

// A page of fixed heights, 6,200 pixels in all, whose script hides the
// overflow of what scrolls it once a mark 2,200 pixels down comes into view:
// its body, which the window takes (/window-lock), or the element of an app
// shell (/shell-lock), at the second step. The walk ends where it stopped,
// with that one's figures, the element named by its id. On Chrome 155 0.1.6
// said nothing of either.
test("a page whose script stops its scrolling on the way down, in its window or in the element it scrolls in, gets a note that says how far down that one was read, the element named, where the kit said nothing", { skip: noBrowser, timeout: 120_000 }, async (t) => {
  const locked = `<div style="height:300px;overflow:hidden">${WALK_TOP}</div><div style="height:1900px"></div><div id="lock"></div><div style="height:4000px"></div><div id="s"></div>`;
  const lock = (target) => `<script>new IntersectionObserver((entries, observer) => { if (!entries.some((entry) => entry.isIntersecting)) return; observer.disconnect(); ${target}.style.overflow = "hidden"; }).observe(document.getElementById("lock"));</script>`;
  const kits = await walkKits(t, {
    "/window-lock": walkPage("html, body { margin: 0; }", locked, lock("document.body")),
    "/shell-lock": walkPage(WALK_SHELL, `<div id="app" style="height:100%;overflow:auto">${locked}</div>`, lock('document.getElementById("app")')),
  }, ["/window-lock", "/shell-lock"]);
  assert.deepEqual(kits["/window-lock"].notes, ["The page stopped scrolling before its end (read down to 2,340 of 6,200 pixels), as when its script stops it on the way down: fonts used only further down may be missing from the kit."]);
  assert.deepEqual(kits["/shell-lock"].notes, ["The element div#app, which scrolls inside the page, stopped moving before its end (read down to 2,340 of its 6,200 pixels), as when the page's script stops it on the way down: fonts used only further down in it may be missing from the kit."]);
});

// As the libraries for smooth scrolling do: the wheel gives a script where the
// page is to go, and each frame the script takes it a little of the way there.
test("a page whose script eases its scrolling is read once it stands at its top again, and not on its way there: its heading is in the font it has at the top, where it was in the one it takes further down", { skip: noBrowser, timeout: 120_000 }, async (t) => {
  const eased = `<script>
    let at = 0;
    let to = 0;
    addEventListener("wheel", (event) => {
      event.preventDefault();
      to = Math.max(0, Math.min(document.documentElement.scrollHeight - innerHeight, to + event.deltaY));
    }, { passive: false });
    (function step() {
      if (Math.abs(to - at) > 0.5) scrollTo(0, (at += (to - at) * 0.06));
      requestAnimationFrame(step);
    })();
    addEventListener("scroll", () => document.body.classList.toggle("down", scrollY > 50));
  </script>`;
  const { server, origin } = await serve({ "/": { body: `<!doctype html><html><head><meta charset="utf-8"><title>Eased</title>${PLAIN_RULES}<style>body{margin:0;height:18000px}h1{position:fixed;top:0}.down h1{font-family:"Courier New",monospace}</style></head><body><h1>Eased</h1><p>A page that goes its own way.</p>${eased}</body></html>` } });
  t.after(() => server.close());
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "easyfontkit-eased-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const { kit } = await makeFontKit(`${origin}/`, { dir: path.join(parent, "kit") });
  assert.equal(kit.roles.heading.stack, "Arial, sans-serif");
  assert.deepEqual(kit.notes, []);
});
