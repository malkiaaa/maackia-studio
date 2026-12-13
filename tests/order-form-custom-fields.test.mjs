import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const configMatch = html.match(/\/\* ORDER_FORM_CONFIG_START \*\/([\s\S]*?)\/\* ORDER_FORM_CONFIG_END \*\//);
const runtimeMatch = html.match(/\/\* ORDER_FORM_RUNTIME_START \*\/([\s\S]*?)\/\* ORDER_FORM_RUNTIME_END \*\//);
assert.ok(configMatch, "order form config markers must exist");
assert.ok(runtimeMatch, "order form runtime markers must exist");
const api = vm.runInNewContext("(function () {" + configMatch[1] + runtimeMatch[1] + "\nreturn { DEFAULT_ORDER_FORM, normalizeOrderForm, orderFormCustomFields, validateOrderCustomField, pruneEmptyCustomValues, parseCustomFieldKey }; })()", { URL });
const plain = (value) => JSON.parse(JSON.stringify(value));
const custom = (id, type, options = {}) => ({ id, type, custom: true, label: { en: options.en || id, id: options.idLabel || options.en || id }, required: options.required === true, visible: options.visible !== false });
const normalize = (entries) => api.normalizeOrderForm({ steps: Object.entries(entries).map(([id, fields]) => ({ id, fields })) });

test("orderFormCustomFields returns only visible supported types in rendered steps", () => {
  const config = normalize({
    client: [custom("short", "text"), custom("long", "textarea"), custom("url", "link"), custom("hidden", "text", { visible: false }), custom("image", "image")],
    details: [custom("extra", "text")],
    review: [custom("reviewx", "text")], addons: [custom("addonx", "text")], license: [custom("licensex", "text")]
  });
  assert.deepEqual(Array.from(api.orderFormCustomFields(config, "client"), (field) => field.id), ["short", "long", "url"]);
  assert.deepEqual(Array.from(api.orderFormCustomFields(config), (field) => field.id), ["short", "long", "url", "extra"]);
  for (const step of ["addons", "license", "review", "unknown"]) assert.equal(api.orderFormCustomFields(config, step).length, 0, step + " ignored");
  assert.equal(api.orderFormCustomFields(config, "client").some((field) => field.type === "image"), false);
  assert.equal(api.orderFormCustomFields(config, "client").some((field) => field.id === "hidden"), false);
});

test("validateOrderCustomField handles required values and localized messages", () => {
  const field = { custom: true, type: "text", required: true, maxLength: 200 };
  assert.equal(api.validateOrderCustomField(field, "", "en"), "This field is required.");
  assert.equal(api.validateOrderCustomField(field, "   ", "id"), "Field ini wajib diisi.");
  assert.equal(api.validateOrderCustomField(field, "provided", "en"), "");
  assert.equal(api.validateOrderCustomField({ ...field, required: false }, "", "id"), "");
});

test("link fields accept only bounded absolute HTTP(S) URLs", () => {
  const field = { custom: true, type: "link", required: false, maxLength: 500 };
  assert.equal(api.validateOrderCustomField(field, "https://example.com", "en"), "");
  assert.equal(api.validateOrderCustomField(field, "http://example.com/path", "id"), "");
  for (const value of ["javascript:alert(1)", "data:text/html,x", "ftp://x", "//host"]) {
    assert.equal(api.validateOrderCustomField(field, value, "en"), "Enter a link starting with http:// or https://.", value);
  }
  const tooLong = "https://" + "a".repeat(493);
  assert.equal(api.validateOrderCustomField(field, tooLong, "id"), "Maksimal 500 karakter.");
  assert.equal(api.validateOrderCustomField(field, "javascript:alert(1)", "id"), "Masukkan tautan yang diawali http:// atau https://.");
});

test("text and textarea enforce normalized maximum lengths in EN and ID", () => {
  const text = { custom: true, type: "text", required: false, maxLength: 200 };
  const area = { custom: true, type: "textarea", required: false, maxLength: 800 };
  assert.equal(api.validateOrderCustomField(text, "x".repeat(200), "en"), "");
  assert.equal(api.validateOrderCustomField(text, "x".repeat(201), "en"), "Please use no more than 200 characters.");
  assert.equal(api.validateOrderCustomField(text, "x".repeat(201), "id"), "Maksimal 200 karakter.");
  assert.equal(api.validateOrderCustomField(area, "x".repeat(800), "en"), "");
  assert.equal(api.validateOrderCustomField(area, "x".repeat(801), "id"), "Maksimal 800 karakter.");
  assert.equal(api.validateOrderCustomField(area, "x".repeat(801), "en"), "Please use no more than 800 characters.");
});

test("pruneEmptyCustomValues removes empty, hidden and non-rendered custom values only", () => {
  const config = normalize({
    client: [custom("empty", "text"), custom("filled", "textarea"), custom("hidden", "text", { visible: false })],
    addons: [custom("addon", "text")], review: [custom("review", "text")]
  });
  const keys = Object.fromEntries(config.steps.flatMap((step) => step.fields.filter((field) => field.custom).map((field) => [field.id, field.key])));
  const form = { name: "Keep built-in", [keys.empty]: "   ", [keys.filled]: "Keep custom", [keys.hidden]: "drop hidden", [keys.addon]: "drop addon", [keys.review]: "drop review" };
  const pruned = api.pruneEmptyCustomValues(form, config);
  assert.equal(pruned.name, "Keep built-in");
  assert.equal(pruned[keys.filled], "Keep custom");
  for (const id of ["empty", "hidden", "addon", "review"]) assert.equal(Object.prototype.hasOwnProperty.call(pruned, keys[id]), false, id + " pruned");
  assert.equal(form[keys.hidden], "drop hidden", "input form not mutated");
});

test("parseCustomFieldKey parses IDs and preserves labels after the first separator", () => {
  assert.deepEqual(plain(api.parseCustomFieldKey("cf_abc123__Nickname")), { id: "abc123", label: "Nickname" });
  assert.deepEqual(plain(api.parseCustomFieldKey("cf_abc123__Preferred__display__name")), { id: "abc123", label: "Preferred__display__name" });
  assert.equal(api.parseCustomFieldKey("name"), null);
  assert.equal(api.parseCustomFieldKey("cf___"), null);
});

test("OrderDetail renders historical cf_ labels safely without HTML injection", () => {
  const start = html.indexOf("function OrderDetail(");
  const end = html.indexOf("\nfunction ", start + 10);
  assert.ok(start >= 0 && end > start, "OrderDetail component found");
  const detail = html.slice(start, end);
  assert.match(detail, /key\.startsWith\("cf_"\)/);
  assert.match(detail, /parseCustomFieldKey\(key\)/);
  assert.match(detail, /rel="noopener noreferrer"/);
  assert.match(detail, /target="_blank"/);
  assert.match(detail, /safeHttpUrl\(text\)/);
  assert.doesNotMatch(detail, /dangerouslySetInnerHTML/);
  assert.match(detail, /Additional fields/);
  assert.match(detail, /Isian tambahan/);
});

test("default order form has zero custom fields in every step", () => {
  const config = api.normalizeOrderForm(undefined);
  for (const step of config.steps) assert.equal(api.orderFormCustomFields(config, step.id).length, 0, step.id + " default custom fields");
  assert.deepEqual(plain(config), plain(api.DEFAULT_ORDER_FORM));
});

test("custom validation is integrated into per-step and whole-form validation paths", () => {
  const validatorStart = html.indexOf("  const validateConfiguredFields = (errors, stepId) =>");
  const validatorEnd = html.indexOf("  const check = (n) =>", validatorStart);
  assert.ok(validatorStart >= 0 && validatorEnd > validatorStart);
  const validator = html.slice(validatorStart, validatorEnd);
  assert.match(validator, /orderFormCustomFields\(orderForm, stepId\)/);
  assert.match(validator, /validateOrderCustomField\(field, f\[field\.key\], lang\)/);
  const checkStart = html.indexOf("  const check = (n) =>");
  const checkEnd = html.indexOf("  const next = () =>", checkStart);
  assert.match(html.slice(checkStart, checkEnd), /validateConfiguredFields\(e, ORDER_FORM_STEP_IDS\[n\]\)/);
  const allStart = html.indexOf("  const validateAll = () =>");
  const allEnd = html.indexOf("  const submit = async () =>", allStart);
  assert.match(html.slice(allStart, allEnd), /validateConfiguredFields\(e\)/);
  assert.match(html.slice(allStart, allEnd), /orderFormFirstErrorStep\(e, orderForm\)/);
});

test("public form renders custom fields at the end of all five supported steps", () => {
  const bodyStart = html.indexOf("  const body = [");
  const bodyEnd = html.indexOf("\n  ];\n  return (", bodyStart);
  const body = html.slice(bodyStart, bodyEnd);
  for (const step of ["client", "details", "references", "deadline", "display"]) assert.ok(body.includes('customFields("' + step + '")'), step + " custom fields rendered");
  assert.match(html, /placeholder="https:\/\/\.\.\." maxLength=\{500\}/);
  assert.match(html, /maxLength=\{field\.type === "textarea" \? 800 : 200\}/);
});

test("submit prunes only custom values before Store.create", () => {
  assert.match(html, /Store\.create\(pruneEmptyCustomValues\(form, orderForm\), s, c\)/);
});
