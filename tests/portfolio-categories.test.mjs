import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const helperSource = html.match(/function validatePortfolioCategoryName\([\s\S]*?\n\}/)?.[0];
assert.ok(helperSource, "shared category validator must exist");
const validate = vm.runInNewContext("(" + helperSource + ")");

test("category labels are trimmed before use", () => {
  assert.equal(validate("  Character Art  ", []).label, "Character Art");
  assert.equal(validate("  Character Art  ", []).error, "");
});

test("category labels reject blank, over-40-character, and case-insensitive duplicates", () => {
  assert.match(validate("   ", []).error, /required|wajib/i);
  assert.match(validate("x".repeat(41), []).error, /40/);
  assert.match(validate("vTuBeR", [{ label: "VTuber" }]).error, /already exists|sudah ada/i);
  assert.equal(validate("VTuber 2", [{ label: "VTuber" }]).error, "");
});

test("All images assigns a new category and artwork category in one state update", () => {
  const start = html.indexOf("function MediaPanel()");
  const end = html.indexOf("function ContactPanel()", start);
  const panel = html.slice(start, end);
  assert.match(panel, /label=\{lang === "id" \? "Kategori" : "Category"\}/);
  assert.match(panel, /site\.categories\.map\(\(category\)/);
  assert.match(panel, /n\.categories\.push\(category\);[\s\S]*?artwork\.category = category\.id/);
  assert.doesNotMatch(panel, /sets\(\["artworks",\s*i,\s*"title"\]\)/);
  assert.match(panel, /Edit judul di Gallery/);
  assert.match(panel, /Edit title in Gallery/);
});

test("Gallery category deletion counts both artworks and services", () => {
  const start = html.indexOf("function GalleryPanel()");
  const end = html.indexOf("const parsePrice", start);
  const panel = html.slice(start, end);
  assert.match(panel, /site\.artworks\.filter\(\(a\) => a\.category === c\.id\)\.length/);
  assert.match(panel, /site\.services\.filter\(\(service\) => service\.category === c\.id\)\.length/);
  assert.match(panel, /used === 0 \?/);
  assert.match(panel, /disabled title="Move its artworks first"/);
});

test("Gallery category creation uses the same validation and the existing site state", () => {
  const start = html.indexOf("function GalleryPanel()");
  const end = html.indexOf("const parsePrice", start);
  const panel = html.slice(start, end);
  assert.match(panel, /validatePortfolioCategoryName\(newCat, site\.categories, lang\)/);
  assert.match(panel, /n\.categories\.push\(\{ id: uid\("c"\), label: result\.label \}\)/);
});


test("GalleryPanel and MediaPanel both read lang from useCreator", () => {
  const galleryStart = html.indexOf("function GalleryPanel()");
  const galleryEnd = html.indexOf("const parsePrice", galleryStart);
  const gallery = html.slice(galleryStart, galleryEnd);
  const mediaStart = html.indexOf("function MediaPanel()");
  const mediaEnd = html.indexOf("function ContactPanel()", mediaStart);
  const media = html.slice(mediaStart, mediaEnd);
  assert.match(gallery, /const \{\s*site,\s*upd,\s*lang\s*\} = useCreator\(\)/);
  assert.match(media, /const \{[^}]*\blang\b[^}]*\} = useCreator\(\)/);
});

test("category validator returns localized Indonesian and English errors", () => {
  assert.equal(validate("   ", [], "id").error, "Nama kategori wajib diisi.");
  assert.equal(validate("   ", [], "en").error, "Category name is required.");
  assert.equal(validate("x".repeat(41), [], "id").error, "Maksimal 40 karakter.");
  assert.equal(validate("x".repeat(41), [], "en").error, "Maximum 40 characters.");
  assert.equal(validate("vTuBeR", [{ label: "VTuber" }], "id").error, "Kategori tersebut sudah ada.");
  assert.equal(validate("vTuBeR", [{ label: "VTuber" }], "en").error, "That category already exists.");
});
