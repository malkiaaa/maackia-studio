import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../supabase/functions/commission-api/index.ts", import.meta.url), "utf8");
const migration = fs.readFileSync(new URL("../supabase/migrations/202612060001_client_update_emails.sql", import.meta.url), "utf8");
const start = source.indexOf("// CLIENT_UPDATE_EMAIL_HELPERS_START");
const end = source.indexOf("// CLIENT_UPDATE_EMAIL_HELPERS_END", start);
assert.ok(start >= 0 && end > start, "production helper block must be present");
const helperSource = source.slice(start + "// CLIENT_UPDATE_EMAIL_HELPERS_START".length, end);
// The production Edge Function is TypeScript; strip only the explicit helper
// annotations so Node's VM can execute the original helper bodies without a transpiler.
const executableHelperSource = helperSource
  .replace("function maskEmail(value: unknown): string {", "function maskEmail(value) {")
  .replace("updates: any[]", "updates")
  .replace("currentStatus: string", "currentStatus")
  .replace("existingUpdates: any[] = []", "existingUpdates = []")
  .replace("): any[] {", ") {")
  .replace("function validateClientUpdateEvent(update: any, eventId: string, eventType: string): any {", "function validateClientUpdateEvent(update, eventId, eventType) {")
  .replace("function buildClientUpdateEmail(order: any, update: any, eventType: string, locale: string): { subject: string; html: string; text: string; locale: string } {", "function buildClientUpdateEmail(order, update, eventType, locale) {")
  .replace("async function sendClientUpdateEmail(db: any, order: any, update: any, eventType: string, locale: string, notification: any, delivery: typeof deliverEmail = deliverEmail): Promise<any> {", "async function sendClientUpdateEmail(db, order, update, eventType, locale, notification, delivery = deliverEmail) {")
  .replace("const normalized: any =", "const normalized =")
  .replace(/<(?:(?:number|string|any))>/g, "")
  .replace(/:\s*(?:any\[\]|any|number|string|void)(?=\s*[,)=;{])/g, "");
const context = {
  clean: (v, max = 500) => typeof v === "string" ? v.trim().slice(0, max) : "",
  crypto: { randomUUID: () => "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
  commissionHeaderText: (v, max = 240) => String(v || "").replace(/[\r\n]+/g, " ").replace(/\s{2,}/g, " ").slice(0, max),
  commissionSafeDisplayText: (v, max = 1000) => String(v || "").replace(/https?:\/\/\S+|\bwww\.\S+/gi, "[link omitted]").slice(0, max),
  escapeHtml: (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" })[c]),
  COMMISSION_TRACK_URL: "https://maackia-studio.vercel.app/#track",
  commissionReplyTo: () => "",
  getEmailConfig: async () => ({ fromName: "Malkiaa Studio" })
};
vm.runInNewContext(executableHelperSource + "\nthis.helpers = { normalizeCommissionUpdates, validateClientUpdateEvent, validateFinishedArtFiles, validateClientUpdateFilesForEvent, buildClientUpdateEmail, sendClientUpdateEmail, CLIENT_UPDATE_EVENT_TYPES };", context);
const h = context.helpers;
const eventId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const baseUpdate = { id:eventId, at:"2026-12-06T10:00:00.000Z", from:"artist", text:"Sketch is ready.", kind:"progress", statusAtTime:"In Progress" };
const order = { id:"COMMISSION-2099-0001", serviceTitle:"Illustration", status:"Completed", form:{ name:"Client", email:"private@example.test" } };

test("D1: server assigns UUIDs and keeps only the update allowlist", () => {
  const normalized = h.normalizeCommissionUpdates([{ from:"artist", at:"2026-12-06", text:"New sketch", kind:"progress", unexpected:"secret" }], "In Progress", []);
  assert.equal(normalized[0].id, eventId);
  assert.deepEqual(Object.keys(normalized[0]).sort(), ["at","from","id","kind","statusAtTime","text"].sort());
  assert.equal(normalized[0].statusAtTime, "In Progress");
});
test("D1: legacy update IDs remain stable on a subsequent save", () => {
  const first = h.normalizeCommissionUpdates([{ from:"artist", at:"2026-12-06", text:"Old update", kind:"manual" }], "In Progress", []);
  const second = h.normalizeCommissionUpdates([{ from:"artist", at:"2026-12-06", text:"Old update", kind:"manual" }], "Completed", first);
  assert.equal(second[0].id, first[0].id);
  assert.equal(second[0].statusAtTime, first[0].statusAtTime);
});
test("D1: legacy no-ID update receives an ID without a retroactive status snapshot", () => {
  const legacy = { at:"2026-11-03T09:00:00.000Z", from:"artist", text:"November progress", kind:"progress" };
  const normalized = h.normalizeCommissionUpdates([legacy], "Completed", [{ ...legacy }]);
  assert.equal(normalized[0].id, eventId);
  assert.equal(Object.hasOwn(normalized[0], "statusAtTime"), false);
});
test("D1: only genuinely new updates receive the save-time status snapshot", () => {
  const legacy = { at:"2026-11-03T09:00:00.000Z", from:"artist", text:"November progress", kind:"progress" };
  const normalized = h.normalizeCommissionUpdates([
    legacy,
    { at:"2026-12-06T10:00:00.000Z", from:"artist", text:"New progress", kind:"progress" }
  ], "Completed", [{ ...legacy }]);
  assert.equal(Object.hasOwn(normalized[0], "statusAtTime"), false);
  assert.equal(normalized[1].statusAtTime, "Completed");
});
test("D1: existing long update matched by ID remains saveable", () => {
  const longText = "legacy ".repeat(250);
  const existing = { ...baseUpdate, text:longText };
  const normalized = h.normalizeCommissionUpdates([{ ...existing }], "Completed", [existing]);
  assert.equal(normalized[0].text, longText);
  assert.equal(normalized[0].id, eventId);
});
test("D1: existing long update matched by at/from/text remains saveable", () => {
  const longText = "legacy ".repeat(250);
  const existing = { at:"2026-11-03T09:00:00.000Z", from:"artist", text:longText, kind:"manual" };
  const normalized = h.normalizeCommissionUpdates([{ ...existing }], "Completed", [existing]);
  assert.equal(normalized[0].text, longText);
  assert.equal(normalized[0].id, eventId);
  assert.equal(Object.hasOwn(normalized[0], "statusAtTime"), false);
});
test("D1: genuinely new updates over 1,000 characters are rejected", () => {
  assert.throws(() => h.normalizeCommissionUpdates([{ from:"artist", text:"x".repeat(1001) }], "In Progress", []), /1,000 characters/);
});
test("D1: update without a saved ID cannot be sent", () => {
  assert.throws(() => h.validateClientUpdateEvent({ ...baseUpdate, id:undefined }, eventId, "progress"), /not found/);
});
test("D1: client-authored update cannot be sent", () => {
  assert.throws(() => h.validateClientUpdateEvent({ ...baseUpdate, from:"client" }, eventId, "progress"), /Only artist/);
});
test("D1: unknown kind is rejected during save", () => {
  assert.throws(() => h.normalizeCommissionUpdates([{ from:"artist", text:"x", kind:"unknown" }], "In Progress", []), /Unknown tracking update kind/);
});
test("D1: event type must match the stored kind", () => {
  assert.throws(() => h.validateClientUpdateEvent(baseUpdate, eventId, "manual"), /does not match/);
});
test("D1: event status snapshot is used instead of the order's current status", () => {
  const rendered = h.buildClientUpdateEmail(order, baseUpdate, "progress", "en");
  assert.match(rendered.text, /Status at the time: In Progress/);
  assert.doesNotMatch(rendered.text, /Completed/);
});
test("D1: finished_art accepts permanent Storage final files", () => {
  assert.equal(h.validateFinishedArtFiles({
    finalFiles: [{ name:"final.png", path:"incoming/0123456789abcdef0123456789abcdef", type:"image/png" }]
  }), undefined);
});
test("D1: finished_art rejects missing final files", () => {
  assert.throws(() => h.validateFinishedArtFiles({ finalFiles:[] }), /permanent Storage/);
  assert.throws(() => h.validateFinishedArtFiles({}), /permanent Storage/);
});
test("D1: finished_art rejects local paths and blob URLs", () => {
  assert.throws(() => h.validateFinishedArtFiles({
    finalFiles: [{ name:"local.png", path:"/tmp/local.png" }]
  }), /permanent Storage/);
  assert.throws(() => h.validateFinishedArtFiles({
    finalFiles: [{ name:"blob.png", path:"incoming/0123456789abcdef0123456789abcdef", url:"blob:https://example.test/local" }]
  }), /permanent Storage/);
});
test("D1: notify_update rejects unfinished finished_art with HTTP 409 before reservation", () => {
  const actionStart = source.indexOf('if (action === "notify_update")');
  const errorIndex = source.indexOf('code: "FINISHED_ART_FILES_NOT_READY"', actionStart);
  const reservationIndex = source.indexOf("reserve_client_update_notification", actionStart);
  assert.ok(actionStart >= 0 && errorIndex > actionStart && reservationIndex > errorIndex);
  assert.match(source.slice(actionStart, reservationIndex), /Every Finished Art file must be uploaded to permanent Storage/);
  assert.match(source.slice(actionStart, reservationIndex), /FINISHED_ART_FILES_NOT_READY[\s\S]*?409/);
  assert.match(source, /\.select\("id,updates,finalFiles"\)/);
});
test("D1: non-finished_art events are unaffected by final-file readiness", () => {
  assert.equal(h.validateClientUpdateFilesForEvent("progress", { finalFiles:[] }), undefined);
  assert.equal(h.validateClientUpdateFilesForEvent("manual", {}), undefined);
});

test("D1: recipient is read from the saved order; forged notification recipient is ignored", async () => {
  let captured;
  const db = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data:{ value:{ fromName:"Malkiaa Studio" } } }) }) }) }) };
  await h.sendClientUpdateEmail(db, order, baseUpdate, "progress", "en", { id:"notification-id", recipient:"attacker@example.test" }, async (_db,_config,input) => { captured=input; return {status:"sent"}; });
  assert.equal(captured.to, "private@example.test");
  assert.notEqual(captured.to, "attacker@example.test");
  assert.equal(captured.logRecipient, "p***@example.test");
});
test("D1: HTML escapes client-visible message content", () => {
  const rendered = h.buildClientUpdateEmail(order, { ...baseUpdate, text:"<img src=x onerror=alert(1)>" }, "progress", "en");
  assert.doesNotMatch(rendered.html, /<img\b/i);
  assert.match(rendered.html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});
test("D1: only the fixed Track Order URL is linked", () => {
  const rendered = h.buildClientUpdateEmail(order, baseUpdate, "progress", "en");
  const links = [...rendered.html.matchAll(/href='([^']+)'/g)].map((m)=>m[1]);
  assert.deepEqual(links, ["https://maackia-studio.vercel.app/#track"]);
});
test("D1: external URLs in saved update text are rejected", () => {
  assert.throws(() => h.validateClientUpdateEvent({ ...baseUpdate, text:"See https://example.com" }, eventId, "progress"), /external URLs/);
});
test("D1: Indonesian template is explicitly marked as a draft pending owner approval", () => {
  assert.match(source, /DRAFT, menunggu persetujuan pemilik/);
  assert.match(source, /ID_TEMPLATE_PENDING_APPROVAL/);
});
test("D1: EN and ID render for every event type", () => {
  for (const type of ["proposal","progress","status","finished_art","manual"]) {
    for (const locale of ["en","id"]) {
      const rendered = h.buildClientUpdateEmail(order, { ...baseUpdate, kind:type }, type, locale);
      assert.ok(rendered.subject.length > 0);
      assert.ok(rendered.html.includes("Request ID") || rendered.html.includes("ID Pesanan"));
      assert.ok(rendered.text.includes("Malkiaa Studio"));
    }
  }
});
test("D1: all templates have balanced paragraph and table tags, with one intro paragraph", () => {
  for (const type of ["proposal","progress","status","finished_art","manual"]) {
    for (const locale of ["en","id"]) {
      const rendered = h.buildClientUpdateEmail(order, { ...baseUpdate, kind:type }, type, locale);
      for (const tag of ["html","body","table","tr","td","p"]) {
        const open = (rendered.html.match(new RegExp("<" + tag + "(?:\\s|>)","gi")) || []).length;
        const close = (rendered.html.match(new RegExp("</" + tag + ">","gi")) || []).length;
        assert.equal(open, close, tag + " tags must balance");
      }
      const intros = locale === "id"
        ? ["Proposal komisi kamu sudah siap untuk ditinjau.","Ada pembaruan progres baru untuk komisi kamu.","Status komisi kamu saat itu: In Progress.","Finished Art kamu sudah siap.","Ada pembaruan baru untuk komisi kamu."]
        : ["Your commission proposal is ready to review.","There is a new progress update for your commission.","Your commission status at that time was: In Progress.","Your finished artwork is ready.","There is a new update to your commission."];
      const intro = intros[["proposal","progress","status","finished_art","manual"].indexOf(type)];
      assert.equal(rendered.html.split(">" + intro + "</p>").length - 1, 1);
    }
  }
});
test("D1: email has no prices, signed file URLs, internal notes or unrelated order data", () => {
  for (const locale of ["en","id"]) {
    const rendered = h.buildClientUpdateEmail(order, baseUpdate, "finished_art", locale);
    assert.doesNotMatch(rendered.html + rendered.text, /Rp\s?\d|finalPrice|signedUrl|internal notes|incoming\//i);
    assert.ok(rendered.text.includes("https://maackia-studio.vercel.app/#track"));
  }
});
test("D1: global quota guard and order event limit are implemented in reservation SQL", () => {
  assert.match(migration, /status = 'sent'[\s\S]*status = 'queued'[\s\S]*created_at >= pg_catalog\.now\(\) - interval '24 hours'[\s\S]*v_global_count >= 80/);
  assert.match(migration, /where order_id = p_order_id[\s\S]*event_id is not null[\s\S]*created_at >= pg_catalog\.now\(\) - interval '24 hours'[\s\S]*v_order_count >= 5/);
});
test("D1: stale queued reservations can be reclaimed after five minutes", () => {
  assert.match(migration, /v_existing\.status = 'queued'[\s\S]*v_existing\.created_at >= pg_catalog\.now\(\) - interval '5 minutes'[\s\S]*'IN_PROGRESS'/);
  assert.match(migration, /status not in \('failed','queued'\)[\s\S]*created_at = pg_catalog\.now\(\)/);
});
test("D1: stale queued rows are excluded from global guard until reclaimed", () => {
  assert.match(migration, /status = 'queued'[\s\S]*event_id is not null[\s\S]*created_at >= pg_catalog\.now\(\) - interval '5 minutes'/);
  assert.match(migration, /set status = 'queued'[\s\S]*created_at = pg_catalog\.now\(\)/);
  const existingEventBranch = migration.slice(migration.indexOf("if found then"), migration.indexOf("select count(*)::integer into v_order_count"));
  assert.match(existingEventBranch, /v_global_count >= 80/);
  assert.ok(existingEventBranch.indexOf("v_global_count >= 80") < existingEventBranch.indexOf("update public.notifications"));
});
test("D1: retrying the same event does not consume another per-order slot", () => {
  assert.match(migration, /event_id <> p_event_id[\s\S]*created_at >= pg_catalog\.now\(\) - interval '24 hours'/);
});
test("D1: mute is an owner-only action separate from commission state sync", () => {
  assert.match(source, /action === "set_client_updates_muted"/);
  assert.match(source, /update\(\{ client_updates_muted: body\.muted \}\)/);
  assert.doesNotMatch(source.slice(source.indexOf('action === "creator_save_commission"'), source.indexOf('action === "public_board"')), /client_updates_muted/);
});
test("D1: retry uses stored event ID and stored locale", () => {
  assert.match(source, /item\.event_id && item\.event_type/);
  assert.match(source, /const locale = item\.locale === "id" \? "id" : "en"/);
  assert.match(source, /existingId: notification\?\.id/);
});
