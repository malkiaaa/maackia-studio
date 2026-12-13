import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const configMatch = html.match(/\/\* ORDER_FORM_CONFIG_START \*\/([\s\S]*?)\/\* ORDER_FORM_CONFIG_END \*\//);
const runtimeMatch = html.match(/\/\* ORDER_FORM_RUNTIME_START \*\/([\s\S]*?)\/\* ORDER_FORM_RUNTIME_END \*\//);
assert.ok(configMatch, "order form config markers must exist");
assert.ok(runtimeMatch, "order form runtime markers must exist");
const api = vm.runInNewContext("(function () {" + configMatch[1] + runtimeMatch[1] + "\nreturn { DEFAULT_ORDER_FORM, normalizeOrderForm, resolveOrderFieldLabel, isOrderFieldVisible, orderFieldRequired, orderFieldError, orderFormFirstErrorStep }; })()", { URL });
const plain = (value) => JSON.parse(JSON.stringify(value));
const coreKeys = new Set(["name", "email", "want", "tier", "chars", "addons", "license", "display", "tos"]);
const defaultFields = api.DEFAULT_ORDER_FORM.steps.flatMap((step) => Array.from(step.fields));
const nonCoreFields = defaultFields.filter((field) => !field.core && !coreKeys.has(field.key));
const translationsMatch = html.match(/const PUBLIC_ID_TRANSLATIONS = (\{[\s\S]*?\n\});/);
assert.ok(translationsMatch, "the existing public Indonesian translation table must be found");
const translations = vm.runInNewContext("(" + translationsMatch[1].replace(/;$/, "") + ")");
const bodyStart = html.indexOf("  const body = [");
const bodyEnd = html.indexOf("\n  ];\n  return (", bodyStart);
assert.ok(bodyStart >= 0 && bodyEnd > bodyStart, "the eight public form step bodies must be found");
const formBody = html.slice(bodyStart, bodyEnd);

test("every built-in non-core model label matches the existing EN-to-ID table", () => {
  for (const field of nonCoreFields) {
    const expected = Object.prototype.hasOwnProperty.call(translations, field.label.en) ? translations[field.label.en] : field.label.en;
    assert.equal(field.label.id, expected, field.key + " Indonesian label must preserve current public translation");
  }
});

test("every non-core tx/radios call is visibility-guarded and reads its configured label", () => {
  const calls = Array.from(formBody.matchAll(/(tx|radios)\(\s*["']([^"']+)["']/g), (match) => ({ helper: match[1], key: match[2] }));
  for (const call of calls) {
    if (coreKeys.has(call.key)) continue;
    const pattern = new RegExp("\\{isOrderFieldVisible\\(orderForm,\\s*[\"']" + call.key + "[\"']\\)\\s*&&\\s*" + call.helper + "\\([\"']" + call.key + "[\"'],\\s*resolveOrderFieldLabel\\(orderForm,\\s*[\"']" + call.key + "[\"'],\\s*lang\\)");
    assert.match(formBody, pattern, call.key + " must be hidden by config and use the configured label");
  }
  assert.match(formBody, /isOrderFieldVisible\(orderForm, "deadline"\) && <Field label=\{resolveOrderFieldLabel\(orderForm, "deadline", lang\)\}/);
  assert.match(formBody, /isOrderFieldVisible\(orderForm, "pose"\) && <>[\s\S]*pickFiles\(e, "pose"\)[\s\S]*fileList\("pose"\)/);
  assert.match(formBody, /isOrderFieldVisible\(orderForm, "files"\) && <>[\s\S]*pickFiles\(e, "reference"\)[\s\S]*fileList\("reference"\)/);
  assert.match(formBody, /orderField\("bg"\)\?\.options/);
  assert.match(formBody, /ORDER_FORM_FIXED_OPTIONS\.rush/);
});

test("runtime helpers resolve default labels, visibility, required errors, and protected core fields", () => {
  const config = api.normalizeOrderForm(undefined);
  assert.equal(api.resolveOrderFieldLabel(config, "username", "en"), "Preferred username");
  assert.equal(api.resolveOrderFieldLabel(config, "username", "id"), "Username pilihan");
  const hidden = api.normalizeOrderForm({ steps: [{ id: "client", fields: [{ key: "username", visible: false, required: true }] }] });
  assert.equal(api.isOrderFieldVisible(hidden, "username"), false);
  assert.equal(api.orderFieldRequired(hidden, "username"), true);
  assert.equal(api.orderFieldError("", "en"), "This field is required.");
  assert.equal(api.orderFieldError("   ", "id"), "Field ini wajib diisi.");
  assert.equal(api.orderFieldError("provided", "en"), "");
  assert.equal(api.orderFieldError(["uploaded"], "id"), "");
  const core = api.normalizeOrderForm({ steps: [{ id: "client", fields: [{ key: "name", visible: false, required: false }] }] });
  assert.equal(api.isOrderFieldVisible(core, "name"), true);
  assert.equal(api.orderFieldRequired(core, "name"), false);
});

test("email validation keeps the original check(0) regex behavior", () => {
  const checkStart = html.indexOf("  const check = (n) =>");
  const checkEnd = html.indexOf("  const next = () =>", checkStart);
  const checkBody = html.slice(checkStart, checkEnd);
  const bs = String.fromCharCode(92);
  const originalEmailRegex = "/^" + bs + "S+@" + bs + "S+" + bs + "." + bs + "S+$/";
  assert.ok(checkBody.includes(originalEmailRegex), "check(0) must contain the exact original email regex");
  const match = checkBody.match(/if \(!\/(\^.*?\$)\/\.test\(f\.email\.trim\(\)\)\)/);
  assert.ok(match, "email regex literal must be extractable from check(0)");
  const emailPattern = new RegExp(match[1]);
  for (const value of ["a@b.co", "nama.x@domain.id"]) assert.equal(emailPattern.test(value), true, value + " must pass");
  for (const value of ["bad", "a@b", "a b@c.d"]) assert.equal(emailPattern.test(value), false, value + " must fail");
});

test("check and validateAll share visibility and required-field validation rules", () => {
  const validatorStart = html.indexOf("  const validateConfiguredFields = (errors, stepId) =>");
  const validatorEnd = html.indexOf("  const check = (n) =>", validatorStart);
  assert.ok(validatorStart >= 0 && validatorEnd > validatorStart, "shared configured-field validator must exist");
  const validator = html.slice(validatorStart, validatorEnd);
  assert.match(validator, /orderFieldRequired\(orderForm, field\.key\)/);
  assert.match(validator, /isOrderFieldVisible\(orderForm, field\.key\)/);
  assert.match(validator, /orderFieldError\(f\[field\.key\], lang\)/);
  const checkStart = html.indexOf("  const check = (n) =>");
  const checkEnd = html.indexOf("  const next = () =>", checkStart);
  assert.match(html.slice(checkStart, checkEnd), /validateConfiguredFields\(e, ORDER_FORM_STEP_IDS\[n\]\)/);
  const allStart = html.indexOf("  const validateAll = () =>");
  const allEnd = html.indexOf("  const submit = async () =>", allStart);
  assert.match(html.slice(allStart, allEnd), /validateConfiguredFields\(e\)/);
  assert.match(html.slice(allStart, allEnd), /orderFormFirstErrorStep\(e, orderForm\)/);
});

test("first invalid step is the smallest step across core and configured errors", () => {
  const base = api.normalizeOrderForm(undefined);
  const referencesRequired = api.normalizeOrderForm({ steps: [{ id: "references", fields: [{ key: "urls", required: true }] }] });
  assert.equal(api.orderFormFirstErrorStep({ urls: "Required", tos: "Required" }, referencesRequired), 2);
  assert.equal(api.orderFormFirstErrorStep({ name: "Required", tos: "Required" }, base), 0);
  assert.equal(api.orderFormFirstErrorStep({ tos: "Required" }, base), 7);
  assert.equal(api.orderFormFirstErrorStep({ a123: "Required" }, base), 3);
});

test("default non-core fields remain optional and visible, preserving default validation", () => {
  const config = api.normalizeOrderForm(undefined);
  for (const field of nonCoreFields) {
    assert.equal(api.isOrderFieldVisible(config, field.key), true, field.key + " remains visible by default");
    assert.equal(api.orderFieldRequired(config, field.key), false, field.key + " remains optional by default");
  }
  assert.deepEqual(plain(config), plain(api.DEFAULT_ORDER_FORM));
  const configuredErrors = {};
  config.steps.forEach((step) => step.fields.forEach((field) => {
    if (api.orderFieldRequired(config, field.key) && api.isOrderFieldVisible(config, field.key)) {
      const message = api.orderFieldError({}, "en");
      if (message) configuredErrors[field.key] = message;
    }
  }));
  assert.deepEqual(plain(configuredErrors), {}, "default config adds no required-field errors to an empty form");
});
