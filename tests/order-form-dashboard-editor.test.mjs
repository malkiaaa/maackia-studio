import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const configMatch = html.match(/\/\* ORDER_FORM_CONFIG_START \*\/([\s\S]*?)\/\* ORDER_FORM_CONFIG_END \*\//);
const runtimeMatch = html.match(/\/\* ORDER_FORM_RUNTIME_START \*\/([\s\S]*?)\/\* ORDER_FORM_RUNTIME_END \*\//);
assert.ok(configMatch, "order form config markers must exist");
assert.ok(runtimeMatch, "order form runtime markers must exist");
const api = vm.runInNewContext("(function () {" + configMatch[1] + runtimeMatch[1] + "\nreturn { DEFAULT_ORDER_FORM, normalizeOrderForm, customFieldKey, safeHttpUrl }; })()", { URL });

test("Creator Dashboard exposes a dedicated Order Form editor tab", () => {
  assert.match(html, /\{ id: "order-form", label: "Order Form"/);
  assert.match(html, /\{tab === "order-form" && <OrderFormPanel \/>\}/);
  assert.match(html, /function OrderFormPanel\(\)/);
  assert.match(html, /next\.orderForm = current/);
});

test("dashboard editor supports visibility, required state, and all requested custom field types", () => {
  const start = html.indexOf("function OrderFormPanel()");
  const end = html.indexOf("function ServicesPanel()", start);
  assert.ok(start >= 0 && end > start, "OrderFormPanel source must be present");
  const panel = html.slice(start, end);
  assert.match(panel, /Visible in public form/);
  assert.match(panel, /Required/);
  assert.match(panel, /value="text">Short text/);
  assert.match(panel, /value="textarea">Long text/);
  assert.match(panel, /value="link">Link \(URL\)/);
  assert.match(panel, /customCount >= 10/);
});

test("normalizer accepts custom short text, long text, and link fields with stable generated keys", () => {
  const raw = {
    steps: [{
      id: "client",
      fields: [
        { id: "short-1", custom: true, type: "text", label: { en: "Short answer", id: "Jawaban singkat" } },
        { id: "long-1", custom: true, type: "textarea", label: { en: "Long answer", id: "Jawaban panjang" } },
        { id: "link-1", custom: true, type: "link", label: { en: "Portfolio link", id: "Tautan portofolio" } }
      ]
    }]
  };
  const normalized = api.normalizeOrderForm(raw);
  const custom = normalized.steps.find((step) => step.id === "client").fields.filter((field) => field.custom);
  assert.equal(custom.length, 3);
  assert.deepEqual(Array.from(custom, (field) => field.type), ["text", "textarea", "link"]);
  assert.ok(custom.every((field) => field.key.startsWith("cf_")));
  assert.equal(new Set(custom.map((field) => field.key)).size, 3);
});

test("public commission form renders and validates configured custom fields", () => {
  assert.match(html, /const customFieldsFor = \(stepId\)/);
  assert.match(html, /field\.type === "textarea"/);
  assert.match(html, /field\.type === "link" \? "url" : "text"/);
  assert.match(html, /safeHttpUrl\(String\(f\[field\.key\]\)\.trim\(\)\)/);
  assert.match(html, /customFieldsFor\("client"\)/);
  assert.match(html, /customFieldsFor\("details"\)/);
  assert.match(html, /customFieldsFor\("references"\)/);
  assert.match(html, /customFieldsFor\("addons"\)/);
  assert.match(html, /customFieldsFor\("license"\)/);
  assert.match(html, /customFieldsFor\("deadline"\)/);
  assert.match(html, /customFieldsFor\("display"\)/);
  assert.match(html, /customFieldsFor\("review"\)/);
});

test("custom field labels are snapshotted into commission records and shown in Creator order detail", () => {
  assert.match(html, /_customFields: orderForm\.steps\.flatMap/);
  assert.match(html, /customFields = Array\.isArray\(d\.form\?\._customFields\)/);
  assert.match(html, /Additional form fields/);
  assert.match(html, /f\[field\.key\]/);
});

test("custom link validation only accepts HTTP and HTTPS URLs", () => {
  assert.equal(api.safeHttpUrl("https://example.com"), "https://example.com");
  assert.equal(api.safeHttpUrl("http://example.com/path"), "http://example.com/path");
  assert.equal(api.safeHttpUrl("javascript:alert(1)"), null);
  assert.equal(api.safeHttpUrl("mailto:test@example.com"), null);
  assert.equal(api.safeHttpUrl("not a url"), null);
});

test("form steps render as a vertical yellow accordion and custom fields have a delete control beside visibility and required", () => {
  const start = html.indexOf("function OrderFormPanel()");
  const end = html.indexOf("function ServicesPanel()", start);
  const panel = html.slice(start, end);
  assert.match(panel, /<details className="card order-form-step"/);
  assert.match(panel, /<summary className="order-form-step__summary">/);
  assert.match(panel, /className="order-form-field-controls"/);
  assert.match(panel, /<ConfirmDelete label="Delete" onYes=\{\(\) => removeField\(step\.id, field\.id\)\}/);
  assert.match(html, /\.order-form-step__summary\{[^}]*background:#FFE485/);
  assert.match(html, /\.order-form-step\{display:block!important;width:100%/);
});
