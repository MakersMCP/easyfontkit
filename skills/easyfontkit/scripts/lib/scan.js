"use strict";

// What a page draws its text with. The page is opened with the network
// recorded, so the font files it loads are kept as the browser received
// them, up to what a run reads of them (record), with no second download.
// Chrome then says which face it really drew headings, body text, buttons
// and code with: the font it picked from the CSS font stack, not the stack
// itself. The @font-face rules are read too, to tie a CSS family to its
// files when a file hides its own names.

const crypto = require("crypto");
const { navigate, currentAddress, triedSoFar, handedOut, proxyFailure, GUARD_WORLD, TRIED_KEPT, CLOSED_UNDER } = require("./chrome");
const { describeFont } = require("./sfnt");
const { timeLeft, sleep } = require("./time");
const { line, told } = require("./signed");
const { longHost } = require("./readurl");
const { FONT_BYTES, FILE_BYTES, CSS_BYTES, UNREAD, inMB } = require("./limits");

// What a run finds is put in order by what it is, never by when the browser
// told of it: two runs of one page hear of the same things in another
// order. Text goes by its code units, the same on every machine.
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
// Two lists of text, as two requests' chains of addresses, item by item,
// and the shorter first when it begins the longer: the order of the lists
// written out with a character between the items that no item holds and
// that stands before every one they do hold.
const byTexts = (a, b) => {
  for (let at = 0; at < a.length && at < b.length; at++) {
    const order = byText(a[at], b[at]);
    if (order) return order;
  }
  return a.length - b.length;
};

// The second selector of a role is tried only when the first finds no text:
// a page built from divs has no p, and a heading can be a styled div.
// Chrome counts the text of an element and of its children's children, so
// the inner elements of headings and buttons are asked too: a button's
// label often sits three levels down.
const BUTTONS = "button, [role=button], input[type=submit], input[type=button], a[class*=button i], a[class*=btn i]";
const ROLES = [
  ["heading", ["h1, h2, h3, h1 *, h2 *, h3 *", "h4, [role=heading], [class*=headline i], [class*=heading i], [class*=title i]"]],
  ["body", ["p, li, dd, blockquote, td", "span, div, a"]],
  ["button", [`${BUTTONS}, ${BUTTONS.split(", ").filter((selector) => !selector.startsWith("input")).map((selector) => `${selector} *`).join(", ")}`]],
  ["code", ["pre, code, kbd, samp"]],
];
const NODES_WITH_TEXT = 24;
const NODES_TRIED = 80;

// A bot check served instead of the page (a CAPTCHA, "Just a moment…").
const CHALLENGE_TITLE = /human verification|just a moment|attention required|access denied|verify you are human|are you a robot|security check|checking your browser|pardon our interruption|ddos-guard|one more step|request blocked|captcha/i;

const sizeText = (bytes) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : inMB(bytes));

// A font the page gives as a data: address is known by a key, a digest of
// the whole address, wherever it comes up: in the browser's request for it,
// in its report of the faces it loaded and in a style sheet's text. The
// address itself, which can be megabytes long, is not kept. The notes name
// such a font by its media type and its size (dataLabel).
const dataKey = (url) => `data:sha1,${crypto.createHash("sha1").update(String(url)).digest("hex")}`;
// A print of a data: address: its length and its first and last 64
// characters, each character that could end the address in a src written
// as _. The rules read from the page's CSS object model give a data:
// address by its print (cssomRules), as a page served over plain http has
// no digest to make of one. record() keeps the print of each font the
// browser asked for, so such a rule is tied to its font by it. It runs in
// the page as well, as it is written.
const dataPrint = (url) => `data:easyfontkit,${url.length},${[url.slice(0, 64), url.slice(-64)].map((part) => part.replace(/[^\w+/=;:,.%-]/g, "_")).join(",")}`;
function dataLabel(url, bytes) {
  const type = (/^data:([^,;]{0,80})/i.exec(url) || [])[1] || "";
  return `a font the page gave as a data: address (${/^[\w.+-]+\/[\w.+-]+$/.test(type) ? `${type.toLowerCase()}, ` : ""}${sizeText(bytes)})`;
}
// A font the page made as a blob: address (URL.createObjectURL over bytes a
// script fetched, unpacked or built) is known by the origin the address
// names and the digest of its bytes, or, for one whose bytes were not read,
// their number (blobKey), and the notes name it by its label (blobLabel).
// The address itself holds an id the browser draws anew in every run: kept
// as it was, it made the file's address in fonts.json, which of two such
// files of one weight got the plain name in files/, and the order of the
// files differ from run to run in Chrome 155, and the file was said to be
// served from a data URL. A blob: address of which nothing was read is
// known by its origin alone.
const blobOrigin = (url) => {
  try {
    return new URL(url).origin;
  } catch {
    return "null";
  }
};
const blobKey = (url, { sha = "", bytes } = {}) => `blob:${blobOrigin(url)}/${sha ? `sha1,${sha}` : bytes === undefined ? "" : `bytes,${bytes}`}`;
const blobLabel = (bytes) => `a font the page made as a blob: address (${sizeText(bytes)})`;
// How many bytes a data: address decodes to, at most, before it is decoded.
function dataBytes(url) {
  const comma = url.indexOf(",");
  if (comma === -1) return 0;
  const length = url.length - comma - 1;
  return /;base64$/i.test(url.slice(0, comma)) ? Math.ceil((length * 3) / 4) : length;
}

// Every request's addresses, redirects included, and each font file's body
// as soon as it has arrived: read later, a long page's pictures can push it
// out of the browser's buffer. Bodies are kept up to `most` bytes in all: a
// file whose body would take them past it, with those still coming, is not
// fetched, or is let go of as it comes, and is marked left, and one larger
// than `one` is not fetched and is marked big. A body the browser no longer
// holds when it is asked for is marked dropped: the browser lets go of the
// oldest it keeps once what a page loaded passes its buffer, which font
// files that come at the same moment can do before they are asked for. A
// font the page gives as a data: address is decoded once, as the browser
// asks for it, within the same `most` and `one` (inline).
function record(cdp, most = FONT_BYTES, one = FILE_BYTES) {
  const addresses = new Map();
  const fonts = new Map();
  const faces = [];
  const sheets = new Map();
  cdp.on("Network.requestWillBeSent", ({ requestId, request }) => {
    if (request && !String(request.url).startsWith("data:")) addresses.set(requestId, [...(addresses.get(requestId) || []), request.url]);
  });
  cdp.on("Network.responseReceived", ({ requestId, type, response }) => {
    if (type !== "Font" || !response || String(response.url).startsWith("data:")) return;
    fonts.set(requestId, { urls: [...new Set([...(addresses.get(requestId) || []), response.url])], status: response.status, body: null, size: 0 });
  });
  // How large each font file's body is as it comes, unpacked.
  cdp.on("Network.dataReceived", ({ requestId, dataLength = 0 }) => {
    const font = fonts.get(requestId);
    if (font) font.size += dataLength;
  });
  // The bytes of the bodies kept, and of those fetched and not come yet, as
  // large as each has come, or as what came over the network for it when
  // the browser told less. A file that takes them past `most` is not
  // fetched.
  let kept = 0;
  let coming = 0;
  cdp.on("Network.loadingFinished", ({ requestId, encodedDataLength = 0 }) => {
    const font = fonts.get(requestId);
    if (!font) return;
    font.finished = true;
    const size = Math.max(font.size, encodedDataLength);
    if (size > one) {
      font.left = "big";
      return;
    }
    if (kept + coming + size > most) {
      font.left = "budget";
      return;
    }
    coming += size;
    font.body = cdp
      .send("Network.getResponseBody", { requestId })
      .then(({ body, base64Encoded }) => {
        const bytes = Buffer.byteLength(body, base64Encoded ? "base64" : "utf8");
        if (kept + bytes > most) {
          font.left = "budget";
          return null;
        }
        kept += bytes;
        return Buffer.from(body, base64Encoded ? "base64" : "utf8");
      })
      .catch((err) => {
        // The browser's answer, not a call that got none or a tab that has
        // gone, which end the run. A file the server answered with an error
        // is noted with that error (readFiles).
        if (!err.timedOut && !err.closed && !err.crashed && font.status < 400) font.left = "dropped";
        return null;
      })
      .finally(() => (coming -= size));
  });
  // The fonts the page gives as data: addresses that the browser asked for,
  // by their keys: { label, body } each, or what kept it from being read
  // (left). One the browser never asked for, as a fallback after a font it
  // took, is not among them, as a file it never asked for is not.
  const inline = new Map();
  const inlineFont = (url) => {
    const key = dataKey(url);
    if (inline.has(key)) return key;
    const bytes = dataBytes(url);
    const font = { label: dataLabel(url, bytes), body: null, left: "", print: dataPrint(url) };
    inline.set(key, font);
    if (bytes > one) font.left = "big";
    else if (kept + coming + bytes > most) font.left = "budget";
    else {
      font.body = decodeDataUrl(url);
      if (font.body) {
        kept += font.body.length;
        font.label = dataLabel(url, font.body.length);
      }
    }
    return key;
  };
  cdp.on("Network.requestWillBeSent", ({ type, request }) => {
    if (type === "Font" && request && String(request.url).startsWith("data:")) inlineFont(request.url);
  });
  // The address of every font file the browser asked for, redirects
  // included, also of one whose answer has not come: one that is not among
  // the files read did not load while the page was read.
  const asked = new Set();
  const fontsAsked = new Map();
  cdp.on("Network.requestWillBeSent", ({ requestId, type, request }) => {
    if (type !== "Font" || !request || String(request.url).startsWith("data:")) return;
    asked.add(request.url);
    fontsAsked.set(requestId, [...(fontsAsked.get(requestId) || []), request.url]);
  });
  // The font files the browser refused to load, by the address the page
  // asked for, with why: one from another site whose server does not let
  // this page use it (CORS), or one the page's own Content-Security-Policy
  // keeps out. The browser refuses them again on every visit, so another
  // run does not get them either.
  const refused = new Map();
  cdp.on("Network.loadingFailed", ({ requestId, type, corsErrorStatus, blockedReason }) => {
    const [url] = addresses.get(requestId) || [];
    if (type !== "Font" || !url) return;
    const why = corsErrorStatus && corsErrorStatus.corsError ? `CORS error: ${corsErrorStatus.corsError}` : blockedReason ? `blocked: ${blockedReason}` : "";
    if (why) refused.set(requestId, { url, why, reason: `the browser refused it (${why})` });
  });
  // The status of each request's last answer as the network got it, also
  // of one the browser then refused: a server's error page often comes
  // without the header CORS asks for, and then the error is what kept the
  // file out, an answer another run may not get. Chrome can say this after
  // it has said the request failed.
  const statuses = new Map();
  cdp.on("Network.responseReceivedExtraInfo", ({ requestId, statusCode }) => {
    if (statusCode) statuses.set(requestId, statusCode);
  });
  // The faces the browser loaded, one given as a data: address by its key.
  cdp.on("CSS.fontsUpdated", ({ font }) => font && faces.push(String(font.src || "").startsWith("data:") ? { ...font, src: inlineFont(font.src) } : font));
  // The page's own style sheets. A page asked for once more (navigate in
  // chrome.js) can show the browser's error page first, whose own sheets
  // stay told, as nothing takes a sheet out: three, of 2,716, 8,895 and
  // 25,824 bytes, at chrome-error://chromewebdata/ in Chrome 155, whose text
  // cannot be read. They are not kept, so they take no place in the order
  // the sheets are read in and none of what a run reads of them.
  cdp.on("CSS.styleSheetAdded", ({ header }) => header && header.origin === "regular" && !String(header.sourceURL).startsWith("chrome-error:") && sheets.set(header.styleSheetId, header));
  // The tab's own page as the server answered it: the last response its
  // main frame got, after any redirects, so a script that moves the page on
  // counts too. The frames inside a page get documents of their own, and a
  // blob: address a page made for itself is no answer of a server's and has
  // no host to name the kit by.
  const page = { frame: "", status: 0, url: "", shown: "", first: "", requested: "", failed: null, loader: "" };
  cdp.on("Network.responseReceived", ({ frameId, type, response }) => {
    if (type === "Document" && response && page.frame && frameId === page.frame && /^https?:/i.test(response.url)) Object.assign(page, { status: response.status, url: response.url });
  });
  // The address the tab's own page was first asked from, as Chrome writes
  // it, and the one it was last asked from, each redirect's included, so a
  // redirect to an address that cannot be opened or does not answer is
  // named. Chrome writes some characters otherwise than Node does, like a |
  // in a path, so whether the page moved on is told against first.
  cdp.on("Network.requestWillBeSent", ({ frameId, type, request }) => {
    if (type !== "Document" || !request || !page.frame || frameId !== page.frame) return;
    page.first = page.first || request.url;
    page.requested = request.url;
  });
  // A page that moves itself on, by a script or a meta refresh, to an
  // address that cannot be opened at all, like a host that does not resolve
  // or a closed port, gets no response: the tab shows the browser's own
  // error page for that address instead (failed), until a page that loads
  // takes its place. The reason is the first one its load gave: the browser
  // tries the address again a second later and then drops that try as
  // canceled, which says nothing.
  const errors = new Map();
  cdp.on("Network.loadingFailed", ({ requestId, type, errorText, canceled }) => {
    if (type === "Document" && !canceled && errorText && !errors.has(requestId)) errors.set(requestId, errorText);
  });
  // The last web address the tab showed goes with it: a response alone says
  // less, as one that was a download, which the browser refuses, leaves the
  // tab where it was. The document the tab shows (loader) is the one whose
  // requests carry its loaderId, as every style sheet's did in Chrome 155.
  cdp.on("Page.frameNavigated", ({ frame }) => {
    if (!frame || !page.frame || frame.id !== page.frame) return;
    page.failed = frame.unreachableUrl ? { url: frame.unreachableUrl, error: errors.get(frame.loaderId) || "" } : null;
    if (/^https?:/i.test(frame.url)) page.shown = frame.url;
    page.loader = String(frame.loaderId || "");
  });
  // The style sheets the tab's own page has asked for and not got yet: the
  // browser draws nothing of a page until those in its head have come. They
  // are the requests of the page's own frame that the browser gives the type
  // Stylesheet, whatever link, @import or script asked for them. Each by the
  // address it was last asked from, after any redirects, and of each the
  // document that asked for it (askedBy, its loaderId), the status of its
  // answer (answered), and how the browser said it would hold up the drawing
  // of the page (blocking, its renderBlockingBehavior, "" where the browser
  // does not say).
  const due = new Map();
  const sheetsAsked = new Map();
  const askedBy = new Map();
  const answered = new Map();
  const blocking = new Map();
  cdp.on("Network.requestWillBeSent", ({ requestId, frameId, loaderId, type, request, renderBlockingBehavior }) => {
    if (type !== "Stylesheet" || !request || !page.frame || frameId !== page.frame) return;
    due.set(requestId, request.url);
    sheetsAsked.set(requestId, request.url);
    askedBy.set(requestId, String(loaderId || ""));
    if (!blocking.has(requestId)) blocking.set(requestId, String(renderBlockingBehavior || ""));
  });
  cdp.on("Network.responseReceived", ({ requestId, response }) => {
    if (askedBy.has(requestId) && response) answered.set(requestId, response.status);
  });
  const arrived = ({ requestId }) => due.delete(requestId);
  // The style sheets that loaded, under every address each was asked from,
  // redirects included, and the document that asked for it. Each with a
  // count of the sheets that loaded or failed up to it (told), so that a
  // sheet the page lost and then loaded again is known to have come after
  // it was lost.
  let told = 0;
  const loaded = new Map();
  cdp.on("Network.loadingFinished", ({ requestId }) => {
    if (due.has(requestId)) {
      told++;
      for (const address of new Set([...(addresses.get(requestId) || []), due.get(requestId)])) loaded.set(`${askedBy.get(requestId)}\u0000${address}`, told);
    }
    arrived({ requestId });
  });
  // Those that failed to load, which the page is then drawn without: {
  // sheet, error }, with the reason the browser blocked one for (blocked),
  // as for one the page's own Content-Security-Policy keeps out, which came
  // with no error text in Chrome 155, the CORS error of one that CORS
  // refused (cors), which came as net::ERR_FAILED with no blocked reason in
  // Chrome 155, and the count of the sheets that loaded or failed up to it
  // (at, as for loaded). Not one the browser called off (canceled), as one of
  // a page the tab moved on from, or one answered with an error status, which
  // Chrome 155 called off as its answer came, except one of another origin
  // answered with an HTML page, which ORB blocked (net::ERR_BLOCKED_BY_ORB,
  // not called off) and which its status keeps out (see lostSheets). A page
  // that takes a sheet's link out does not call its request off: in Chrome
  // 155 one taken out while its server held it failed with
  // net::ERR_CONNECTION_CLOSED, not called off, once the server ended it.
  // Which of them count: see lostSheets.
  const lost = [];
  cdp.on("Network.loadingFailed", ({ requestId, errorText, canceled, blockedReason, corsErrorStatus }) => {
    const cors = corsErrorStatus && corsErrorStatus.corsError ? String(corsErrorStatus.corsError) : "";
    if (due.has(requestId) && !canceled) lost.push({ sheet: due.get(requestId), error: String(errorText || ""), blocked: String(blockedReason || ""), cors, requestId, loader: askedBy.get(requestId) || "", at: ++told });
    arrived({ requestId });
  });
  // The scripts of the tab's own page, and the data its scripts asked for
  // (the requests of its own frame the browser gives the types Script, Fetch
  // and XHR), that the browser lost with one of the errors a connection
  // closed under it gives (CLOSED_UNDER), and not called off: what such a
  // script builds is not on the page as it is read, as headings and text and
  // the fonts loaded for them. On Chrome 155 a page whose script's
  // connection was closed so was read with its one paragraph and no heading.
  // Each by the address it was last asked from, its kind ("script" or
  // "data"), the document that asked for it (loader) and a count of those
  // that loaded or were lost up to it (at), with those that loaded under the
  // same count (fetched), so one the same document loaded again after it
  // was lost is known. Only those five errors are kept: one lost with
  // another error, as from a server that sends no answer, or kept out by a
  // policy, as the page's Content-Security-Policy, which gives no such
  // error, can be what every visitor's browser gets. See lostScripts.
  const scripts = new Map();
  const fetched = new Map();
  const scriptsLost = [];
  let counted = 0;
  cdp.on("Network.requestWillBeSent", ({ requestId, frameId, loaderId, type, request }) => {
    if (!["Script", "Fetch", "XHR"].includes(type) || !request || !page.frame || frameId !== page.frame) return;
    scripts.set(requestId, { url: String(request.url), kind: type === "Script" ? "script" : "data", loader: String(loaderId || "") });
  });
  cdp.on("Network.loadingFinished", ({ requestId }) => {
    const one = scripts.get(requestId);
    if (!one) return;
    scripts.delete(requestId);
    fetched.set(`${one.loader}\u0000${one.url}`, ++counted);
  });
  cdp.on("Network.loadingFailed", ({ requestId, errorText, canceled }) => {
    const one = scripts.get(requestId);
    if (!one) return;
    scripts.delete(requestId);
    if (!canceled && CLOSED_UNDER.has(String(errorText || ""))) scriptsLost.push({ ...one, error: String(errorText), at: ++counted });
  });
  // The addresses that are not web addresses, as mailto:, that the page or
  // a frame of it tried to open, as the browser tells them: a move a script,
  // a refresh, a form or a link asked for (asked), which the guard each
  // document gets cancels, one the browser began to go to (started), as the
  // first address of a frame or one a frame's page redirected to, and a
  // window the page asked for (window), which the browser does not open
  // without a click. A frame of another site tells of its own, and of its
  // frames' redirects, on a session of its own (openPage). A frame at such
  // an address tells of it twice, and a page can try one any number of
  // times, so each address is kept once with each way it went, up to 50
  // addresses, and triedMore says there were more. The 50 kept are the least
  // by their text, not the first told: several sessions tell of them, in an
  // order a busy machine can change. One told past 50 is let go, or takes
  // the place of the greatest kept, which goes with every way it went.
  const tried = [];
  const triedAt = new Set();
  const ways = new Set();
  let triedMore = false;
  const keep = (how) => ({ url }) => {
    if (!handedOut(url)) return;
    const address = String(url).slice(0, TRIED_KEPT);
    if (!triedAt.has(address)) {
      if (triedAt.size >= 50) {
        triedMore = true;
        const greatest = [...triedAt].reduce((most, one) => (one > most ? one : most));
        if (address > greatest) return;
        triedAt.delete(greatest);
        for (let at = tried.length - 1; at >= 0; at--) {
          if (tried[at].url === greatest) ways.delete(`${tried.splice(at, 1)[0].how}\u0000${greatest}`);
        }
      }
      triedAt.add(address);
    }
    if (ways.has(`${how}\u0000${address}`)) return;
    ways.add(`${how}\u0000${address}`);
    tried.push({ url: address, how });
  };
  const listen = (session) => {
    session.on("Page.frameScheduledNavigation", keep("asked"));
    session.on("Page.frameRequestedNavigation", keep("asked"));
    session.on("Page.frameStartedNavigating", keep("started"));
    session.on("Page.windowOpen", keep("window"));
    session.on("Network.requestWillBeSent", ({ type, request, redirectResponse }) => {
      if (type === "Document" && redirectResponse && request) keep("started")(request);
    });
  };
  listen(cdp);
  if (cdp.onFrame) cdp.onFrame(listen);
  return {
    fonts,
    inline,
    asked,
    fontsAsked,
    refused,
    statuses,
    faces,
    sheets,
    page,
    due,
    sheetsAsked,
    askedBy,
    answered,
    blocking,
    loaded,
    lost,
    scriptsLost,
    fetched,
    tried,
    get triedMore() {
      return triedMore;
    },
  };
}

// The style sheets of the page the tab shows that did not load while it
// was read: those lost (record's lost) and those still on their way when
// the read ended (record's due), which have no error, { sheet, error } each,
// with blocked where the browser blocked one, by address as text, then by
// error and by blocked reason, whatever order the browser told of them in.
// Every sheet of the page's own document counts, whatever link, @import or
// script asked for it, and whether or not the page applies it on screen:
// which lost sheets a page would have drawn with cannot be told for every
// page, a page seldom loses one, and a kit is not made in silence from a
// page that lost one it needed. Not one answered with a status of 400 or
// more, nor one the browser kept out by a policy of the page or of the
// sheet's server (POLICY: the reasons csp, mixed-content and content-type,
// and those of a COEP or CORP rule), nor one CORS refused (record's cors)
// or ORB blocked (net::ERR_BLOCKED_BY_ORB, with no blocked reason): every
// visitor gets that answer or that block, so the page read without it is
// the page they see. A sheet of another origin served as text/plain with
// nosniff, or with the body {"a":1} as application/json, came as one ORB
// blocked in Chrome 155, not with the reason content-type. Nor one the page
// gave at a data: or blob: address, which no network carries, so that every
// visitor's browser fails it too: Chrome 155 failed a data: sheet that was
// no valid address with net::ERR_INVALID_URL and one at a blob: address the
// page had let go with net::ERR_FILE_NOT_FOUND, an address with an id the
// browser draws anew in every run. Nor one of a document the tab has moved
// on from, as by a script or a refresh: the page read is the one the tab
// shows. Nor one lost at an address the same document loaded later: a page
// that loads it again has it.
//
// A sheet at an address the run's rule does not take, which the kit's proxy
// kept from the browser (unreached, see notReached), is among them, with why
// (outside), as only a run of the kit's does not get it, but for one the
// page's own policy kept the browser from asking for at all (UNASKED).
const POLICY = /^(?:csp|mixed-content|content-type|coep-.*|corp-.*)$/;
const keptOut = (one) => POLICY.test(one.blocked) || Boolean(one.cors) || one.error === "net::ERR_BLOCKED_BY_ORB";
const UNASKED = /^(?:csp|mixed-content)$/;
function lostSheets(recorded, unreached = new Map()) {
  const { page, answered, statuses, askedBy = new Map(), loaded = new Map() } = recorded;
  const status = (requestId) => answered.get(requestId) || statuses.get(requestId) || 0;
  const coming = [...recorded.due].map(([requestId, sheet]) => ({ sheet, error: "", blocked: "", requestId, loader: askedBy.get(requestId) || "", at: Infinity }));
  const unasked = new Set(recorded.lost.filter((one) => UNASKED.test(one.blocked)).map((one) => one.requestId));
  const outside = [...(recorded.sheetsAsked || [])].filter(([requestId, sheet]) => unreached.has(sheet) && !unasked.has(requestId)).map(([requestId, sheet]) => ({ sheet, loader: askedBy.get(requestId) || "" }));
  const shown = (one) => !page.loader || one.loader === page.loader;
  return [
    ...outside.filter(shown).map(({ sheet }) => ({ sheet, error: "", outside: unreached.get(sheet) })),
    ...[...recorded.lost, ...coming]
      .filter((one) => /^https?:/i.test(one.sheet) && !unreached.has(one.sheet) && status(one.requestId) < 400 && !keptOut(one) && shown(one) && !((loaded.get(`${one.loader}\u0000${one.sheet}`) || 0) > one.at))
      .map(({ sheet, error, blocked }) => (blocked ? { sheet, error, blocked } : { sheet, error })),
  ].sort((a, b) => byText(a.sheet, b.sheet) || byText(a.error, b.error) || byText(a.blocked || "", b.blocked || ""));
}

// The font files and the style sheets the page asked for at an address the
// run's rule does not take (rule.js), by the address each was last asked
// from, with why, as said after "it": the kit's proxy kept them from the
// browser, which tells such a file as one its server refused (HTTP 403), or
// as one whose tunnel failed. Each name was looked up as the proxy judged
// it, so none is looked up again here.
async function notReached(rule, { fontsAsked = new Map(), sheetsAsked = new Map() }) {
  const kept = new Map();
  if (!rule) return kept;
  const last = new Set([...[...fontsAsked.values()].map((urls) => urls[urls.length - 1]), ...sheetsAsked.values()]);
  const judged = [...last].filter((url) => /^https?:/i.test(url)).map(async (url) => {
    const why = await rule.judge(url);
    if (why) kept.set(url, why);
  });
  await Promise.all(judged);
  return kept;
}

// The scripts of the page the tab shows, and the data its scripts asked
// for, that the browser lost as their connections were closed under it
// (record's scriptsLost): { url, kind, error } each, by address as text,
// then by error and kind, whatever order the browser told of them in. Only
// web addresses, as no network carries a data: or blob: one, and not one of
// a document the tab has moved on from, nor one lost at an address the same
// document loaded later, as a page that asks again has it.
function lostScripts(recorded) {
  const { page, scriptsLost = [], fetched = new Map() } = recorded;
  return scriptsLost
    .filter((one) => /^https?:/i.test(one.url) && (!page.loader || one.loader === page.loader) && !((fetched.get(`${one.loader}\u0000${one.url}`) || 0) > one.at))
    .map(({ url, kind, error }) => ({ url, kind, error }))
    .sort((a, b) => byText(a.url, b.url) || byText(a.error, b.error) || byText(a.kind, b.kind));
}

// The style sheet whose loss makes no kit, { sheet, error }, or null: of the
// sheets the page lost (lostSheets), one lost with one of the errors a
// connection closed under it gives (CLOSED_UNDER in chrome.js), as when an
// address of the machine changes in two steps and the second comes after
// the page, the least such address by text, then the least error. Read
// without it, the page may not draw the fonts it asks for, so no kit is
// made, and the run says to try again. Every sheet of the page counts, one
// it does not apply on screen too (lostSheets). A bot check served in the
// page's place (challenge, its title) is said as that whatever sheet it
// lost, as 0.1.6 said it.
function closedSheet(lost, challenge = "") {
  if (challenge) return null;
  const closed = lost.filter(({ error }) => CLOSED_UNDER.has(error)).sort((a, b) => byText(a.sheet, b.sheet) || byText(a.error, b.error))[0];
  return closed ? { sheet: closed.sheet, error: closed.error } : null;
}

// The style sheet a page that did not draw is named by: of those it asked
// for and has not got, the least address by text, not the first the
// browser told of, of those that hold up its drawing (Blocking) if there are
// any. A print sheet or a preload does not, and Chrome 155 asked for a
// sheet that does before a print sheet linked ahead of it.
const waitedFor = (recorded) => {
  const due = [...recorded.due].map(([requestId, sheet]) => ({ sheet, blocking: (recorded.blocking && recorded.blocking.get(requestId)) || "" }));
  const holding = due.filter(({ blocking }) => blocking === "Blocking");
  return (holding.length ? holding : due).map(({ sheet }) => sheet).sort(byText)[0] || "";
};

async function evaluate(cdp, expression, timeoutMs = 10_000, contextId = 0) {
  const { result = {} } = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, ...(contextId ? { contextId } : {}) }, timeoutMs).catch(() => ({}));
  return result.value;
}

// The id of a world of easyfontkit's own in the page the tab shows now, the
// one the guard runs in (see chrome.js), or 0 when there is none to be had,
// as between two documents. The page's own scripts cannot reach it: what
// runs there has JavaScript's own String, Object and Array, which a page
// can replace in its own world, so a read that keeps only so much of what
// the page holds, as of its rules or of a node's text, keeps to that there.
async function ownWorld(cdp, frameId) {
  const { executionContextId = 0 } = await cdp.send("Page.createIsolatedWorld", { frameId, worldName: GUARD_WORLD }, 10_000).catch(() => ({}));
  return executionContextId;
}

// What an expression gives in easyfontkit's own world in the page of the
// tab's own frame, or nothing when it has none: a page can give its
// document a getter of its own, or replace a built-in such as
// Array.prototype.map, only in its own world.
async function ownEvaluate(cdp, frameId, expression) {
  const world = await ownWorld(cdp, frameId);
  return world ? evaluate(cdp, expression, 10_000, world) : undefined;
}

const fontsReady = (cdp) => evaluate(cdp, "Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 5000))]).then(() => true)");

async function metrics(cdp) {
  const m = await cdp.send("Page.getLayoutMetrics");
  const viewport = m.cssLayoutViewport || m.layoutViewport || {};
  const visual = m.cssVisualViewport || m.visualViewport || {};
  const content = m.cssContentSize || m.contentSize || {};
  return {
    width: Math.max(1, Math.floor(viewport.clientWidth || 0)),
    viewportHeight: Math.max(1, Math.floor(viewport.clientHeight || 0)),
    scrollY: Math.max(0, Math.floor(visual.pageY || 0)),
    height: Math.max(1, Math.ceil(content.height || 0)),
  };
}

// A step of the scroll is taken once the page has drawn: one that a page
// has not taken in this long, it does not take, as with a page that waits
// for a style sheet that never comes, or one whose scripts hold it.
const WHEEL_WAIT = 10_000;
const wheel = (cdp, x, y, deltaY) => cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY }, WHEEL_WAIT);

// The most screens the walk scrolls a page down.
const SCREENS = 40;

// Whether the wheel can move the page the tab shows: its scrolling element
// is higher than the window, and the overflow the window takes, that of
// html, or that of body where html leaves both ways visible, neither hides
// nor clips what is below. Read in easyfontkit's own world.
const CAN_SCROLL = `(() => {
  const root = document.scrollingElement;
  if (!root || root.scrollHeight <= innerHeight) return false;
  const html = getComputedStyle(document.documentElement);
  const body = document.body && getComputedStyle(document.body);
  const taken = body && html.overflowX === "visible" && html.overflowY === "visible" ? body : html;
  return !/^(hidden|clip)$/.test(taken.overflowY);
})()`;

// The window to its top, as the walk starts, with no element walked yet;
// a step of the window down where the wheel did not make one; and each
// element walked, then the window, back to its top once the walk is done:
// in easyfontkit's own world, where the page's scripts do not reach. The
// behavior "instant" makes a step whole at once where the page asks for
// smooth scrolling, so the wait after it sees where it went.
const WALK_START = `(() => {
  globalThis.easyfontkitWalked = [];
  scrollTo({ top: 0, behavior: "instant" });
  return true;
})()`;
const WINDOW_BY = (step) => `(() => {
  scrollBy({ top: ${Number(step)}, behavior: "instant" });
  return true;
})()`;
const WALK_BACK = `(() => {
  for (const node of globalThis.easyfontkitWalked || []) if (node.isConnected) node.scrollTo({ top: 0, behavior: "instant" });
  scrollTo({ top: 0, behavior: "instant" });
  return true;
})()`;

// The next element the walk scrolls, of the elements of the document and of
// its open shadow roots that a visitor can scroll and that are large: its
// overflow-y lets it scroll (auto, scroll or overlay), its content is more
// than 2 pixels higher than its box, it is drawn (its visibility is visible,
// and display none, its own or an ancestor's, leaves it no box), and its box
// is at least `wide` pixels wide and `high` pixels high. html, and body
// where the window takes its overflow, scroll as the window, which is walked
// by itself. The largest box comes first, then the document's order, the
// elements of a shadow root right after its host; one walked before is not
// taken again. A closed shadow root hides what it holds from easyfontkit's
// scripts, so an element in one is not walked. The element taken is kept in
// easyfontkit's own world for the steps after (SCROLLER_STEP, SCROLLER),
// taken to its top and into view, as an element out of view draws nothing
// that renders as it comes into view, and read as { top, height, box, name
// }: its scrollTop, scrollHeight and clientHeight, and what tells it in a
// note, its tag with its id, or else with its first class, where that is
// made of ASCII letters, digits, underscores and hyphens and is at most 60
// long, else its tag alone; or null where there is none.
const SCROLLER_NEXT = (wide, high) => `(() => {
  const walked = globalThis.easyfontkitWalked || (globalThis.easyfontkitWalked = []);
  const html = getComputedStyle(document.documentElement);
  const windows = (node) => node === document.documentElement || node === document.scrollingElement || (node === document.body && html.overflowX === "visible" && html.overflowY === "visible");
  const found = [];
  const look = (root) => {
    for (const node of root.querySelectorAll("*")) {
      if (node.clientWidth >= ${Number(wide)} && node.clientHeight >= ${Number(high)} && node.scrollHeight - node.clientHeight > 2 && !windows(node) && !walked.includes(node)) {
        const style = getComputedStyle(node);
        if (/^(auto|scroll|overlay)$/.test(style.overflowY) && style.visibility === "visible") found.push(node);
      }
      if (node.shadowRoot) look(node.shadowRoot);
    }
  };
  look(document);
  found.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight);
  const node = found[0];
  if (!node) return null;
  walked.push(node);
  globalThis.easyfontkitScroller = node;
  node.scrollTo({ top: 0, behavior: "instant" });
  node.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  const plain = (text) => (/^[A-Za-z0-9_-]{1,60}$/.test(text) ? text : "");
  const tag = node.localName.replace(/[^a-z0-9-]/g, "").slice(0, 60) || "element";
  const id = plain(node.id);
  const first = plain(node.classList[0] || "");
  return { top: Math.floor(node.scrollTop), height: Math.ceil(node.scrollHeight), box: Math.floor(node.clientHeight), name: id ? tag + "#" + id : first ? tag + "." + first : tag };
})()`;

// A step of the element kept down by its scrollTop, while its overflow-y
// still lets a visitor scroll it, so a page that hides the element's
// overflow on the way down stops the walk there as it stops a visitor's
// wheel; and the element kept, as { top, height, box }, or null once it has
// left the document.
const SCROLLER_STEP = (step) => `(() => {
  const node = globalThis.easyfontkitScroller;
  if (node && node.isConnected && /^(auto|scroll|overlay)$/.test(getComputedStyle(node).overflowY)) node.scrollTo({ top: node.scrollTop + ${Number(step)}, behavior: "instant" });
  return true;
})()`;
const SCROLLER = `(() => {
  const node = globalThis.easyfontkitScroller;
  return node && node.isConnected ? { top: Math.floor(node.scrollTop), height: Math.ceil(node.scrollHeight), box: Math.floor(node.clientHeight) } : null;
})()`;
const figures = (read) => (read && typeof read === "object" && [read.top, read.height, read.box].every(Number.isFinite) ? read : null);

// Down a screen at a time, so sections that render only when scrolled to
// (and the fonts they use, often the code font) load: a step is four fifths
// of the window's height, 720 pixels of a window 900 high, so that screens
// overlap. The walk is decided by what the page is, not by where a wheel
// lands. It starts from the top: the window is taken there first, as a page
// asked for with a fragment opens at the element the fragment names, and on
// Chrome 155 0.1.6 walked one whose fragment named its foot from there, so a
// code block a script adds 3,000 pixels down was never drawn and its font
// was missing from its kit, with no note. The window is walked as 0.1.6
// walked it, by the wheel at its middle; where the wheel moves nothing while
// the page is higher than the window and its overflow lets it scroll
// (CAN_SCROLL), as where a map, a frame or a block of code at the middle
// takes the wheel, that step is made by scrollBy in easyfontkit's own world.
// Then the large elements that scroll (SCROLLER_NEXT), largest first, each
// from its top to its end by its scrollTop, four fifths of its own box a
// step, or of the window where the box is higher than the window, as only so
// much of it shows, with the wait a step of the window has, as an app shell
// scrolls its content in an element that fills the window and hides what
// overflows html and body. A nav at the side, a box at the page's foot or a
// block of code of limited height is not walked unless it is that large.
// 0.1.6 wheeled at the window's middle, tried once more at its left edge,
// stopped where neither moved the window, and walked no element. On Chrome
// 155 it stopped at a frame as wide as the window or a block of code as
// wide as the body across the window's middle, and it sent no step to an
// app shell, whose window has nothing below it, so a code block a script
// adds further down such a page was never drawn and its font was missing
// from the kit, with no note. A walk that took every element that scrolls,
// small ones too, would end on Chrome 155 in a nav fixed at the side once
// the window is at its end, and the kit's note would say it stopped at its
// 40th screen, 9,540 pixels down the nav's 12,000, though the page is read
// to its end. Every step, of the window or of an element, counts toward
// SCREENS and the run's time. The walk ends once the window and every such
// element are read to their end; where one stops moving with content below,
// as a page that hides an element's overflow, or its own, on the way down;
// after SCREENS steps; and when the run has 30 s left, which it keeps for
// reading the page. A window that has not moved and that the page says the
// wheel cannot move (CAN_SCROLL) is not walked and gives no reason, as a
// visitor cannot scroll it either, and one that cannot be asked, as with no
// world to be had, keeps its reason. The walk gives how far down was read,
// to the foot of the last screen (down), and of how high the content then
// was (height), of the element the walk ended in, with what tells it
// (element), or of the window where no element was walked, and why it
// stopped with content left below (stopped): "screens" after its last step,
// "time" when the run's time ran short, "wheel" where the window or an
// element stopped moving, and "" when it reached the end, so the kit can say
// what was not read. A run whose first ask of the page was closed under it
// 56 s into the default 120 s, the page answering the second ask 29 s later,
// stopped 13,860 pixels down a page of 18,164 for lack of time in Chrome
// 155. Afterwards each element walked and then the window are taken back to
// their top, and a wheel goes up at the window's left edge whatever the walk
// did, as in 0.1.6: a wheel waits for the page to draw (WHEEL_WAIT), and a
// step by scrollTop in easyfontkit's own world does not, so where the walk
// sent no other wheel, as on a page whose window has nothing below it and
// whose content scrolls in a large element, this one is what tells a page that
// waits for a style sheet that never comes. Without it, on Chrome 155, an app
// shell and a short page with a panel that scrolls, each styled in the page
// and linking a sheet its server never answered, were read as they stood, and
// their kits named the browser's default fonts. Last the page is asked whether
// it stands at its top (atTop).
async function walk(cdp, frameId = "") {
  await ownEvaluate(cdp, frameId, WALK_START);
  let m = await metrics(cdp);
  const step = Math.max(200, Math.floor(m.viewportHeight * 0.8));
  const midY = Math.floor(m.viewportHeight / 2);
  const middle = Math.floor(m.width / 2);
  const below = () => m.scrollY + m.viewportHeight < m.height - 2;
  const room = (node) => node.top + node.box < node.height - 2;
  const cut = (i) => (i >= SCREENS ? "screens" : timeLeft() <= 30_000 ? "time" : "");
  const canScroll = () => ownEvaluate(cdp, frameId, CAN_SCROLL);
  // The steps taken, of the window and of elements together; why the walk
  // stopped; whether the window moved; and the element walked last.
  let i = 0;
  let stopped = "";
  let moved = false;
  let last = null;
  while (below()) {
    stopped = cut(i);
    if (stopped) break;
    const before = m.scrollY;
    await wheel(cdp, middle, midY, step);
    await sleep(250);
    m = await metrics(cdp);
    if (m.scrollY <= before && (await canScroll()) === true) {
      await ownEvaluate(cdp, frameId, WINDOW_BY(step));
      await sleep(250);
      m = await metrics(cdp);
    }
    if (m.scrollY > before) {
      i++;
      moved = true;
      continue;
    }
    stopped = "wheel";
    break;
  }
  if (stopped && !moved && (await canScroll()) === false) stopped = "";
  while (!stopped) {
    const next = figures(await ownEvaluate(cdp, frameId, SCROLLER_NEXT(m.width / 3, m.viewportHeight / 2)));
    if (!next) break;
    last = next;
    while (!stopped && room(last)) {
      stopped = cut(i);
      if (stopped) break;
      const before = last.top;
      await ownEvaluate(cdp, frameId, SCROLLER_STEP(Math.max(1, Math.floor(Math.min(last.box, m.viewportHeight) * 0.8))));
      await sleep(250);
      i++;
      const now = figures(await ownEvaluate(cdp, frameId, SCROLLER));
      if (!now) break;
      last = { ...last, ...now };
      if (last.top <= before && room(last)) stopped = "wheel";
    }
  }
  const reached = last ? { stopped, down: last.top + last.box, height: last.height, element: String(last.name || "") } : { stopped, down: m.scrollY + m.viewportHeight, height: m.height };
  await sleep(600);
  await ownEvaluate(cdp, frameId, WALK_BACK);
  await wheel(cdp, 8, midY, -(m.height + m.viewportHeight));
  await sleep(400);
  await atTop(cdp, frameId);
  return reached;
}

// The window at its top before the page is read: the page is asked where it
// stands, up to ten times, each 300 ms after it was sent there again. A page
// that eases its scrolling by a script of its own goes on from where that
// script has it, whatever the window was told meanwhile: one of 18,000 pixels
// was read on its way up, and its heading in the font it takes further down.
async function atTop(cdp, frameId) {
  for (let tries = 0; tries < 10 && timeLeft() > 30_000; tries++) {
    if ((await metrics(cdp)).scrollY <= 0) return;
    await ownEvaluate(cdp, frameId, WALK_BACK);
    await sleep(300);
  }
}

// The text Chrome counts the glyphs of for a node: that of its own text
// nodes and of its children's, as it is laid out, with each run of white
// space one space, or the label of an input button, its value, which no
// text node holds: { text, length }, the text cut to 20000 characters and
// how long it was. It is read for every node a role's text was drawn in:
// where a font of the visitor's own drew, to tell text a web font has no
// glyphs for from text it came too late for (families.js fallbackOf), and
// where a web font drew, to tell which of two families whose files share
// one font name drew it (pickFamily). The page hands back the text alone,
// however many children the node has, read in easyfontkit's own world
// (world), or no text when it has none. A page that holds the call up, as
// its own scripts can, costs the run the wait for it (TEXT_WAIT), a page
// drawn with web fonts alone as well, and is not asked again in this run:
// no more text is read, text a fallback drew is said to be there as the
// web font came too late, and of two families whose files share one font
// name the stack's order decides.
const TEXT_KEPT = 20_000;
const TEXT_WAIT = 5_000;
const textHeld = new WeakSet();
const OWN_TEXT = `function (kept) {
  let text = "";
  const own = (node) => { for (const child of node.childNodes) if (child.nodeType === 3) text += child.data; };
  if (this.localName === "input") text = String(this.value || "");
  else {
    own(this);
    for (const child of this.children) own(child);
  }
  text = text.replace(/\\s+/g, " ").trim();
  return [text.slice(0, kept), text.length];
}`;
async function textOf(cdp, nodeId, world) {
  const none = { text: "", length: 0 };
  if (textHeld.has(cdp) || !world) return none;
  const held = (err) => {
    if (err && err.timedOut) textHeld.add(cdp);
    return {};
  };
  const { object } = await cdp.send("DOM.resolveNode", { nodeId, executionContextId: world }, TEXT_WAIT).catch(held);
  if (!object || !object.objectId) return none;
  const { result = {} } = await cdp.send("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: OWN_TEXT, arguments: [{ value: TEXT_KEPT }], returnByValue: true }, TEXT_WAIT).catch(held);
  await cdp.send("Runtime.releaseObject", { objectId: object.objectId }, TEXT_WAIT).catch(held);
  const [text, length] = Array.isArray(result.value) ? result.value : [];
  return typeof text === "string" && Number.isFinite(length) ? { text: text.slice(0, TEXT_KEPT), length: Math.max(length, text.length) } : none;
}

// The faces Chrome drew a role's text with, most glyphs first, with the
// weights, styles and CSS stacks that text asked for. Each face also keeps,
// for each node it drew, the text Chrome counted there and how many of its
// glyphs the visitor's own fonts drew (nodes). A font of the visitor's own
// had them alone: the text of a web font's nodes tells which of two
// families whose files share one font name, as stand-ins do, drew it, as
// the browser draws a character with the first family of the stack whose
// file has its glyph (families.js pickFamily).
// The nodes are read while the run has 15 s left: `cut` says that its time
// ran out before every node there was to read had been read. Their text is
// read in easyfontkit's own world (world).
// Faces with as many glyphs stand in the order of the first node each drew,
// as the page has its nodes, and two that first drew the same node by their
// keys as text: Chrome lists a node's fonts in an order of its own.
async function readRole(cdp, rootId, selector, world) {
  const { nodeIds = [] } = await cdp.send("DOM.querySelectorAll", { nodeId: rootId, selector }).catch(() => ({}));
  const faces = new Map();
  const firstNode = new Map();
  let withText = 0;
  let cut = false;
  for (const [place, nodeId] of nodeIds.slice(0, NODES_TRIED).entries()) {
    if (withText >= NODES_WITH_TEXT) break;
    if (timeLeft() < 15_000) {
      cut = true;
      break;
    }
    const { fonts = [] } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId }).catch(() => ({}));
    const drawn = fonts.filter((font) => font.glyphCount > 0);
    if (!drawn.length) continue;
    withText++;
    const { computedStyle = [] } = await cdp.send("CSS.getComputedStyleForNode", { nodeId }).catch(() => ({}));
    const css = (name) => ((computedStyle.find((property) => property.name === name) || {}).value || "").trim();
    const stack = css("font-family");
    const weight = css("font-weight") || "400";
    const italic = /italic|oblique/.test(css("font-style"));
    const system = drawn.filter((font) => !font.isCustomFont).reduce((sum, font) => sum + font.glyphCount, 0);
    const read = await textOf(cdp, nodeId, world);
    for (const font of drawn) {
      const key = `${font.isCustomFont ? "web" : "system"}\u0000${font.familyName}\u0000${font.postScriptName || ""}`;
      const face = faces.get(key) || {
        familyName: font.familyName || "",
        postScriptName: font.postScriptName || "",
        custom: Boolean(font.isCustomFont),
        glyphs: 0,
        italicGlyphs: 0,
        weights: {},
        // Without a prototype, as a page may ask for a font by the name
        // __proto__ alone.
        stacks: Object.create(null),
        nodes: [],
      };
      face.glyphs += font.glyphCount;
      face.nodes.push({ ...read, system });
      if (italic) face.italicGlyphs += font.glyphCount;
      face.weights[weight] = (face.weights[weight] || 0) + font.glyphCount;
      face.stacks[stack] = (face.stacks[stack] || 0) + font.glyphCount;
      faces.set(key, face);
      if (!firstNode.has(key)) firstNode.set(key, place);
    }
  }
  const order = [...faces.keys()].sort((a, b) => faces.get(b).glyphs - faces.get(a).glyphs || firstNode.get(a) - firstNode.get(b) || byText(a, b));
  return { faces: order.map((key) => faces.get(key)), cut };
}

// The faces of each role, and the roles the run's time ran out before any
// text of was read (cut): the time a slow browser or a font that never
// comes took, which a role with no text does not tell from one never read.
// frameId is the tab's own frame, in whose page easyfontkit's own world
// reads the text of nodes.
async function readRoles(cdp, frameId) {
  const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
  const world = await ownWorld(cdp, frameId);
  const roles = {};
  const cut = [];
  for (const [role, selectors] of ROLES) {
    for (const selector of selectors) {
      const read = await readRole(cdp, root.nodeId, selector, world);
      if (read.faces.length) {
        roles[role] = read.faces;
        break;
      }
      if (read.cut) {
        cut.push(role);
        break;
      }
    }
  }
  return { roles, cut };
}

// A declaration list split on the semicolons outside quotes and brackets: a
// data URL in src has its own.
function declarations(body) {
  const out = {};
  let depth = 0;
  let quote = "";
  let start = 0;
  const take = (end) => {
    const text = body.slice(start, end);
    const colon = text.indexOf(":");
    if (colon > 0) out[text.slice(0, colon).trim().toLowerCase()] = text.slice(colon + 1).trim();
    start = end + 1;
  };
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "(") depth++;
    else if (c === ")") depth = Math.max(0, depth - 1);
    else if (c === ";" && depth === 0) take(i);
  }
  take(body.length);
  return out;
}

const unquote = (text) => String(text || "").trim().replace(/^(['"])(.*)\1$/s, "$2").trim();

// A request never carries the address's #fragment.
const bare = (address) => String(address).replace(/#.*$/s, "");

// An address as a style sheet writes it, whole, or "" for one that cannot be
// read or whose host is longer than a name in the DNS can be (see longHost()).
const NAME_MOST = 255;
function resolve(url, base) {
  if (longHost(url, NAME_MOST)) return "";
  try {
    return new URL(url, base || undefined).href;
  } catch {
    return "";
  }
}

// The src addresses of a @font-face declaration, absolute. A quoted address
// is matched with no choice inside the repeat, so one of megabytes, as a
// font given as a data: address can be, does not run the regular expression
// engine out of stack. An address without quotes stops at a quote or a (,
// which CSS keeps out of one, so a src of many url( openings that never
// close is read in a moment, where each was tried to the end of the src.
const SRC_URL = /url\(\s*(?:"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|([^)\s"'(]*))\s*\)/gi;
function srcUrls(src, base) {
  return [...String(src || "").matchAll(SRC_URL)]
    .map((m) => (m[1] ?? m[2] ?? m[3] ?? "").trim())
    .filter(Boolean)
    .map((url) => (url.startsWith("data:") ? url : resolve(url, base)))
    .filter(Boolean);
}

// The @font-face rules in a style sheet's text. Its comments are cut and
// the rules' blocks found by scans that stop at the first comment or block
// that does not close, as nothing closes after it, so a sheet of many
// openings that never close is read in a moment, where a regular expression
// tried each of them to the end of the sheet, for hours on one of 64 MB.
function fontFaceRules(text, base) {
  const rules = [];
  const all = String(text || "");
  let clean = "";
  for (let at = 0; ; ) {
    const open = all.indexOf("/*", at);
    const close = open === -1 ? -1 : all.indexOf("*/", open + 2);
    if (close === -1) {
      clean += all.slice(at);
      break;
    }
    clean += all.slice(at, open);
    at = close + 2;
  }
  const start = /@font-face\s*\{/gi;
  for (let found = start.exec(clean); found; found = start.exec(clean)) {
    const end = clean.indexOf("}", start.lastIndex);
    if (end === -1) break;
    const d = declarations(clean.slice(start.lastIndex, end));
    start.lastIndex = end + 1;
    const family = unquote(d["font-family"]);
    const urls = srcUrls(d.src, base);
    if (family && urls.length) rules.push({ family, weight: d["font-weight"] || "400", style: d["font-style"] || "normal", unicodeRange: d["unicode-range"] || "", urls });
  }
  return rules;
}

// The same rules as the page's own CSS object model has them: style sheets
// a script builds rule by rule (CSS-in-JS) have no text to read, and other
// sites' sheets have a text but no readable rules, so both are read. Run in
// easyfontkit's own world in the page (ownWorld), with the most characters
// it gives back, past which it stops, and dataPrint. A data: address in a
// src stands there as its print: the browser's request for such a font, and
// its report of the face it loaded, tell of it (record), and the address
// itself can be megabytes long.
function cssomRules(most, print) {
  const out = [];
  let size = 0;
  const lean = (src) => src.replace(/url\(\s*(?:"(data:[^"\\]*(?:\\.[^"\\]*)*)"|'(data:[^'\\]*(?:\\.[^'\\]*)*)'|(data:[^)\s]*))\s*\)/gi, (whole, double, single, bare) => `url("${print(double ?? single ?? bare)}")`);
  const visit = (rules, base, depth) => {
    if (depth > 8) return;
    for (const rule of rules) {
      if (size > most) return;
      if (rule instanceof CSSFontFaceRule) {
        const get = (name) => rule.style.getPropertyValue(name);
        const one = { family: get("font-family"), src: lean(get("src")), weight: get("font-weight"), style: get("font-style"), unicodeRange: get("unicode-range"), base };
        size += Object.values(one).reduce((sum, value) => sum + String(value).length, 0);
        if (size <= most) out.push(one);
      } else if (rule instanceof CSSImportRule) {
        try {
          if (rule.styleSheet) visit(rule.styleSheet.cssRules, rule.styleSheet.href || base, depth + 1);
        } catch {}
      } else if (rule.cssRules) {
        visit(rule.cssRules, base, depth + 1);
      }
    }
  };
  for (const sheet of [...document.styleSheets, ...(document.adoptedStyleSheets || [])]) {
    try {
      visit(sheet.cssRules, sheet.href || location.href, 0);
    } catch {}
  }
  return out;
}

// A rule's data: addresses by their keys, and those given by their prints
// by the keys of the fonts with those prints (byPrint), and its blob:
// addresses by the forms readFiles gave them (unblob).
const keyed = (rule, byPrint = new Map(), unblob = (url) => url) => ({ ...rule, urls: rule.urls.map((url) => byPrint.get(url) || (url.startsWith("data:") ? dataKey(url) : unblob(url))) });

// The text of each style sheet is read while the text read so far stays
// within CSS_BYTES, as its length tells before it is read. A sheet a script
// built (new CSSStyleSheet) is not: the page can give it new text, of any
// length, once the browser has told its length, and the browser then gives
// that text. Its rules are read from the CSS object model, as those of a
// sheet past CSS_BYTES are. A sheet or a rule that cannot be read is passed
// over. A data: address the CSS object model gives by its print is the
// font the browser asked for with that print, by its key (inline, from
// record). The CSS object model is read in easyfontkit's own world in the
// page of the tab's own frame (frameId), and not at all when it has none.
// A blob: address is given by the form readFiles gave it (unblob).
// The sheets are not taken in the order the browser told of them: Chrome
// 155 told of two linked sheets of one page in either order from run to
// run, and the CSS names of a file swapped with them. They are walked by
// address (sourceURL) as text, then by the line and the column they start
// at in their document, which tell a page's style elements apart, then by
// length; document.styleSheets would leave out those of shadow roots and
// of frames. That order decides which sheets of a page past CSS_BYTES are
// read as text. Sheets equal in all four, as style elements a script made,
// which have no address and start at line 0, can be told apart only by
// their text: CSS_BYTES is spent on all of them or on none, as many times
// their length, and when the run's time runs short among them what was
// read of them is let go. A sheet whose text is not read is read from the
// CSS object model, as every sheet of the tab's own document and every one
// it adopted is, unless its rules cannot be read, as with another site's
// sheet sent with no CORS header. The sheets read are put in order by
// address, line, column and text before their rules are made, which
// decides which CSS name of a file comes first: those of sheets with no
// address, then by address as text. Their rules come before those of the
// CSS object model, and of two rules with one family, weight, style and
// addresses the first is kept, so this order settles which. The rules of
// the CSS object model stand by family, addresses, weight, style and
// unicode-range, each as text, and not in the order the page added them: a
// page that adopts a sheet a script built, or inserts a rule as CSS-in-JS
// libraries do, as each of its own fetches comes, adds them in the order
// those came. A file declared under two such names took the one or the
// other name, and its unicode-range, from run to run, in Chrome 155.
async function readRules(cdp, sheets, pageUrl, inline = new Map(), frameId = "", unblob = (url) => url) {
  const rules = [];
  const where = (header) => [String(header.sourceURL || ""), Number(header.startLine) || 0, Number(header.startColumn) || 0];
  const byPlace = (a, b) => {
    const [aUrl, aLine, aColumn] = where(a);
    const [bUrl, bLine, bColumn] = where(b);
    return byText(aUrl, bUrl) || aLine - bLine || aColumn - bColumn;
  };
  const byHeader = (a, b) => byPlace(a, b) || (Number(a.length) || 0) - (Number(b.length) || 0);
  const headers = [...sheets].filter(([, header]) => !header.isConstructed).sort(([, a], [, b]) => byHeader(a, b));
  const read = [];
  let size = 0;
  let cut = false;
  for (let at = 0; at < headers.length && !cut; ) {
    let end = at + 1;
    while (end < headers.length && !byHeader(headers[at][1], headers[end][1])) end++;
    const group = headers.slice(at, end);
    at = end;
    const length = (Number(group[0][1].length) || 0) * group.length;
    if (size + length > CSS_BYTES) continue;
    size += length;
    const texts = [];
    for (const [styleSheetId, header] of group) {
      if (timeLeft() < 15_000) {
        cut = true;
        break;
      }
      const { text = "" } = await cdp.send("CSS.getStyleSheetText", { styleSheetId }).catch(() => ({}));
      texts.push({ header, text: String(text) });
    }
    if (!cut) read.push(...texts);
  }
  read.sort((a, b) => byPlace(a.header, b.header) || byText(a.text, b.text));
  for (const { header, text } of read) {
    try {
      if (/@font-face/i.test(text)) rules.push(...fontFaceRules(text, header.sourceURL || pageUrl).map((rule) => keyed(rule, new Map(), unblob)));
    } catch {
      // Passed over.
    }
  }
  read.length = 0;
  // Two fonts given as data: addresses of one length whose first and last 64
  // characters agree have one print, which stands for the one whose key is
  // the least as text, not for the one the browser asked for last.
  const byPrint = new Map();
  for (const [key, font] of [...inline].sort(([a], [b]) => byText(a, b))) if (!byPrint.has(font.print)) byPrint.set(font.print, key);
  const world = await ownWorld(cdp, frameId);
  const modelled = [];
  for (const rule of (world && (await evaluate(cdp, `(${cssomRules})(${CSS_BYTES}, ${dataPrint})`, 10_000, world))) || []) {
    try {
      const family = unquote(rule.family);
      const urls = srcUrls(rule.src, rule.base);
      if (family && urls.length) modelled.push(keyed({ family, weight: rule.weight || "400", style: rule.style || "normal", unicodeRange: rule.unicodeRange || "", urls }, byPrint, unblob));
    } catch {
      // Passed over.
    }
  }
  modelled.sort((a, b) => byText(a.family, b.family) || byText(a.urls.join(" "), b.urls.join(" ")) || byText(a.weight, b.weight) || byText(a.style, b.style) || byText(a.unicodeRange, b.unicodeRange));
  rules.push(...modelled);
  const seen = new Set();
  return rules.filter((rule) => {
    const key = `${rule.family}\u0000${rule.weight}\u0000${rule.style}\u0000${rule.urls.join(" ")}`;
    return !seen.has(key) && seen.add(key);
  });
}

function decodeDataUrl(url) {
  const m = /^data:([^,]*?),(.*)$/s.exec(url);
  if (!m) return null;
  try {
    return /;base64$/i.test(m[1]) ? Buffer.from(m[2], "base64") : Buffer.from(decodeURIComponent(m[2]), "latin1");
  } catch {
    return null;
  }
}

// The font files, each once: the same file can be asked for twice, under
// two addresses or as a data: address. A file the browser refused is
// skipped with why, as one its server answered with an error or with no
// bytes at all is, and with that error when its server answered it with
// one. One read all the same from that address, as by a preload the page
// made without crossorigin, which the browser does not hold to CORS, is in
// the kit and not skipped, and the refusal goes with it (refusedRead): the
// browser does not draw the page's text with it. The files whose bodies
// were not kept, as the page's font files came to more than a run keeps or
// the file to more than it reads of one, or the browser no longer held them
// (record), are given apart (unread), each with why (UNREAD). A font given
// as a data: address is known by its key, and one the page made as a blob:
// address by the form blobKey gives it, and the label of each names it in
// the notes; blobs gives that form and label of each blob: address. A body
// is let go of once it is read, so one that is not a usable font file is
// not held.
// Nothing here follows the order the answers came in, which is another in
// the next run of the same page. Every body is had before the first is
// looked at. The requests are then walked by their chains of addresses,
// redirects included, as text (byTexts), two with one chain by the digests
// of their bodies, and one with no body after those and by what is said of
// it. The fonts given as data: addresses are walked after them by their
// keys, and the refusals last, by address and then by why, one whose server
// answered with an error before one with none, and the lower error first.
// So the files stand in the order of the walk, and a file asked for under
// several addresses has them chain by chain in that order, each chain as
// the browser followed it and an address once: its first address is the
// least first address of its chains. skipped and unread are put in order by
// address, or key, and then by their other fields as text, so neither tells
// which loop found an entry first. Of two requests with one chain, whether
// the one with a body is walked first, and in what order the others are,
// changes nothing given back: a file is known by its digest, and what the
// others give skipped and unread is put in order at the end. A label
// follows from its address or key, and a reason left unread from its why,
// so each of those only makes that order total. refusedRead holds an
// address once, in the order the refusals are walked in, which is by
// address.
async function readFiles(fonts, inline = new Map(), refused = new Map(), statuses = new Map(), { fontsAsked = new Map(), unreached = new Map() } = {}) {
  const files = new Map();
  const skipped = [];
  const refusedRead = [];
  const unread = [];
  const digest = (buffer) => crypto.createHash("sha1").update(buffer).digest("hex");
  const add = (buffer, urls, label = urls[0] || "", sha = digest(buffer)) => {
    const known = files.get(sha);
    if (known) return void known.urls.push(...urls.filter((url) => !known.urls.includes(url)));
    try {
      files.set(sha, { sha, urls: [...urls], buffer, font: describeFont(buffer) });
    } catch (err) {
      skipped.push({ url: urls[0] || "", label, reason: err.message });
    }
  };
  const left = (url, label, why) => unread.push({ url, label, why, reason: UNREAD[why][0] });
  // The font files the kit's proxy kept from the browser (unreached), by the
  // address the page asked for, with why; one the page's own policy kept the
  // browser from asking for at all (UNASKED) is told as that.
  const outside = new Map();
  for (const [requestId, urls] of fontsAsked) {
    const [first] = urls;
    const last = urls[urls.length - 1];
    if (!unreached.has(last) || UNASKED.test(((refused.get(requestId) || {}).why || "").replace(/^blocked: /, ""))) continue;
    outside.set(first, { reason: `it ${last === first ? "" : `led to ${last}, which `}${unreached.get(last)}`, outside: last });
  }
  const skip = (url, label, reason) => skipped.push({ url, label, reason, ...outside.get(url) });
  // What is said of a request with no body to read: why it was not read, the
  // server's error, or a whole answer with no bytes in it, as another run
  // gets too. One still on its way has nothing said of it.
  const requests = [];
  const blobs = new Map();
  const labels = new Map();
  for (const font of fonts.values()) {
    const body = font.body ? await font.body : null;
    font.body = null;
    const held = !font.left && body && body.length ? body : null;
    const sha = held ? digest(held) : "";
    const said = font.left || held ? "" : font.status >= 400 ? `the server answered ${font.status}` : font.finished && body ? "the server sent an empty file" : "";
    const urls = font.urls.map((url) => {
      if (!url.startsWith("blob:")) return url;
      const bytes = body ? body.length : font.size || 0;
      const known = blobs.get(url) || { key: blobKey(url, { sha, bytes }), label: blobLabel(bytes) };
      blobs.set(url, known);
      labels.set(known.key, known.label);
      return known.key;
    });
    requests.push({ urls: [...new Set(urls)], left: font.left || "", body: held, sha, said });
  }
  requests.sort((a, b) => byTexts(a.urls, b.urls) || Boolean(b.sha) - Boolean(a.sha) || byText(a.sha, b.sha) || byText(a.left, b.left) || byText(a.said, b.said));
  for (const request of requests) {
    const [url = ""] = request.urls;
    const label = labels.get(url) || url;
    if (request.left) left(url, label, request.left);
    else if (request.body) add(request.body, request.urls, label, request.sha);
    else if (request.said) skip(url, label, request.said);
    request.body = null;
  }
  for (const [key, font] of [...inline].sort(([a], [b]) => byText(a, b))) {
    if (font.left) left(key, font.label, font.left);
    else if (font.body && font.body.length) add(font.body, [key], font.label);
    font.body = null;
  }
  const read = (url) => [...files.values()].some((file) => file.urls.includes(url));
  const refusals = [...refused].map(([requestId, refusal]) => ({ ...refusal, status: statuses.get(requestId) || 0 }));
  refusals.sort((a, b) => byText(a.url, b.url) || byText(a.reason, b.reason) || (b.status >= 400) - (a.status >= 400) || a.status - b.status);
  for (const refusal of refusals) {
    if (read(refusal.url)) {
      if (!refusedRead.some((known) => known.url === refusal.url)) refusedRead.push({ url: refusal.url, why: refusal.why });
      continue;
    }
    if (skipped.some((one) => one.url === refusal.url)) continue;
    skip(refusal.url, refusal.url, refusal.status >= 400 ? `the server answered ${refusal.status}` : refusal.reason);
  }
  for (const url of outside.keys()) if (!read(url) && !skipped.some((one) => one.url === url)) skip(url, url, "");
  skipped.sort((a, b) => byText(a.url, b.url) || byText(a.label, b.label) || byText(a.reason, b.reason));
  unread.sort((a, b) => byText(a.url, b.url) || byText(a.label, b.label) || byText(a.why, b.why) || byText(a.reason, b.reason));
  return { files: [...files.values()], skipped, refusedRead, unread, blobs };
}

// The addresses a page tried, as the notes tell them: without a user name and
// a password, those of the address given above all (signed.js), and then cut.
const toldTried = (tried, given) => tried.map((one) => ({ ...one, url: line(told(one.url, given)).slice(0, 300) }));

// Opens the page and reads it: the faces of each role, the font files it
// loaded that were read, the ones it could not use and why (skipped), the
// browser's refusals of files it read all the same (refusedRead), those it
// did not read, as the page's had come to more than a run keeps, the file
// to more than it reads of one or the browser no longer held it, each with
// its address or key, its label and why (unread), the addresses of every
// one the browser asked for, a blob: address by the form readFiles gave
// it, and the keys of the fonts given as data: addresses it asked for
// (asked), with the labels of those and of the blob: ones (labels), its
// @font-face rules, the web fonts Chrome reports as loaded, the families
// document.fonts holds, the status and address the server answered the page
// with (answer), the address the page was first asked from as Chrome wrote
// it (first), the address a redirect or the page led on to that could not
// be opened or did not answer (failed), about:blank or the like when the
// page moved itself on to that (left), for a page that did not draw, so it
// could not be scrolled, the style sheet it waited for, if one had not come
// (stalled), the addresses that are not web addresses the page tried to
// open (tried) and whether it tried more than were kept (triedMore), and
// the roles the run's time ran out before any text of was read (cut).
// pageUrl is the address of the page the roles were read from, or the last
// web address the tab showed when it has moved on to about:blank or to a
// blob: address, so it is always a web address.
async function scanPage(cdp, url, log = () => {}) {
  const recorded = record(cdp);
  // The browser keeps what it loads for DevTools as base64, a third larger
  // than the file, so it is told to keep half as much again as a run reads
  // of one font file.
  await cdp.send("Network.enable", { maxTotalBufferSize: 200_000_000, maxResourceBufferSize: (FILE_BYTES * 3) / 2 });
  await cdp.send("DOM.enable");
  await cdp.send("CSS.enable");
  const { frameTree } = await cdp.send("Page.getFrameTree");
  recorded.page.frame = frameTree.frame.id;
  const nothing = (pageUrl, found) => ({ pageUrl, first: recorded.page.first, answer: { status: recorded.page.status, url: recorded.page.url }, failed: null, left: "", stalled: null, title: "", challenge: "", roles: {}, cut: [], files: [], skipped: [], refusedRead: [], unread: [], rules: [], faces: [], loaded: [], asked: [], labels: new Map(), tried: [], lost: [], scripts: [], walked: null, ...found });
  log(`Opening ${url}`);
  let pageUrl;
  try {
    pageUrl = await navigate(cdp, url);
  } catch (err) {
    const { status, requested, first } = recorded.page;
    // An error status with no page of its own makes Chrome show its own
    // error page and give a net:: code, which says less than the status.
    if (status >= 400) return nothing(url);
    // A redirect that led to an address that could not be opened, or whose
    // server did not answer: that address failed, not the one asked, which
    // answered.
    // A connection the kit's proxy could not make is told as Chrome tells
    // one of its own.
    const error = err.errorText ? proxyFailure(cdp.proxy, requested || url, err.errorText) : "";
    if ((error || err.noAnswer) && requested && first && bare(requested) !== bare(first)) {
      return nothing(url, { failed: { url: requested, error, noAnswer: err.noAnswer || 0 } });
    }
    throw error && error !== err.errorText ? Object.assign(new Error(`Could not open ${url}: ${error}`), { errorText: error }) : err;
  }
  await fontsReady(cdp);
  log("Reading the page");
  let walked;
  try {
    walked = await walk(cdp, recorded.page.frame);
  } catch (err) {
    if (!err.timedOut) throw err;
    // Read as it stands, the page would give the browser's default fonts,
    // as the ones it asks for come with the style sheet it waits for.
    return nothing(pageUrl, { stalled: { sheet: waitedFor(recorded) } });
  }
  await fontsReady(cdp);
  await sleep(500);
  // The title and the faces document.fonts holds are read in easyfontkit's
  // own world, where what the page changed in its own does not reach.
  const title = String((await ownEvaluate(cdp, recorded.page.frame, "document.title")) || "").trim();
  const { roles, cut } = await readRoles(cdp, recorded.page.frame);
  // With what the guard cancelled in the page the roles were read from.
  const tried = toldTried([...recorded.tried, ...(await triedSoFar(cdp))], url);
  // A script or a meta refresh can have moved the tab on since the load
  // event navigate() waited for: the page read is the one it shows now. One
  // that has moved on to about:blank shows nothing, and the roles were read
  // from that: left says where it went, and pageUrl is the last web address
  // the tab showed, also after a redirect, and also when it went at its load
  // event, as Chrome then keeps no web address in the tab's history. A blob:
  // address is read, and has no host of its own, so it is named by the page
  // that made it, in the same way.
  const now = await currentAddress(cdp);
  if (/^https?:/i.test(now)) pageUrl = now;
  else if (recorded.page.shown) pageUrl = recorded.page.shown;
  const left = /^about:/i.test(now) ? now : "";
  const loaded = (await ownEvaluate(cdp, recorded.page.frame, "[...document.fonts].filter((f) => f.status === 'loaded').map((f) => ({ family: f.family, weight: f.weight, style: f.style }))")) || [];
  // The files first, so that a blob: address is known by the form they give
  // it wherever it stands: in a rule, in a face Chrome loaded, among those
  // the browser asked for, before anything is put in order by it.
  const unreached = await notReached(cdp.rule, recorded);
  const { files, skipped, refusedRead, unread, blobs } = await readFiles(recorded.fonts, recorded.inline, recorded.refused, recorded.statuses, { fontsAsked: recorded.fontsAsked, unreached });
  const unblob = (url) => (String(url).startsWith("blob:") ? (blobs.get(url) || { key: blobKey(url) }).key : url);
  const rules = await readRules(cdp, recorded.sheets, pageUrl, recorded.inline, recorded.page.frame, unblob);
  const { failed } = recorded.page;
  if (failed) failed.error = proxyFailure(cdp.proxy, failed.url, failed.error);
  // The browser's own error page is titled with the host it could not
  // reach, which is not the site's bot check.
  const challenge = !failed && !files.length && CHALLENGE_TITLE.test(title) ? title : "";
  // A style sheet of the page lost at any time while it was read, up to
  // here, with one of the errors a connection closed under it gives, makes
  // no kit (closedSheet). One lost with another error, or still on its way,
  // leaves the kit as it is, with a note (lost).
  const lost = lostSheets(recorded, unreached).map((one) => ({ ...one, error: proxyFailure(cdp.proxy, one.sheet, one.error) }));
  const closed = closedSheet(lost, challenge);
  if (closed) return nothing(pageUrl, { stalled: closed });
  const faces = recorded.faces.map((face) => ({
    family: unquote(face.fontFamily),
    weight: face.fontWeight || "",
    style: face.fontStyle || "",
    src: unblob(String(face.src || "")),
    unicodeRange: face.unicodeRange && face.unicodeRange !== "U+0-10FFFF" ? face.unicodeRange : "",
    platformFamily: face.platformFontFamily || "",
  }));
  const answer = { status: recorded.page.status, url: recorded.page.url };
  return { pageUrl, first: recorded.page.first, answer, failed, left, stalled: null, title, challenge, roles, cut, files, skipped, refusedRead, unread, rules, faces, loaded: loaded.map((face) => ({ ...face, family: unquote(face.family) })), asked: [...new Set([...recorded.asked].map(unblob)), ...recorded.inline.keys()], labels: new Map([...[...recorded.inline].map(([key, font]) => [key, font.label]), ...[...blobs.values()].map(({ key, label }) => [key, label])]), tried, triedMore: recorded.triedMore, lost, scripts: lostScripts(recorded), walked };
}

module.exports = { scanPage, fontFaceRules, cssomRules, readRules, readRoles, decodeDataUrl, dataKey, dataPrint, record, readFiles, lostSheets, lostScripts, closedSheet, waitedFor, walk, SCREENS };
