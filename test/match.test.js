"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { freeMatches, lookup, cleanName, FONTS } = require("../skills/easyfontkit/scripts/lib/match");

const families = (matches) => matches.map((match) => match.family);

test("names: Fontsource's spelling when it lists the family, else without the words files add", () => {
  assert.equal(cleanName("Inter Medium"), "Inter");
  assert.equal(cleanName("Inter Semi Bold"), "Inter");
  assert.equal(cleanName("InterVariable"), "Inter");
  assert.equal(cleanName("SourceCodePro"), "Source Code Pro");
  assert.equal(cleanName("Archivo Black"), "Archivo Black", "a family of its own keeps its name");
  assert.equal(cleanName("Söhne VF"), "Söhne");
  assert.equal(cleanName("Lyon Text Web"), "Lyon Text");
  assert.equal(lookup("Söhne"), null);
  assert.equal(lookup("roboto").license, "OFL-1.1");
});

test("a name of a long run of capitals, as a page can give its font stack, is cleaned in a moment, where it took seconds for tens of thousands of them, and names keep their words", () => {
  const { words } = require("../skills/easyfontkit/scripts/lib/match");
  assert.deepEqual(words("HTMLParser"), ["HTML", "Parser"]);
  assert.deepEqual(words("GTAmericaMonoLC"), ["GT", "America", "Mono", "LC"]);
  assert.deepEqual(words("ABcDEf"), ["A", "Bc", "D", "Ef"]);
  assert.deepEqual(words("IBMPlexSans-Bold"), ["IBM", "Plex", "Sans", "Bold"]);
  for (const name of ["A".repeat(80_000), `${"A".repeat(80_000)}b`]) {
    const started = Date.now();
    cleanName(name);
    const took = Date.now() - started;
    assert.ok(took < 1_000, `${name.length} characters: ${took} ms`);
  }
});

test("well-known paid fonts get their hand-picked free matches, by any of their names", () => {
  assert.deepEqual(families(freeMatches({ names: ["Helvetica Neue"] })), ["Inter", "Arimo"]);
  assert.deepEqual(families(freeMatches({ names: ["SFMono-Regular"], category: "mono" })), ["JetBrains Mono", "IBM Plex Mono"]);
  assert.deepEqual(families(freeMatches({ names: ["acme-var", "Gotham SSm"] })), ["Montserrat"]);
  assert.match(freeMatches({ names: ["Arial"] })[0].basis, /metric-compatible/);
});

test("a heavy, narrow or wide cut gets no free font that keeps its family's widths, nor do the fonts after it in a stack, while other cuts keep their family's match", () => {
  const stack = (names, category = "sans") => freeMatches({ names, category, stack: true });
  // Arial Black keeps neither Arial's widths nor its line breaks, so Arimo
  // is not its match, also when Arial follows it as its fallback, and so
  // for Arial Narrow.
  for (const names of [["Arial Black", "sans-serif"], ["Arial Black", "Arial", "sans-serif"], ["Arial Black", "Arial Bold", "Arial"], ["Arial Narrow", "Arial", "sans-serif"]]) {
    assert.deepEqual(families(stack(names)), ["Inter"], names.join(", "));
    assert.match(stack(names)[0].basis, /could not be measured/);
  }
  assert.deepEqual(families(stack(["Times New Roman Condensed", "Times New Roman", "serif"], "serif")), ["Source Serif 4"]);
  // Helvetica's entry keeps Inter, a common substitute, and drops Arimo,
  // which keeps only Helvetica's own widths.
  for (const names of [["Helvetica Neue Black"], ["Helvetica Neue Black", "Helvetica Neue", "sans-serif"], ["Arial Black", "Helvetica", "sans-serif"], ["Helvetica Neue Condensed", "Helvetica Neue", "sans-serif"]]) {
    assert.deepEqual(families(stack(names)), ["Inter"], names.join(", "));
    assert.equal(stack(names)[0].basis, "a common substitute", names.join(", "));
  }
  // A file of it is measured instead.
  assert.match(freeMatches({ names: ["Arial Black"], metrics: { xHeight: 0.52, capHeight: 0.72, lowercaseWidth: 0.62 } })[0].basis, /^close in proportions/);
  assert.deepEqual(families(stack(["Arial Bold", "sans-serif"])), ["Arimo"]);
  assert.deepEqual(families(stack(["Times-Roman", "serif"], "serif")), ["Tinos"]);
  assert.deepEqual(families(stack(["Times New Roman Bold", "serif"], "serif")), ["Tinos"]);
  assert.deepEqual(families(stack(["Gotham Book", "sans-serif"])), ["Montserrat"]);
  assert.deepEqual(families(stack(["Segoe UI Semibold", "sans-serif"])), ["Noto Sans", "Open Sans"]);
  assert.deepEqual(families(stack(["Helvetica Light", "sans-serif"])), ["Inter", "Arimo"]);
  assert.deepEqual(families(stack(["SFMono-Regular", "monospace"], "mono")), ["JetBrains Mono", "IBM Plex Mono"]);
  assert.deepEqual(families(stack(["Courier New Bold", "monospace"], "mono")), ["Cousine"]);
  // A match that is only a common substitute holds for a heavy cut too.
  assert.deepEqual(families(stack(["Avenir Black", "sans-serif"])), ["Nunito Sans"]);
  // A free family a stack names after a cut is still the match itself.
  assert.deepEqual(families(stack(["Arial Narrow", "Roboto Condensed", "Arial"])), ["Roboto Condensed"]);
});

test("every hand-picked free font that keeps a family's widths is marked so, and an entry with others says why they were picked", () => {
  const { fonts } = require("../skills/easyfontkit/scripts/data/lookalikes.json");
  for (const entry of fonts) {
    const metric = entry.metric || [];
    for (const id of metric) assert.ok(entry.free.includes(id), `${entry.names[0]}: ${id}`);
    if (/metric-compatible|keeps .*widths/.test(entry.basis)) assert.ok(metric.length, `${entry.names[0]} keeps widths`);
    if (metric.length && entry.free.some((id) => !metric.includes(id))) assert.ok(entry.basisWithoutMetric, `${entry.names[0]} says why`);
  }
});

test("a font stack that names a free family is matched with that family", () => {
  assert.deepEqual(families(freeMatches({ names: ["-apple-system", "Segoe UI", "Roboto"], stack: true })), ["Inter"], "the system font comes first");
  assert.deepEqual(families(freeMatches({ names: ["Inter", "system-ui"], stack: true })), ["Inter"]);
  assert.doesNotMatch(freeMatches({ names: ["Inter"] })[0].basis, /stack names it/, "a font's own name is looked up only in a stack");
});

test("any other font is matched on its proportions, among text fonts of its kind", () => {
  const sans = freeMatches({ names: ["Acme Grotesk"], category: "sans", metrics: { xHeight: 0.523, capHeight: 0.718, lowercaseWidth: 0.507 } });
  assert.equal(sans.length, 3);
  for (const match of sans) {
    const font = FONTS.find((f) => f.id === match.id);
    assert.equal(font.category, "sans");
    assert.equal(font.script, "", `${match.family} is made for Latin first`);
    assert.equal(font.display, 0);
    assert.match(match.basis, /^close in proportions: x-height /);
    assert.ok(Math.abs(font.xHeight - 0.523) < 0.03, `${match.family} has a near x-height`);
  }
  const mono = freeMatches({ names: ["Acme Mono"], category: "mono", metrics: { xHeight: 0.518, capHeight: 0.68, lowercaseWidth: 0.6 } });
  for (const match of mono) assert.equal(FONTS.find((f) => f.id === match.id).monospace, 1);
  const serif = freeMatches({ names: ["Acme Text"], category: "serif", metrics: { xHeight: 0.47, capHeight: 0.664, lowercaseWidth: 0.491 } });
  for (const match of serif) assert.doesNotMatch(match.family, /Slab/, `${match.family} is not a slab serif`);
  for (const match of serif) assert.equal(FONTS.find((f) => f.id === match.id).slab, 0, `${match.family} is not filed as a slab serif`);
});

test("a name's key keeps the letters, marks and digits of every script in lower case, drops only the accents of a Latin or a Greek letter, and ends composed: names in other scripts are told apart, a name written composed or decomposed has one key, and no key of the catalog changes", () => {
  const { key, words } = require("../skills/easyfontkit/scripts/lib/match");
  const k = (name) => key(words(name));
  // 0.1.6's key, which kept a to z and 0 to 9 only.
  const ascii = (name) =>
    words(name)
      .join("")
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
  const { fonts } = require("../skills/easyfontkit/scripts/data/lookalikes.json");
  const catalog = [...FONTS.map((font) => font.family), ...fonts.flatMap((entry) => entry.names)];
  assert.ok(catalog.length > 2000);
  for (const name of catalog) assert.equal(k(name), ascii(name), name);
  // Names of ASCII letters and digits, and of Latin letters with accents,
  // as 0.1.6 keyed them.
  for (const name of ["Inter Variable", "SFMono-Regular", "Söhne VF", "Café Sans", "Cafe Sans", "Ångström", "Việt Sans", "ＡＢＣ", "ﬁne"]) assert.equal(k(name), ascii(name), name);
  assert.equal(k("Café Sans"), k("Cafe Sans"));
  // Names in other scripts, which all had the empty key, and names a mark
  // tells apart there.
  assert.equal(k("思源黑体"), "思源黑体");
  assert.notEqual(k("思源黑体"), k("思源宋体"));
  assert.notEqual(k("思源黑体 CN"), k("思源宋体 CN"));
  for (const [a, b] of [
    ["か", "が"],
    ["กิน", "กัน"],
    ["и", "й"],
  ]) {
    assert.notEqual(k(a), k(b), `${a} and ${b}`);
  }
  // Composed or decomposed, one key, written composed: Hangul as syllables.
  for (const name of ["한글 고딕", "が", "й", "Ελληνικά", "Café", "Việt Sans"]) {
    assert.equal(k(name.normalize("NFD")), k(name.normalize("NFC")), name);
    assert.equal(k(name), k(name).normalize("NFC"), name);
  }
  assert.equal(k("한글 고딕"), "한글고딕");
  // A Latin letter that does not come apart into a letter and a mark is
  // kept, where 0.1.6 dropped it. ß and ı are written as the small form of
  // their capitals, SS and I, as the key of a name is that of its capitals.
  assert.deepEqual(["Straße", "Łódź", "Kırmızı", "Ørsted"].map(k), ["strasse", "łodz", "kirmizi", "ørsted"]);
  // A name of symbols only still has the empty key: families.js gives it
  // an id of its own.
  assert.equal(k("★"), "");
  // A name with letters outside ASCII no longer finds the catalog's family
  // of its ASCII part, which 0.1.6 found and called open; one in ASCII still
  // does.
  for (const name of ["Roboto 中文", "Inter Кириллица", "Open Sans Ελληνικά"]) {
    assert.equal(lookup(name), null, name);
    assert.equal(cleanName(name), name, name);
  }
  assert.equal(lookup("Roboto Bold").family, "Roboto");
});

test("a Greek name with no accent has one key in capitals and in lower case, as a key writes the final sigma as σ, and a spacing accent written for an apostrophe goes with the space it comes apart into, as a mark after a symbol of the Greek script goes with that symbol, so a name keyed again keeps its key, where ΟΔΟΣ ΣΑΝΣ and Οδος Σανς both had the empty key, as every name written wholly in another script did", () => {
  const { key, words } = require("../skills/easyfontkit/scripts/lib/match");
  const k = (name) => key(words(name));
  // Lower case writes Σ as ς only at the end of the text.
  assert.equal(k("ΟΔΟΣ ΣΑΝΣ"), "οδοσσανσ");
  assert.equal(k("Οδος Σανς"), "οδοσσανσ");
  assert.equal(k("ς"), k("Σ"));
  // ´ and ¨ come apart into a space and a mark; the mark then stands after
  // the letter before the space.
  for (const name of ["Acme´s Sans", "Acme¨s Sans", "Acme’s Sans", "Acme's Sans"]) assert.equal(k(name), "acmessans", name);
  // A mark that ends up after a letter of another script stays: ゛ written
  // on its own after か is the mark of が.
  assert.equal(k("か゛"), "が");
  assert.notEqual(k("か゛"), k("か"));
  // A mark after a symbol of the Greek script goes with the symbol, and
  // does not come to stand after the Cyrillic letter before it.
  assert.equal(key(["\u0436\u0375\u0301"]), "\u0436");
  // A key is its own key, so a name read once from a file and once from its
  // key is one family. a'́b is one of the names: a key that kept the mark
  // after its apostrophe would give it the key áb, whose own key is ab, the
  // apostrophe gone and the mark standing after the a. 0.1.6 keyed a'́b as
  // ab both times, as a key kept a to z and 0 to 9 only.
  const { fonts } = require("../skills/easyfontkit/scripts/data/lookalikes.json");
  for (const name of [...FONTS.map((font) => font.family), ...fonts.flatMap((entry) => entry.names), "a'́b", "Acme´s Sans", "ΟΔΟΣ ΣΑΝΣ", "Café", "思源黑体 CN", "한글 고딕", "ﬁne"]) assert.equal(k(k(name)), k(name), name);
});

test("a Greek name has one key in lower case, with its accents, and in capitals, which Greek writes without them, as the marks after a Greek letter go as those after a Latin letter do, where Ελληνικά and ΕΛΛΗΝΙΚΑ both had the empty key, as every name written wholly in another script did; the marks after a letter of another script stay", () => {
  const { key, words } = require("../skills/easyfontkit/scripts/lib/match");
  const k = (name) => key(words(name));
  for (const [lower, capitals, keyed] of [
    ["Ελληνικά", "ΕΛΛΗΝΙΚΑ", "ελληνικα"],
    ["Αθήνα", "ΑΘΗΝΑ", "αθηνα"],
    ["Ελληνικός Σανς", "ΕΛΛΗΝΙΚΟΣ ΣΑΝΣ", "ελληνικοσσανσ"],
    ["Γραμματοσειρά", "ΓΡΑΜΜΑΤΟΣΕΙΡΑ", "γραμματοσειρα"],
    // Breathings, as polytonic Greek writes them.
    ["Ὀδός", "ΟΔΟΣ", "οδοσ"],
    // Capitals write a dialytika where lower case has an accent.
    ["Ρολόι", "ΡΟΛΟΪ", "ρολοι"],
  ]) {
    assert.equal(k(lower), keyed, lower);
    assert.equal(k(lower.normalize("NFD")), keyed, lower);
    assert.equal(k(capitals), keyed, capitals);
  }
  // A tonos written on its own after the space, which comes apart into a
  // space and a mark: once the space has gone the mark stands after the
  // Greek letter and goes too, so a key keyed again keeps itself.
  assert.equal(k("Οδός ΄Σανς"), "οδοσσανσ");
  for (const name of ["Οδός ΄Σανς", "Ἀθηνᾶς Serif", "ΡΟΛΟΪ"]) assert.equal(k(k(name)), k(name), name);
  for (const [a, b] of [
    ["и", "й"],
    ["क", "कि"],
    ["กิน", "กัน"],
    ["か", "が"],
  ]) {
    assert.notEqual(k(a), k(b), `${a} and ${b}`);
  }
});

test("every letter has the key of its capitals and of its small form, as the key writes the iota subscript as ι, ß as ss, ς as σ, ı as i and the Old Cyrillic forms ᲀ to ᲈ as their letters, where Weiß Antiqua and WEISS ANTIQUA, Kırmızı Sans and KIRMIZI SANS were two families each and ᾠδή and ὨΙΔΉ had the empty key", () => {
  const { key, words } = require("../skills/easyfontkit/scripts/lib/match");
  const k = (name) => key(words(name));
  // Every code point that is a letter whose capitals or small form differ
  // from it: 2952 of them in Unicode 17, which Node 22.22.1 has. Lower case
  // alone would leave 77 of them keyed apart from their capitals or their
  // small form, and lower case with ς written as σ 74. The 63 Greek letters
  // with an iota subscript or a prosgegrammeni (ᾀ to ᾯ, ᾲ to ᾷ, ᾼ, ῂ to ῇ,
  // ῌ, ῲ to ῷ, ῼ), whose capitals write the iota as a letter: with lower
  // case alone ᾳ is keyed α and its capitals ΑΙ αι. ß, whose capitals are
  // SS. The dotless ı, whose capital is I. The nine Old Cyrillic forms ᲀ to
  // ᲈ, the rounded ve, the long-legged de, the narrow o, the wide es, the
  // tall te, the three-legged te, the tall hard sign, the tall yat and the
  // unblended uk, whose capitals are В, Д, О, С, Т, Т, Ъ, Ѣ and Ꙋ.
  // CaseFolding.txt writes them ι, ss, в, д, о, с, т, т, ъ, ѣ and ꙋ, as the
  // key does now; it leaves ı as it is, and the key writes it i, as I is i
  // in lower case and İ loses its dot as a mark after a Latin letter. Those
  // are the 74. The other three are the final sigma ς, whose capital Σ is σ
  // in lower case but at the end of a word, and the lunate sigma ϲ and its
  // capital Ϲ, which NFKD writes as ς and Σ. The key writes ς as σ, as
  // CaseFolding.txt does, so all three are σ.
  const apart = [];
  for (let point = 0; point <= 0x10ffff; point++) {
    if (point >= 0xd800 && point <= 0xdfff) continue;
    const letter = String.fromCodePoint(point);
    if (!/\p{L}/u.test(letter)) continue;
    const capitals = letter.toUpperCase();
    const small = letter.toLowerCase();
    if (capitals === letter && small === letter) continue;
    if (k(capitals) !== k(letter) || k(small) !== k(letter)) apart.push(`${letter} ${k(letter)}, ${capitals} ${k(capitals)}, ${small} ${k(small)}`);
  }
  assert.deepEqual(apart, []);
  // The names of the findings, as people write them and decomposed, and
  // their keys keyed again.
  for (const [names, keyed] of [
    [["ᾠδή", "ὨΙΔΉ", "ὨΙΔΗ", "ᾨΔΗ"], "ωιδη"],
    [["Θρᾴκη", "ΘΡΑΙΚΗ"], "θραικη"],
    [["Weiß Antiqua", "WEISS ANTIQUA", "Weiss Antiqua", "WEIẞ ANTIQUA"], "weissantiqua"],
    [["Kırmızı Sans", "KIRMIZI SANS", "Kirmizi Sans"], "kirmizisans"],
  ]) {
    for (const name of names) {
      assert.equal(k(name), keyed, name);
      assert.equal(k(name.normalize("NFD")), keyed, name);
      assert.equal(k(k(name)), keyed, name);
    }
  }
  // A letter whose capital gives it back in lower case keeps its key: ł and
  // ø stay, and so do the marks after a letter of another script.
  assert.deepEqual(["Łódź", "Ørsted", "й", "が"].map(k), ["łodz", "ørsted", "й", "が"]);
  // A name finds in the catalog, whose names are all in ASCII, what its
  // capitals find: "Fıra Sans" finds Fira Sans, as "FIRA SANS" did, where it
  // found nothing.
  assert.deepEqual(["Fıra Sans", "FIRA SANS", "Aßistant"].map((name) => lookup(name) && lookup(name).family), ["Fira Sans", "Fira Sans", "Assistant"]);
});

// The marks after a digit 0 to 9 go as those after a Latin letter do, and so
// do those after a digit NFKD writes as one of 0 to 9, as ¹ or １. The iota
// subscript after a digit, with an accent after it, as in "Acme1" with
// U+0345 and U+0301, comes after the accent once NFKD has put the two in
// order. A key that kept the marks after a digit would keep that accent
// after the 1, while the capitals write the iota as Ι, after which the
// accent goes: the name would be keyed acme1, U+0301 and ι, and its capitals
// acme1ι, two families. In 0.1.6 both were keyed acme1, as a key kept a to z
// and 0 to 9 only. A digit of another script keeps its marks, as the letters
// of its script keep theirs.
test("the marks after a digit 0 to 9 go as those after a Latin letter do, so a name with the iota subscript and an accent after a digit has the key of its capitals, where both were keyed acme1, as a key kept a to z and 0 to 9 only; a digit of another script keeps its marks", () => {
  const { key, words } = require("../skills/easyfontkit/scripts/lib/match");
  const k = (name) => key(words(name));
  for (const [name, capitals, keyed] of [
    ["Acme1\u0345\u0301", "ACME1\u0399\u0301", "acme1\u03b9"],
    ["Acme1\u0345\u0301 Sans", "ACME1\u0399\u0301 SANS", "acme1\u03b9sans"],
    ["Acme\u00b9\u0345\u0301", "ACME\u00b9\u0399\u0301", "acme1\u03b9"],
    ["Acme\uff11\u0345\u0342", "ACME\uff11\u0399\u0342", "acme1\u03b9"],
  ]) {
    assert.equal(k(name), keyed, name);
    assert.equal(k(capitals), keyed, capitals);
    assert.equal(k(name.toUpperCase()), keyed, name);
    assert.equal(k(k(name)), keyed, name);
  }
  // A mark after a digit with no iota goes too, and the key is the one 0.1.6
  // gave, which kept a to z and 0 to 9 only.
  assert.equal(k("Acme1\u0301"), "acme1");
  // A digit of another script keeps its marks: the Arabic-Indic ١ and the
  // Devanagari १.
  assert.equal(k("\u0661\u0301"), "\u0661\u0301");
  assert.equal(k("\u0967\u0301"), "\u0967\u0301");
});

test("a font that cannot be measured gets a plain free font of its kind, and says so", () => {
  const [only] = freeMatches({ names: ["Acme Mono"], category: "mono" });
  assert.equal(only.family, "JetBrains Mono");
  assert.match(only.basis, /could not be measured/);
});
