import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const match = html.match(/\/\* ORDER_FORM_CONFIG_START \*\/([\s\S]*?)\/\* ORDER_FORM_CONFIG_END \*\//);
assert.ok(match, "order form config block markers must exist");
const helpers = vm.runInNewContext("(function () {" + match[1] + "\nreturn { DEFAULT_ORDER_FORM, normalizeOrderForm, customFieldKey, safeHttpUrl }; })()", { URL });
const { DEFAULT_ORDER_FORM, normalizeOrderForm, customFieldKey, safeHttpUrl } = helpers;
const plain = (value) => JSON.parse(JSON.stringify(value));
const keys = (config) => config.steps.flatMap((step) => step.fields.map((field) => field.key));

test("default model has eight stable steps and every F0 key", () => {
  assert.deepEqual(Array.from(DEFAULT_ORDER_FORM.steps, (step) => step.id), ["client", "details", "references", "addons", "license", "deadline", "display", "review"]);
  assert.deepEqual(Array.from(keys(DEFAULT_ORDER_FORM)).sort(), ["name","email","username","ig","x","tt","yt","other","want","chars","cname","lore","pers","pose","mood","style","bg","extra","files","urls","tier","addons","license","deadline","rush","platform","commNote","display","more","tos"].sort());
  // `type` is intentionally excluded: the public form uses `tier` for Commission type.
  assert.ok(!keys(DEFAULT_ORDER_FORM).includes("type"));
  assert.equal(DEFAULT_ORDER_FORM.steps.length, 8);
});

test("default config normalizes identically and preserves full display consent labels", () => {
  const normalized = normalizeOrderForm(plain(DEFAULT_ORDER_FORM));
  assert.equal(JSON.stringify(normalized), JSON.stringify(DEFAULT_ORDER_FORM));
  const display = DEFAULT_ORDER_FORM.steps.find((step) => step.id === "display").fields.find((field) => field.key === "display");
  const normalizedDisplay = normalized.steps.find((step) => step.id === "display").fields.find((field) => field.key === "display");
  assert.equal(display.label.en.length, 71);
  assert.equal(display.label.id.length, 112);
  assert.equal(normalizedDisplay.label.en, display.label.en);
  assert.equal(normalizedDisplay.label.id, display.label.id);
});

test("undefined, malformed, and partial configs normalize without throwing", () => {
  assert.deepEqual(plain(normalizeOrderForm(undefined)), plain(DEFAULT_ORDER_FORM));
  assert.deepEqual(plain(normalizeOrderForm(null)), plain(DEFAULT_ORDER_FORM));
  assert.deepEqual(plain(normalizeOrderForm({ steps: "broken" })), plain(DEFAULT_ORDER_FORM));
  const partial = normalizeOrderForm({ version: 99, steps: [{ id: "client", fields: [{ key: "username", visible: false, label: { en: "Alias" } }] }] });
  const username = partial.steps[0].fields.find((field) => field.key === "username");
  assert.equal(username.label.en, "Alias");
  assert.equal(username.visible, false);
  assert.equal(partial.version, 1);
});

test("core fields are restored and cannot be hidden or made optional", () => {
  const raw = { steps: [{ id: "client", fields: [{ key: "name", visible: false, required: false }] }, { id: "review", fields: [] }] };
  const normalized = normalizeOrderForm(raw);
  for (const key of ["name", "email", "want", "tier", "chars", "addons", "license", "display", "tos"]) {
    const field = normalized.steps.flatMap((step) => step.fields).find((item) => item.key === key);
    assert.ok(field, key + " must be restored");
    assert.equal(field.visible, true, key + " must remain visible");
    assert.equal(field.required, true, key + " must remain required");
  }
});

test("labels and choices are bounded; bg retains at least two choices", () => {
  const long = "x".repeat(100);
  const veryLong = "y".repeat(300);
  const raw = { steps: [{ id: "details", fields: [
    { key: "bg", label: { en: long, id: long }, options: [long, "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen"] },
    { key: "want", label: { en: veryLong, id: veryLong } },
    { custom: true, id: "boundedlbl", type: "text", label: { en: long, id: long } },
    { custom: true, id: "longcustomidX", type: "text", label: { en: "Long ID", id: "ID panjang" } }
  ] }] };
  const normalized = normalizeOrderForm(raw);
  const bg = normalized.steps[1].fields.find((field) => field.key === "bg");
  const builtin = normalized.steps[1].fields.find((field) => field.key === "want");
  const custom = normalized.steps[1].fields.find((field) => field.custom && field.id === "boundedlbl");
  const truncatedId = normalized.steps[1].fields.find((field) => field.custom && field.id === "longcustomid");
  assert.equal(bg.label.en.length, 100);
  assert.equal(builtin.label.en.length, 200);
  assert.equal(builtin.label.id.length, 200);
  assert.equal(custom.label.en.length, 60);
  assert.equal(custom.label.id.length, 60);
  assert.ok(truncatedId, "custom IDs longer than 12 characters are retained after truncation");
  assert.equal(truncatedId.id.length, 12);
  assert.equal(truncatedId.id, "longcustomid");
  assert.equal(bg.options.length, 12);
  assert.ok(bg.options.every((option) => option.length <= 60));
  const invalidBg = normalizeOrderForm({ steps: [{ id: "details", fields: [{ key: "bg", options: ["Only one"] }] }] });
  assert.ok(invalidBg.steps[1].fields.find((field) => field.key === "bg").options.length >= 2);
});

test("at most ten custom fields per step and unsupported image fields are discarded", () => {
  const custom = Array.from({ length: 12 }, (_, index) => ({ custom: true, id: "field" + index, type: index === 11 ? "image" : "text", label: { en: "Custom " + index, id: "Kustom " + index } }));
  const normalized = normalizeOrderForm({ steps: [{ id: "client", fields: custom }] });
  const accepted = normalized.steps[0].fields.filter((field) => field.custom);
  assert.equal(accepted.length, 10);
  assert.ok(accepted.every((field) => field.type === "text"));
  assert.ok(!accepted.some((field) => field.type === "image"));
});

test("duplicate custom IDs are discarded, including across different steps", () => {
  const sameStep = normalizeOrderForm({ steps: [{ id: "client", fields: [
    { custom: true, id: "duplicate", type: "text", label: { en: "First", id: "Pertama" } },
    { custom: true, id: "duplicate", type: "textarea", label: { en: "Second", id: "Kedua" } }
  ] }] });
  const clientCustom = sameStep.steps[0].fields.filter((field) => field.custom);
  assert.equal(clientCustom.length, 1);
  assert.equal(clientCustom[0].label.en, "First");

  const acrossSteps = normalizeOrderForm({ steps: [
    { id: "client", fields: [{ custom: true, id: "shared", type: "text", label: { en: "First step", id: "Langkah pertama" } }] },
    { id: "details", fields: [{ custom: true, id: "shared", type: "text", label: { en: "Second step", id: "Langkah kedua" } }] }
  ] });
  assert.equal(acrossSteps.steps[0].fields.filter((field) => field.custom).length, 1);
  assert.equal(acrossSteps.steps[1].fields.filter((field) => field.custom).length, 0);
});

test("custom field keys are sanitized and never exceed 80 characters", () => {
  const key = customFieldKey({ id: "a".repeat(40) + "<script>", label: { en: "Name\u0000 / <b>" + "Z".repeat(90) } });
  assert.ok(key.startsWith("cf_"));
  assert.ok(key.length <= 80);
  assert.doesNotMatch(key, /[\u0000-\u001f\u007f-\u009f<>/]/);
});

test("safeHttpUrl permits only bounded HTTP and HTTPS URLs", () => {
  assert.equal(safeHttpUrl("https://example.com/path"), "https://example.com/path");
  assert.equal(safeHttpUrl("http://example.com"), "http://example.com");
  for (const value of ["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "ftp://example.com", "//host", "", "   "]) assert.equal(safeHttpUrl(value), null, value);
  assert.equal(safeHttpUrl("https://example.com/" + "a".repeat(500)), null);
});
