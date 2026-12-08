import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const start = html.indexOf("/* Commission reference file classification and client-side upload limits. */");
const end = html.indexOf("function Sum(", start);
assert.ok(start >= 0 && end > start, "commission file helper block must exist");
const helpers = html.slice(start, end);
const api = vm.runInNewContext(helpers + "\n({ COMMISSION_FILE_LIMITS, commissionFileKind, commissionFileCounts, planCommissionFileUploads, removeCommissionFileById })");

const file = (name, type = "image/png", size = 1024, extra = {}) => ({ id: name, name, type, size, ...extra });

test("legacy files and unexpected kind values safely classify as general references", () => {
  assert.equal(api.commissionFileKind(file("legacy.png")), "reference");
  assert.equal(api.commissionFileKind(file("odd.png", "image/png", 10, { kind: "unexpected" })), "reference");
  assert.equal(api.commissionFileKind(file("pose.png", "image/png", 10, { kind: "pose" })), "pose");
});

test("pose and general file caps are enforced before upload planning", () => {
  const poses = Array.from({ length: 5 }, (_, i) => file("p" + i, "image/png", 10, { kind: "pose" }));
  const posePlan = api.planCommissionFileUploads(poses, [file("p6")], "pose");
  assert.equal(posePlan.accepted.length, 0);
  assert.equal(posePlan.rejected[0].reason, "pose");

  const refs = Array.from({ length: 10 }, (_, i) => file("r" + i));
  const refPlan = api.planCommissionFileUploads(refs, [file("r11")], "reference");
  assert.equal(refPlan.accepted.length, 0);
  assert.equal(refPlan.rejected[0].reason, "reference");
});

test("total cap of 15 is enforced across both categories", () => {
  const existing = [
    ...Array.from({ length: 5 }, (_, i) => file("p" + i, "image/png", 10, { kind: "pose" })),
    ...Array.from({ length: 10 }, (_, i) => file("r" + i))
  ];
  const result = api.planCommissionFileUploads(existing, [file("extra")], "reference");
  assert.equal(result.accepted.length, 0);
  assert.equal(result.rejected[0].reason, "total");
  assert.deepEqual(JSON.parse(JSON.stringify(result.counts)), { pose: 5, reference: 10, total: 15 });
});

test("multi-select reserves only valid slots and rejects unsupported MIME and oversized files", () => {
  const result = api.planCommissionFileUploads([], [
    file("good.png"),
    file("bad.svg", "image/svg+xml"),
    file("large.png", "image/png", 10 * 1024 * 1024 + 1),
    file("good.pdf", "application/pdf")
  ], "pose");
  assert.deepEqual(Array.from(result.accepted, (item) => item.name), ["good.png", "good.pdf"]);
  assert.deepEqual(Array.from(result.rejected, (item) => item.reason), ["type", "size"]);
});

test("file removal matches the unique id, not filename or array position", () => {
  const files = [file("same.png", "image/png", 10, { id: "a", kind: "pose" }), file("same.png", "image/png", 10, { id: "b" })];
  assert.deepEqual(Array.from(api.removeCommissionFileById(files, "a"), (item) => item.id), ["b"]);
});

test("form upload is optional and the two upload areas assign their own kind", () => {
  assert.match(html, /onChange=\{\(e\) => pickFiles\(e, "pose"\)\}/);
  assert.match(html, /onChange=\{\(e\) => pickFiles\(e, "reference"\)\}/);
  const validateStart = html.indexOf("const validateAll = () =>", html.indexOf("function OrderFlow"));
  const validateEnd = html.indexOf("const submit = async", validateStart);
  const validate = html.slice(validateStart, validateEnd);
  assert.doesNotMatch(validate, /f\.files|poseFiles/);
});

test("pose files are separated from general references in Review and Creator Dashboard", () => {
  assert.match(html, /commissionFileCounts\(f\.files\)\.pose/);
  assert.match(html, /commissionFileKind\(fl\) === "pose"/);
  assert.match(html, /commissionFileKind\(fl\) === "reference"/);
  assert.match(html, /lang === "id" \? "Referensi pose" : "Pose references"/);
});

test("the 10 MB limit is shared and limits are client-side only", () => {
  assert.equal(api.COMMISSION_FILE_LIMITS.bytes, 10 * 1024 * 1024);
  assert.match(html, /planCommissionFileUploads\(plannedFiles, \[file\], kind\)/);
  assert.doesNotMatch(html, /commission-api\/index\.ts|create table|alter table/i);
});
