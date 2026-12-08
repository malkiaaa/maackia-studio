// Malkiaa Studio commission API — staging
// Public actions: submit, public_board, track, respond, upload, submit_review, public_reviews, get_site.
// Owner-only actions: portfolio_upload, save_site, get_draft_site, save_draft_site, test, retry, reviews_admin_list, reviews_admin_update, reviews_admin_delete.
// Owner-only actions: notify_update, set_client_updates_muted, test, retry, reviews_admin_list, reviews_admin_update, reviews_admin_delete.
// Owner access is verified against public.admins.
// Required Supabase secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
// Required email secrets: GAS_WEBHOOK_URL and GAS_WEBHOOK_SECRET (server-side only).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const sha256 = async (value: string) => {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
};

const clean = (v: unknown, max = 500) =>
  typeof v === "string" ? v.trim().slice(0, max) : "";

const escapeHtml = (value: unknown) => {
  const entities: Record<string, string> = {
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  };
  return clean(value, 2000).replace(/[&<>"']/g, (ch) => entities[ch] || ch);
};

const allowedTypes = new Set([
  "image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf",
]);

type EmailConfig = {
  fromName?: string;
  creatorEmail?: string;
  replyTo?: string;
  sendClient?: boolean;
  sendArtist?: boolean;
};


const DEFAULT_SERVER_TIERS = [
  { id: "t1", name: "Headshot / Icon", price: 150000 },
  { id: "t2", name: "Bust Up", price: 200000 },
  { id: "t3", name: "Half Body", price: 250000 },
  { id: "t4", name: "Full Body", price: 0 },
];
const DEFAULT_SERVER_ADDONS = [
  { id: "ad1", name: "Rendered Background", type: "fixed", price: 100000, select: "single" },
  { id: "ad2", name: "Additional Character", type: "percent", price: 80, select: "multiple" },
  { id: "ad3", name: "Additional Details", type: "fixed", price: 30000, select: "multiple" },
  { id: "ad4", name: "Animation", type: "custom", price: 0, select: "single" },
];

function calculateServerEstimate(site, order) {
  const form = order?.form;
  if (!site || !Array.isArray(site.services) || !form || typeof form !== "object" || Array.isArray(form)) {
    return { ok: false, error: "Commission pricing configuration is unavailable or invalid." };
  }
  const service = site.services.find((item) => item?.id === order?.serviceId);
  if (!service) return { ok: false, error: "Unknown commission service." };
  const tiers = Array.isArray(service.tiers) ? service.tiers : DEFAULT_SERVER_TIERS;
  const addons = Array.isArray(service.addons) ? service.addons : DEFAULT_SERVER_ADDONS;
  const licenses = Array.isArray(site.licenses) ? site.licenses : [];
  const validPrice = (value) => Number.isFinite(Number(value)) && Number(value) >= 0;
  if (tiers.some((item) => !item?.id || !validPrice(item.price)) ||
      addons.some((item) => !item?.id || !validPrice(item.price) ||
        !["fixed", "percent", "custom"].includes(item.type)) ||
      licenses.some((item) => !item?.id || !validPrice(item.value) ||
        !["fixed", "percent", "custom"].includes(item.type))) {
    return { ok: false, error: "Invalid server pricing configuration." };
  }
  const tier = tiers.find((item) => item?.id === form.tier);
  if (!tier) return { ok: false, error: "Unknown commission tier." };
  const base = Number(tier.price);

  const rawChars = form.chars === undefined || form.chars === null || form.chars === "" ? 1 : Number(form.chars);
  if (!Number.isInteger(rawChars) || rawChars < 1 || rawChars > 20) {
    return { ok: false, error: "Character count must be between 1 and 20." };
  }
  const selectedAddons = form.addons === undefined ? {} : form.addons;
  if (!selectedAddons || typeof selectedAddons !== "object" || Array.isArray(selectedAddons)) {
    return { ok: false, error: "Invalid add-on selection." };
  }
  const knownAddonIds = new Set(addons.map((item) => item?.id));
  for (const [id, quantityValue] of Object.entries(selectedAddons)) {
    if (!knownAddonIds.has(id)) return { ok: false, error: "Unknown add-on." };
    const addon = addons.find((item) => item?.id === id);
    if (/additional character/i.test(String(addon?.name || ""))) {
      if (Number(quantityValue) !== 0 && Number(quantityValue) !== 1) return { ok: false, error: "Character add-on is controlled by character count." };
      continue;
    }
    const quantity = Number(quantityValue);
    const max = addon?.select === "single" ? 1 : 10;
    if (!Number.isInteger(quantity) || quantity < 0 || quantity > max) {
      return { ok: false, error: "Invalid add-on quantity." };
    }
  }

  for (const addon of addons) {
    if (addon.required && !(Number(selectedAddons[addon.id]) > 0)) {
      return { ok: false, error: "A required add-on is missing." };
    }
  }

  const lines = [];
  let custom = false;
  if (base > 0) lines.push([String(tier.name || "Commission"), base, ""]);
  else { custom = true; lines.push([String(tier.name || "Commission"), 0, "Custom quote"]); }
  let subtotal = base;
  const extraCharacters = rawChars - 1;
  if (extraCharacters > 0) {
    const amount = base * 0.8 * extraCharacters;
    subtotal += amount;
    lines.push(["Additional Character × " + extraCharacters + " (80% each)", amount, ""]);
  }

  for (const addon of addons) {
    if (!addon?.id || /additional character/i.test(String(addon.name || ""))) continue;
    const quantity = Number(selectedAddons[addon.id] || 0);
    if (!quantity) continue;
    const price = Number(addon.price);
    if (!Number.isFinite(price) || price < 0) return { ok: false, error: "Invalid server pricing configuration." };
    const label = String(addon.name || addon.id) + (quantity > 1 ? " x" + quantity : "");
    if (addon.type === "custom") {
      custom = true;
      lines.push([label, 0, "Custom quote"]);
      continue;
    }
    if (addon.type !== "fixed" && addon.type !== "percent") return { ok: false, error: "Invalid server pricing configuration." };
    const amount = addon.type === "percent" ? base * price / 100 * quantity : price * quantity;
    subtotal += amount;
    lines.push([label, amount, ""]);
  }

  const licenseId = form.license || "personal";
  const license = licenses.find((item) => item?.id === licenseId);
  if (!license) return { ok: false, error: "Unknown license selection." };
  const licenseValue = Number(license.value);
  if (!Number.isFinite(licenseValue) || licenseValue < 0) return { ok: false, error: "Invalid server pricing configuration." };
  let licenseAmount = 0;
  let licenseCustom = false;
  if (license.type === "custom") licenseCustom = true;
  else if (license.type === "percent") licenseAmount = subtotal * licenseValue / 100;
  else if (license.type === "fixed") licenseAmount = licenseValue;
  else return { ok: false, error: "Invalid server pricing configuration." };

  const estimate = {
    lines,
    licenseLabel: String(license.label || ""),
    licenseAmount,
    licenseCustom,
    total: subtotal + licenseAmount,
    custom: custom || licenseCustom,
  };
  if (!Number.isFinite(estimate.total) || estimate.total < 0) {
    return { ok: false, error: "Invalid calculated commission price." };
  }
  return {
    ok: true,
    estimate,
    serviceTitle: String(service.title || ""),
    tierName: String(tier.name || ""),
    clientEstimateMismatch: Number(order?.estimate?.total) !== estimate.total,
  };
}

async function getEmailConfig(db: any): Promise<EmailConfig> {
  const { data } = await db.from("app_settings")
    .select("value").eq("key", "email_config").maybeSingle();
  return (data?.value || {}) as EmailConfig;
}

async function recordNotification(
  db: any,
  values: {
    order_id: string | null;
    kind: string;
    recipient: string;
    status: string;
    message: string;
    attempts: number;
    sent_at: string | null;
    event_id?: string | null;
    event_type?: string | null;
    locale?: string | null;
    error_code?: string | null;
  },
  existingId?: string,
) {
  if (existingId) {
    const { error } = await db.from("notifications")
      .update(values).eq("id", existingId);
    if (error) console.error("notification log update failed", error);
    return existingId;
  }
  const { data, error } = await db.from("notifications")
    .insert(values).select("id").single();
  if (error) {
    console.error("notification log insert failed", error);
    return null;
  }
  return data?.id || null;
}

async function findSentNotification(db: any, orderId: string, kind: string) {
  const { data, error } = await db.from("notifications")
    .select("*")
    .eq("order_id", orderId)
    .eq("kind", kind)
    .eq("status", "sent")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) console.error("sent notification lookup failed", error);
  return data || null;
}

async function deliverEmail(
  db: any,
  config: EmailConfig,
  input: {
    to: string;
    subject: string;
    html: string;
    text: string;
    orderId: string | null;
    kind: string;
    replyTo?: string;
    existingId?: string;
    previousAttempts?: number;
    idempotencyKey?: string;
    logRecipient?: string;
    eventId?: string;
    eventType?: string;
    locale?: string;
  },
) {
  const webhookUrl = Deno.env.get("GAS_WEBHOOK_URL");
  const webhookSecret = Deno.env.get("GAS_WEBHOOK_SECRET");
  const fromName = clean(config.fromName, 100) || "Malkiaa Studio";
  const recipient = clean(input.to, 254).toLowerCase();
  const attempts = (input.previousAttempts || 0) + 1;
  let status = "failed";
  let message = "";
  let errorCode: string | null = null;

  // The database log is the first duplicate guard. Apps Script also enforces
  // the same key under LockService, covering concurrent requests and log races.
  if (input.orderId && input.kind !== "test") {
    const alreadySent = await findSentNotification(db, input.orderId, input.kind);
    if (alreadySent) {
      return {
        id: alreadySent.id,
        status: "sent",
        message: "Already recorded as sent; duplicate delivery suppressed.",
        attempts: Number(alreadySent.attempts) || attempts,
        recipient,
        kind: input.kind,
        duplicate: true,
      };
    }
  }

  if (!webhookUrl || !webhookSecret) {
    message = "GAS_WEBHOOK_URL and GAS_WEBHOOK_SECRET must be configured in Supabase Edge Function secrets.";
  } else if (!recipient || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    message = "A valid notification recipient email is required.";
  } else {
    try {
      const idempotencyKey = clean(
        input.idempotencyKey || (input.orderId || "manual") + ":" + input.kind,
        180,
      );
      const response = await fetch(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          secret: webhookSecret,
          idempotencyKey,
          orderId: input.orderId,
          kind: input.kind,
          to: recipient,
          replyTo: clean(input.replyTo, 254),
          subject: commissionHeaderText(input.subject, 240),
          html: input.html,
          text: clean(input.text, 20000),
          fromName,
        }),
      });
      const raw = await response.text();
      const contentType = response.headers.get("content-type") || "";
      let finalHost = "unknown";
      try { finalHost = new URL(response.url).host; } catch { /* keep sanitized default */ }
      let result: any = {};
      try { result = JSON.parse(raw); } catch { /* handled as provider response error below */ }

      if (!result || typeof result !== "object" || Array.isArray(result) || !contentType.toLowerCase().includes("application/json")) {
        console.error("Google Apps Script returned a non-JSON response", {
          status: response.status,
          redirected: response.redirected,
          finalHost,
          contentType,
          preview: clean(raw.replace(/\\s+/g, " "), 180),
        });
      }

      if (response.ok && result?.ok === true &&
          (result?.status === "sent" || result?.duplicate === true)) {
        status = "sent";
        message = result.duplicate
          ? "Google Apps Script confirmed this notification was already sent; duplicate suppressed."
          : "Accepted by Google Apps Script MailApp. Inbox delivery is not guaranteed.";
      } else {
        message = "Google Apps Script error" +
          (response.status ? " " + response.status : "") + ": " +
          clean(result?.message || result?.error ||
            (!contentType.toLowerCase().includes("application/json")
              ? "Google returned HTML instead of the expected JSON response. Check commission-api logs for redirect and response details."
              : raw) ||
            "Webhook returned an invalid response.", 500);
        errorCode = clean(result?.errorCode || result?.code, 80) ||
          (/quota.{0,30}exhaust|exhaust.{0,30}quota/i.test(message) ? "QUOTA_EXHAUSTED" : null);
      }
    } catch (error) {
      message = "Google Apps Script request failed: " + clean((error as Error)?.message, 500);
    }
  }

  const notificationValues: any = {
    order_id: input.orderId,
    kind: input.kind,
    recipient: input.logRecipient || recipient,
    status,
    message,
    attempts,
    sent_at: status === "sent" ? new Date().toISOString() : null,
  };
  if (input.eventId) {
    notificationValues.event_id = input.eventId;
    notificationValues.event_type = input.eventType || null;
    notificationValues.locale = input.locale || null;
    notificationValues.error_code = status === "sent" ? null : errorCode;
  }
  const id = await recordNotification(db, notificationValues, input.existingId);

  return { id, status, message, attempts, recipient: input.logRecipient || recipient, kind: input.kind, errorCode };
}

const COMMISSION_TRACK_URL = "https://maackia-studio.vercel.app/#track";
const COMMISSION_SITE_DOMAIN = "maackia-studio.vercel.app";

function commissionHeaderText(value: unknown, max = 240) {
  return clean(value, max).replace(/[\r\n]+/g, " ").replace(/\s{2,}/g, " ").trim();
}

function commissionSafeDisplayText(value: unknown, max = 1000) {
  return commissionHeaderText(value, max)
    .replace(/\bhttps?:\/\/\S+/gi, "[link omitted]")
    .replace(/\bwww\.[^\s]+/gi, "[link omitted]");
}

function commissionDetailRows(form: any) {
  const labels: Record<string, string> = {
    cname: "Character name",
    lore: "Lore / background",
    pers: "Personality",
    pose: "Pose",
    mood: "Mood",
    style: "Style",
    bg: "Background",
    extra: "Additional details",
    urls: "Reference links",
    deadline: "Deadline",
    rush: "Rush request",
    platform: "Platform",
    commNote: "Communication details",
    display: "Display preference",
    more: "Additional notes",
    username: "Social media",
    ig: "Instagram",
    x: "X",
    tt: "TikTok",
    yt: "YouTube",
    other: "Other social media",
    files: "Reference files",
  };
  const rows: Array<[string, string]> = [];
  for (const [key, label] of Object.entries(labels)) {
    const value = form && Object.prototype.hasOwnProperty.call(form, key) ? form[key] : undefined;
    if (value === undefined || value === null || value === "") continue;
    if (key === "urls") {
      rows.push([label, "Provided with your request"]);
      continue;
    }
    if (key === "files") {
      const files = Array.isArray(value) ? value : [];
      const names = files.map((file: any) => commissionSafeDisplayText(file?.name, 120)).filter(Boolean);
      if (files.length) rows.push([label, names.length ? names.join(", ") : "Attached"]);
      continue;
    }
    const raw = typeof value === "string"
      ? value
      : typeof value === "number" || typeof value === "boolean"
        ? String(value)
        : JSON.stringify(value);
    const normalized = commissionSafeDisplayText(raw, 1000);
    if (normalized) rows.push([label, normalized]);
  }
  return rows;
}

function commissionEmailPrice(order: any) {
  const estimate = order?.estimate;
  const amount = estimate?.total;
  if (estimate?.custom === true || amount === null || amount === undefined ||
      amount === "" || !Number.isFinite(Number(amount)) || Number(amount) < 0) {
    return "To be confirmed";
  }
  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    maximumFractionDigits: 20,
  }).format(Number(amount));
}

function commissionReplyTo(config: EmailConfig) {
  const value = commissionHeaderText(config?.replyTo, 254).toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : "";
}

function commissionEmailText(order: any, clientName: string, replyTo = "") {
  const name = commissionSafeDisplayText(clientName, 120) || "Client";
  const id = commissionHeaderText(order?.id, 40);
  const service = commissionHeaderText(order?.serviceTitle, 160) || "Not provided";
  const details = commissionDetailRows(order?.form);
  const price = commissionEmailPrice(order);
  const detailLines = details.length
    ? details.map(([label, value]) => label + ": " + value)
    : ["No additional commission details were provided."];
  return [
    "Malkiaa Studio",
    "",
    "Hi " + name + ",",
    "",
    "Thanks for your request. Here is a summary of what we received.",
    "",
    "Request summary",
    "Request ID: " + id,
    "Service: " + service,
    ...detailLines,
    "Estimated price: " + price,
    ...(price === "To be confirmed" ? [] : ["The final price will be confirmed after we review your request."]),
    "",
    "Thank you for trusting Malkiaa Studio. We will put our best into making your commission something you will love.",
    "",
    "Track your order: " + COMMISSION_TRACK_URL,
    "",
    "Malkiaa Studio",
    "You received this email because you submitted a commission request on " + COMMISSION_SITE_DOMAIN + ". If this was not you, you can ignore this email.",
    replyTo ? "Reply-To: " + replyTo : "Reply-To: Reply directly to this email to reach Malkiaa Studio.",
  ].join("\n");
}

function commissionEmailHtml(order: any, clientName: string, replyTo = "") {
  const name = escapeHtml(commissionSafeDisplayText(clientName, 120) || "Client");
  const id = escapeHtml(commissionHeaderText(order?.id, 40));
  const service = escapeHtml(commissionHeaderText(order?.serviceTitle, 160) || "Not provided");
  const details = commissionDetailRows(order?.form);
  const price = escapeHtml(commissionEmailPrice(order));
  const detailRows = details.length
    ? details.map(([label, value]) =>
        "<tr><td style='padding:10px 12px;border-bottom:1px solid #e9e7e1;color:#625f58;font-size:14px;vertical-align:top;width:34%;'>" +
        escapeHtml(label) +
        "</td><td style='padding:10px 12px;border-bottom:1px solid #e9e7e1;color:#292720;font-size:14px;line-height:1.55;overflow-wrap:anywhere;'>" +
        escapeHtml(value) + "</td></tr>"
      ).join("")
    : "<tr><td colspan='2' style='padding:10px 12px;border-bottom:1px solid #e9e7e1;color:#625f58;font-size:14px;'>No additional commission details were provided.</td></tr>";
  const safeReplyTo = replyTo ? escapeHtml(replyTo) : "";
  const replyFooter = safeReplyTo
    ? "Reply-To: " + safeReplyTo
    : "Reply directly to this email to reach Malkiaa Studio.";

  return "<!doctype html><html lang='en'><head><meta charset='UTF-8'>" +
    "<meta name='viewport' content='width=device-width,initial-scale=1'>" +
    "<meta name='color-scheme' content='light dark'><meta name='supported-color-schemes' content='light dark'>" +
    "<title>We have received your commission!</title></head>" +
    "<body style='margin:0;padding:24px 12px;background-color:#f1f2f4;color:#292720;font-family:Arial,Helvetica,sans-serif;-webkit-text-size-adjust:100%;'>" +
    "<table role='presentation' cellpadding='0' cellspacing='0' border='0' width='100%' style='width:100%;border-collapse:collapse;background-color:#f1f2f4;'>" +
    "<tr><td align='center' style='padding:12px 0;'>" +
    "<table role='presentation' cellpadding='0' cellspacing='0' border='0' width='560' style='width:100%;max-width:560px;border-collapse:separate;border-spacing:0;background-color:#ffffff;border:1px solid #e6e7e9;border-radius:18px;overflow:hidden;'>" +
    "<tr><td align='center' style='padding:34px 28px 12px;'>" +
    "<table role='presentation' cellpadding='0' cellspacing='0' border='0' width='52' height='52' style='width:52px;height:52px;border-collapse:separate;border-spacing:0;background-color:#f4c84a;border-radius:50%;'>" +
    "<tr><td align='center' valign='middle' style='width:52px;height:52px;color:#1f1a0a;font-family:Georgia,serif;font-size:26px;font-weight:bold;line-height:52px;border-radius:50%;' role='img' aria-label='Malkiaa Studio logo'>M</td></tr></table>" +
    "</td></tr>" +
    "<tr><td align='center' style='padding:8px 30px 22px;'>" +
    "<h1 style='margin:0;color:#292720;font-family:Arial,Helvetica,sans-serif;font-size:28px;line-height:1.2;font-weight:700;text-align:center;'>We have received your commission!</h1>" +
    "</td></tr>" +
    "<tr><td style='padding:0 32px 30px;color:#34322d;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.65;text-align:left;'>" +
    "<p style='margin:0 0 14px;'>Hi " + name + ",</p>" +
    "<p style='margin:0 0 20px;'>Thanks for your request. Here is a summary of what we received.</p>" +
    "<p style='margin:0 0 8px;color:#292720;font-size:14px;font-weight:700;'>Request summary</p>" +
    "<table role='presentation' cellpadding='0' cellspacing='0' border='0' width='100%' style='width:100%;border-collapse:collapse;border:1px solid #e9e7e1;background-color:#fffefa;'>" +
    "<tr><td style='padding:10px 12px;border-bottom:1px solid #e9e7e1;color:#625f58;font-size:14px;width:34%;'>Request ID</td><td style='padding:10px 12px;border-bottom:1px solid #e9e7e1;color:#292720;font-size:14px;font-weight:700;overflow-wrap:anywhere;'>" + id + "</td></tr>" +
    "<tr><td style='padding:10px 12px;border-bottom:1px solid #e9e7e1;color:#625f58;font-size:14px;'>Service</td><td style='padding:10px 12px;border-bottom:1px solid #e9e7e1;color:#292720;font-size:14px;overflow-wrap:anywhere;'>" + service + "</td></tr>" +
    detailRows +
    "<tr><td style='padding:10px 12px;color:#625f58;font-size:14px;'>Estimated price</td><td style='padding:10px 12px;color:#292720;font-size:14px;font-weight:700;'>" + price + "</td></tr>" +
    "</table>" +
    (price === "To be confirmed" ? "" : "<p style='margin:8px 0 0;color:#625f58;font-size:13px;line-height:1.5;'>The final price will be confirmed after we review your request.</p>") +
    "<p style='margin:22px 0 22px;'>Thank you for trusting Malkiaa Studio. We will put our best into making your commission something you will love.</p>" +
    "<table role='presentation' cellpadding='0' cellspacing='0' border='0' align='center' style='margin:0 auto 12px;border-collapse:separate;border-spacing:0;'>" +
    "<tr><td align='center' bgcolor='#f4c84a' style='background-color:#f4c84a;border-radius:9px;'>" +
    "<a href='" + COMMISSION_TRACK_URL + "' style='display:inline-block;padding:15px 28px;border:1px solid #e2b63c;border-radius:9px;background-color:#f4c84a;color:#1f1a0a;font-family:Arial,Helvetica,sans-serif;font-size:15px;font-weight:700;line-height:1.2;text-decoration:none;text-align:center;'>Track your order</a>" +
    "</td></tr></table>" +
    "<p style='margin:0 0 24px;text-align:center;font-size:13px;line-height:1.5;color:#625f58;overflow-wrap:anywhere;'>If the button does not work, copy this link:<br><a href='" + COMMISSION_TRACK_URL + "' style='color:#55451a;text-decoration:underline;'>" + COMMISSION_TRACK_URL + "</a></p>" +
    "<table role='presentation' cellpadding='0' cellspacing='0' border='0' width='100%' style='width:100%;border-collapse:collapse;border-top:1px solid #e9e7e1;'>" +
    "<tr><td style='padding:18px 0 0;color:#625f58;font-size:12px;line-height:1.6;text-align:center;'>" +
    "<strong style='color:#34322d;'>Malkiaa Studio</strong><br>" +
    "You received this email because you submitted a commission request on " + COMMISSION_SITE_DOMAIN + ". If this was not you, you can ignore this email.<br>" +
    replyFooter +
    "</td></tr></table>" +
    "</td></tr></table>" +
    "</td></tr></table></body></html>";
}

function creatorEmailText(order: any) {
  const form = order.form || {};
  const estimate = order.estimate || {};
  const fieldLabels: Record<string, string> = {
    cname: "Character name",
    lore: "Lore/background",
    pers: "Personality",
    pose: "Pose",
    mood: "Mood",
    style: "Style",
    bg: "Background",
    extra: "Additional details",
    urls: "Reference links",
    deadline: "Deadline",
    rush: "Rush",
    platform: "Platform",
    commNote: "Communication details",
    display: "Display preference",
    more: "Additional notes",
    username: "Sosial media",
    ig: "Sosial media",
    x: "Sosial media",
    tt: "Sosial media",
    yt: "Sosial media",
    other: "Sosial media",
  };
  const orderedKeys = Object.keys(form).sort((a, b) => {
    const priority = (key: string) => key === "cname" ? 0 : key === "deadline" ? 1 : 2;
    return priority(a) - priority(b);
  });
  const formDetails = orderedKeys
    .filter((key) => key !== "name" && key !== "email")
    .map((key) => {
      const value = form[key];
      if (key === "files") {
        const files = Array.isArray(value) ? value : [];
        const names = files
          .map((file: any) => clean(file?.name, 120))
          .filter(Boolean);
        return "Files: " + files.length + " file(s)" +
          (names.length ? " — " + names.join(", ") : "");
      }

      const raw = typeof value === "string"
        ? value
        : value == null
          ? ""
          : JSON.stringify(value);
      const safeValue = /^data:/i.test(raw) ||
        /[A-Za-z0-9+/]{100,}={0,2}/.test(raw)
        ? "(data panjang disembunyikan)"
        : clean(raw, 800) || "(kosong)";
      return (fieldLabels[key] || clean(key, 80)) + ": " + safeValue;
    });

  const estimateLines = Array.isArray(estimate.lines)
    ? estimate.lines.map((line: any) => {
        const label = clean(line?.[0], 160);
        const amount = Number(line?.[1] || 0).toLocaleString("id-ID");
        const note = clean(line?.[2], 120);
        return [label, amount, note].filter(Boolean).join(" — ");
      })
    : [];

  return [
    "Malkiaa Studio — Order Baru",
    "",
    "Request ID: " + clean(order.id, 40),
    "Nama client: " + clean(form.name, 120),
    "Email client: " + clean(form.email, 254),
    "Service: " + clean(order.serviceTitle, 160),
    "Option: " + clean(order.tierName, 160),
    "Estimasi harga: Rp" +
      Number(estimate.total || 0).toLocaleString("id-ID"),
    "",
    "Rincian estimasi:",
    ...estimateLines,
    "",
    "Detail form client:",
    ...formDetails,
    "",
    "Tanggal: " + clean(order.created_at, 50),
  ].join("\n");
}

function creatorEmailHtml(order: any) {
  const text = clean(creatorEmailText(order), 20000);
  const htmlEntities: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };
  const escaped = text.replace(/[&<>"']/g, (ch) => htmlEntities[ch] || ch);
  return "<div style='font-family:Arial,sans-serif;color:#333;line-height:1.6;max-width:620px'>" +
    "<pre style='font-family:Arial,sans-serif;white-space:pre-wrap'>" +
    escaped +
    "</pre></div>";
}

async function sendCommissionEmails(db: any, order: any, form: any) {
  const config = await getEmailConfig(db);
  const results: any[] = [];
  const clientName = clean(form?.name, 120) || "Client";
  const clientEmail = clean(form?.email, 254).toLowerCase();
  const sendClient = config.sendClient !== false;
  const sendArtist = config.sendArtist !== false;
  const creatorEmail = (
    clean(config.creatorEmail, 254) ||
    clean(Deno.env.get("CREATOR_EMAIL"), 254) ||
    "mmaackia@gmail.com"
  ).toLowerCase();

  if (sendClient && clientEmail) {
    try {
      results.push(await deliverEmail(db, config, {
        to: clientEmail,
        subject: commissionHeaderText("We received your commission request (" + order.id + ") - Malkiaa Studio", 240),
        html: commissionEmailHtml(order, clientName, commissionReplyTo(config)),
        text: commissionEmailText(order, clientName, commissionReplyTo(config)),
        orderId: order.id,
        kind: "client",
        replyTo: commissionReplyTo(config),
        idempotencyKey: order.id + ":client",
      }));
    } catch (error) {
      console.error("client notification unexpected failure", error);
    }
  }

  if (sendArtist && creatorEmail) {
    try {
      results.push(await deliverEmail(db, config, {
        to: creatorEmail,
        subject: "Order baru: " + clean(order.id, 40),
        html: creatorEmailHtml(order),
        text: creatorEmailText(order),
        orderId: order.id,
        kind: "artist",
        idempotencyKey: order.id + ":artist",
        replyTo: clientEmail,
      }));
    } catch (error) {
      console.error("creator notification unexpected failure", error);
    }
  }

  return results;
}



// CLIENT_UPDATE_EMAIL_HELPERS_START
const CLIENT_UPDATE_EVENT_TYPES = new Set(["proposal", "progress", "status", "finished_art", "manual"]);
const CLIENT_UPDATE_STATUSES = new Set(["Pending Review", "Reviewing", "Proposal Sent", "Awaiting Client Approval", "Awaiting Payment", "Paid", "In Progress", "Waiting for Feedback", "Revision", "Completed", "Cancelled", "Rejected"]);
const CLIENT_UPDATE_GLOBAL_SENT_LIMIT_24H = 80;
// Indonesian email copy is prepared but blocked until the owner approves the draft.
const CLIENT_UPDATE_INDONESIAN_TEMPLATE_APPROVED = false; // DRAFT, menunggu persetujuan pemilik

function maskEmail(value: unknown): string {
  const email = clean(value, 254).toLowerCase();
  const parts = email.split("@");
  if (parts.length !== 2) return "hidden";
  const local = parts[0];
  return (local.length > 1 ? local[0] + "***" : "*") + "@" + parts[1];
}

function normalizeCommissionUpdates(
  updates: any[],
  currentStatus: string,
  existingUpdates: any[] = [],
): any[] {
  if (!Array.isArray(updates)) throw new Error("Tracking updates must be an array.");
  if (updates.length > 300) throw new Error("A commission can contain at most 300 tracking updates.");
  const existing = Array.isArray(existingUpdates) ? existingUpdates : [];
  const usedExisting = new Set<number>();

  return updates.map((item: any) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("Every tracking update must be an object.");
    }
    const from = clean(item.from, 20);
    if (from !== "artist" && from !== "client") {
      throw new Error("Tracking update sender must be artist or client.");
    }
    if (typeof item.text !== "string") throw new Error("Tracking update text must be a string.");
    const kind = item.kind === undefined || item.kind === null || item.kind === ""
      ? "manual"
      : clean(item.kind, 30);
    if (!CLIENT_UPDATE_EVENT_TYPES.has(kind)) throw new Error("Unknown tracking update kind.");
    const at = clean(item.at, 50) || new Date().toISOString();

    // Legacy records are matched by at/from/text, not by kind.
    const matchesLegacy = (candidate: any) =>
      candidate && clean(candidate.at, 50) === at &&
      clean(candidate.from, 20) === from && candidate.text === item.text;
    let storedIndex = existing.findIndex((candidate: any, index: number) =>
      !usedExisting.has(index) && typeof item.id === "string" &&
      candidate?.id === item.id);
    if (storedIndex < 0) {
      storedIndex = existing.findIndex((candidate: any, index: number) =>
        !usedExisting.has(index) && matchesLegacy(candidate));
    }
    const stored = storedIndex >= 0 ? existing[storedIndex] : null;
    if (storedIndex >= 0) usedExisting.add(storedIndex);

    // Only genuinely new events are subject to the new 1,000-character limit.
    if (!stored && item.text.length > 1000) {
      throw new Error("New tracking update text must be 1,000 characters or fewer.");
    }

    const id = (stored && typeof stored.id === "string" && stored.id) || crypto.randomUUID();

    // A legacy match without an ID gets an ID, but never a retroactive status snapshot.
    const statusAtTime = stored
      ? (typeof stored.id === "string" && CLIENT_UPDATE_STATUSES.has(stored.statusAtTime)
          ? stored.statusAtTime
          : undefined)
      : currentStatus;
    if (statusAtTime !== undefined && !CLIENT_UPDATE_STATUSES.has(statusAtTime)) {
      throw new Error("Tracking update statusAtTime is invalid.");
    }

    const normalized: any = { id, at, from, text: item.text, kind };
    if (statusAtTime) normalized.statusAtTime = statusAtTime;
    return normalized;
  });
}

function validateFinishedArtFiles(track: any): void {
  const files = Array.isArray(track?.finalFiles) ? track.finalFiles : [];
  if (files.length === 0) {
    throw new Error("Every Finished Art file must be uploaded to permanent Storage.");
  }
  const hasInvalidFile = files.some((file: any) => {
    const path = typeof file?.path === "string" ? file.path : "";
    const isPermanentStoragePath = path.startsWith("incoming/") &&
      /^[A-Za-z0-9-]{20,80}$/.test(path.slice("incoming/".length));
    return !isPermanentStoragePath ||
      (file.url && String(file.url).startsWith("blob:"));
  });
  if (hasInvalidFile) {
    throw new Error("Every Finished Art file must be uploaded to permanent Storage.");
  }
}

function validateClientUpdateFilesForEvent(eventType: string, track: any): void {
  if (eventType !== "finished_art") return;
  validateFinishedArtFiles(track);
}

function validateClientUpdateEvent(update: any, eventId: string, eventType: string): any {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(eventId || ""))) {
    throw new Error("A valid server-generated event ID is required.");
  }
  if (!CLIENT_UPDATE_EVENT_TYPES.has(eventType)) throw new Error("Unknown client update event type.");
  if (!update || update.id !== eventId) throw new Error("The requested update was not found.");
  if (update.from !== "artist") throw new Error("Only artist updates can be emailed.");
  if (update.kind !== eventType) throw new Error("The event type does not match the saved update.");
  if (!CLIENT_UPDATE_STATUSES.has(update.statusAtTime)) {
    throw new Error("This update has no valid status snapshot. Save a new update before emailing it.");
  }
  if (typeof update.text !== "string" || update.text.length > 1000) {
    throw new Error("The saved update message is invalid or too long.");
  }
  if (/https?:\/\/|\bwww\./i.test(update.text)) {
    throw new Error("Remove external URLs from the update before emailing it.");
  }
  return update;
}

function buildClientUpdateEmail(order: any, update: any, eventType: string, locale: string): { subject: string; html: string; text: string; locale: string } {
  const language = locale === "id" ? "id" : "en";
  const id = commissionHeaderText(order?.id, 40);
  const service = commissionSafeDisplayText(order?.serviceTitle, 160) || "Commission";
  const name = commissionSafeDisplayText(order?.form?.name, 120) || (language === "id" ? "Client" : "Client");
  const status = update.statusAtTime;
  const message = commissionSafeDisplayText(update.text, 1000);
  const copy = language === "id" ? {
    subject: "Pembaruan komisi kamu (" + id + ") - Malkiaa Studio",
    title: "Ada pembaruan untuk komisi kamu",
    greeting: "Hai " + name + ",",
    intro: {
      proposal: "Proposal komisi kamu sudah siap untuk ditinjau.",
      progress: "Ada pembaruan progres baru untuk komisi kamu.",
      status: "Status komisi kamu saat itu: " + status + ".",
      finished_art: "Finished Art kamu sudah siap.",
      manual: "Ada pembaruan baru untuk komisi kamu."
    }[eventType],
    labels: ["ID Pesanan", "Layanan", "Status saat itu"],
    button: "Lacak pesanan kamu",
    footer: "Malkiaa Studio · Pembaruan komisi"
  } : {
    subject: "Update on your commission (" + id + ") - Malkiaa Studio",
    title: "Your commission has an update",
    greeting: "Hi " + name + ",",
    intro: {
      proposal: "Your commission proposal is ready to review.",
      progress: "There is a new progress update for your commission.",
      status: "Your commission status at that time was: " + status + ".",
      finished_art: "Your finished artwork is ready.",
      manual: "There is a new update to your commission."
    }[eventType],
    labels: ["Request ID", "Service", "Status at the time"],
    button: "Track your order",
    footer: "Malkiaa Studio · Commission updates"
  };
  const safeId = escapeHtml(id);
  const safeService = escapeHtml(service);
  const safeStatus = escapeHtml(status);
  const safeName = escapeHtml(name);
  const safeMessage = escapeHtml(message).replace(/\n/g, "<br>");
  const html = "<!doctype html><html><body style='margin:0;padding:24px;background:#f1f2f4;font-family:Arial,sans-serif;color:#292720'>" +
    "<table role='presentation' width='100%' cellspacing='0' cellpadding='0' style='max-width:620px;margin:0 auto;background:#ffffff;border:1px solid #e9e7e1;border-radius:14px'><tr><td style='padding:32px 28px'>" +
    "<div style='font-size:13px;font-weight:700;letter-spacing:1px;color:#625f58'>MALKIAA STUDIO</div>" +
    "<h1 style='font-size:24px;line-height:1.3;margin:20px 0;color:#292720'>" + escapeHtml(copy.title) + "</h1>" +
    "<p style='font-size:15px;line-height:1.6;margin:0 0 12px'>"+ escapeHtml(copy.greeting) + "</p>" +
    "<p style='font-size:15px;line-height:1.6;margin:0 0 16px'>" + escapeHtml(copy.intro) + "</p>" +
    (message ? "<p style='font-size:14px;line-height:1.65;white-space:normal;margin:0 0 20px'>" + safeMessage + "</p>" : "") +
    "<table role='presentation' width='100%' cellspacing='0' cellpadding='0' style='border-collapse:collapse;background:#fffefa;border:1px solid #e9e7e1'>" +
    [["Request ID",safeId],["Service",safeService],["Status",safeStatus]].map((row,i) =>
      "<tr><td style='padding:11px 12px;border-bottom:1px solid #e9e7e1;color:#625f58;font-size:13px;width:38%'>" + escapeHtml(copy.labels[i]) + "</td><td style='padding:11px 12px;border-bottom:1px solid #e9e7e1;color:#292720;font-size:14px;overflow-wrap:anywhere'>" + row[1] + "</td></tr>"
    ).join("") + "</table>" +
    "<p style='text-align:center;margin:24px 0 20px'><a href='" + COMMISSION_TRACK_URL + "' style='display:inline-block;background:#f4c84a;color:#292720;text-decoration:none;font-weight:700;padding:13px 22px;border-radius:8px'>" + escapeHtml(copy.button) + "</a></p>" +
    "<p style='font-size:12px;line-height:1.5;color:#625f58;text-align:center;margin:0'>" + escapeHtml(copy.footer) + "</p>" +
    "</td></tr></table></body></html>";
  const text = [
    "Malkiaa Studio",
    "",
    copy.title,
    "",
    copy.greeting,
    "",
    copy.intro,
    ...(message ? ["", message] : []),
    "",
    copy.labels[0] + ": " + id,
    copy.labels[1] + ": " + service,
    copy.labels[2] + ": " + status,
    "",
    copy.button + ": " + COMMISSION_TRACK_URL,
    "",
    copy.footer
  ].join("\n");
  return { subject: commissionHeaderText(copy.subject, 240), html, text, locale: language };
}

async function sendClientUpdateEmail(db: any, order: any, update: any, eventType: string, locale: string, notification: any, delivery: typeof deliverEmail = deliverEmail): Promise<any> {
  if (locale === "id" && !CLIENT_UPDATE_INDONESIAN_TEMPLATE_APPROVED) {
    throw new Error("Indonesian update email copy is a draft pending owner approval.");
  }
  validateClientUpdateEvent(update, update?.id, eventType);
  const config = await getEmailConfig(db);
  const recipient = clean(order?.form?.email, 254).toLowerCase();
  if (!recipient || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    throw new Error("The saved commission does not have a valid client email.");
  }
  const rendered = buildClientUpdateEmail(order, update, eventType, locale);
  const kind = "client_evt_" + eventType + "_" + update.id;
  return await delivery(db, config, {
    to: recipient,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    orderId: order.id,
    kind,
    idempotencyKey: order.id + ":client:" + update.id,
    replyTo: commissionReplyTo(config),
    existingId: notification?.id,
    previousAttempts: Number(notification?.attempts) || 0,
    eventId: update.id,
    eventType,
    locale: rendered.locale,
    logRecipient: maskEmail(recipient)
  });
}
// CLIENT_UPDATE_EMAIL_HELPERS_END

async function addSignedFinalFileUrls(db: any, track: any) {
  const files = Array.isArray(track?.finalFiles) ? track.finalFiles : [];
  const signedFiles = await Promise.all(files.map(async (file: any) => {
    if (!file?.path || !(file.path.startsWith("incoming/") && /^[A-Za-z0-9-]{20,80}$/.test(file.path.slice(9)))) {
      return { name: file?.name, type: file?.type, unavailable: true };
    }
    const { data, error } = await db.storage.from("references").createSignedUrl(file.path, 60 * 60);
    if (error || !data?.signedUrl) {
      console.error("final artwork signed URL failed", { orderId: track.id, path: file.path, error });
      return { name: file.name, type: file.type, unavailable: true };
    }
    return { name: file.name, type: file.type, path: file.path, url: data.signedUrl };
  }));
  return { ...track, finalFiles: signedFiles };
}

async function requireOwner(
  req: Request,
  db: any,
): Promise<{ ok: true; user: any } | { ok: false; status: number; error: string }> {
  const authorization = req.headers.get("Authorization") || "";
  const token = authorization.replace(/^Bearer\s+/i, "").trim();
  if (!token) return { ok: false, status: 401, error: "Sign in as the Creator before using this action." };
  const { data, error } = await db.auth.getUser(token);
  if (error || !data?.user) {
    return { ok: false, status: 401, error: "Your Creator session is invalid or expired. Please sign in again." };
  }
  const { data: admin, error: adminError } = await db.from("admins")
    .select("user_id").eq("user_id", data.user.id).maybeSingle();
  if (adminError || !admin) {
    return { ok: false, status: 403, error: "This account is not authorized as the Malkiaa Studio Creator." };
  }
  return { ok: true, user: data.user };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);

  const url = Deno.env.get("SUPABASE_URL");
  // Support both legacy service_role JWT and the current named secret API key.
  let serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!serviceKey) {
    try {
      const secretKeys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}");
      serviceKey = secretKeys.default || "";
    } catch {
      serviceKey = "";
    }
  }
  if (!url || !serviceKey) {
    return json({ error: "Supabase server secret key is not available to this function." }, 503);
  }

  const db = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    const body = await req.json();
    const action = clean(body?.action, 40);

    if (action === "get_draft_site") {
      const owner = await requireOwner(req, db);
      if (!owner.ok) return json({ error: owner.error }, owner.status);
      const { data, error } = await db.from("app_settings")
        .select("value").eq("key", "site_draft").maybeSingle();
      if (error) return json({ error: "Could not load the website draft." }, 500);
      return json({ site: data?.value || null });
    }

    if (action === "save_draft_site") {
      const owner = await requireOwner(req, db);
      if (!owner.ok) return json({ error: owner.error }, owner.status);
      const site = body?.site;
      if (!site || typeof site !== "object" || Array.isArray(site)) return json({ error: "Website draft is invalid." }, 400);
      if (JSON.stringify(site).length > 4_000_000) return json({ error: "Website draft is too large." }, 413);
      const { error } = await db.from("app_settings").upsert({
        key: "site_draft", value: site, updated_at: new Date().toISOString(),
      }, { onConflict: "key" });
      if (error) {
        console.error("website draft save failed", error);
        return json({ error: "Could not save website draft." }, 500);
      }
      return json({ ok: true });
    }

    if (action === "get_site") {
      const { data, error } = await db.from("app_settings")
        .select("value").eq("key", "site_content").maybeSingle();
      if (error) {
        console.error("published site content lookup failed", error);
        return json({ error: "Could not load the published website content." }, 500);
      }
      return json({ site: data?.value || null });
    }


    if (action === "submit") {
      const order = body?.order;
      const form = order?.form;
      const email = clean(form?.email, 254).toLowerCase();
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return json({ error: "A valid client email is required." }, 400);
      }
      if (!order?.serviceId || !form || typeof form !== "object" || Array.isArray(form)) {
        return json({ error: "Incomplete commission request." }, 400);
      }

      const { data: siteRow, error: siteError } = await db.from("app_settings")
        .select("value").eq("key", "site_content").maybeSingle();
      if (siteError || !siteRow?.value) {
        console.error("server pricing configuration lookup failed", siteError);
        return json({ error: "Commission pricing is temporarily unavailable. Please contact the studio." }, 503);
      }
      const pricing = calculateServerEstimate(siteRow.value, order);
      if (!pricing.ok) return json({ error: pricing.error }, 400);
      if (pricing.clientEstimateMismatch) {
        console.warn("client estimate differed from server calculation; server estimate applied", {
          serviceId: order.serviceId,
          submittedEstimate: Number(order?.estimate?.total),
          serverEstimate: pricing.estimate.total,
        });
      }


      const idempotencyKey = clean(body?.idempotencyKey, 180);
      if (!/^[A-Za-z0-9._:-]{16,180}$/.test(idempotencyKey)) {
        return json({ error: "A valid submission idempotency key is required. Please refresh the form and try again." }, 400);
      }

      const { data: generatedId, error: idError } = await db.rpc("next_commission_id");
      if (idError || !generatedId) {
        console.error("commission ID generation failed", idError);
        return json({ error: "Could not generate a commission number. Please try again." }, 500);
      }
      const id = clean(generatedId, 40);
      if (!/^COMMISSION-[0-9]{4}-[0-9]{4,}$/.test(id)) {
        return json({ error: "Invalid generated commission number." }, 500);
      }

      const safeForm = { ...form, email };
      const safeOrder = {
        id,
        created_at: new Date().toISOString(),
        createdAt: clean(order.createdAt, 50) || new Date().toISOString(),
        status: "Pending Review",
        payment: "Unpaid",
        serviceId: clean(order.serviceId, 100),
        serviceTitle: pricing.serviceTitle,
        tierName: pricing.tierName,
        form: safeForm,
        estimate: pricing.estimate,
        notes: "",
        finalPrice: null,
        extraLines: "",
      };
      const safeTrack = {
        id,
        created_at: new Date().toISOString(),
        createdAt: clean(order.createdAt, 50) || new Date().toISOString(),
        serviceTitle: safeOrder.serviceTitle,
        status: "Pending Review",
        payment: "Unpaid",
        estimate: pricing.estimate.total,
        custom: pricing.estimate.custom,
        emailHash: await sha256(email + "|" + id),
        client_name: clean(form?.name, 120) || "Client",
        proposal: null,
        updates: [],
        finalFiles: [],
      };
      const idempotencyHash = await sha256("commission-submit|" + idempotencyKey);
      const requestHash = await sha256(JSON.stringify({
        serviceId: safeOrder.serviceId,
        serviceTitle: safeOrder.serviceTitle,
        tierName: safeOrder.tierName,
        form: safeOrder.form,
        estimate: safeOrder.estimate,
      }));
      const { data: submission, error: submitError } = await db.rpc("submit_commission_atomic", {
        p_idempotency_key_hash: idempotencyHash,
        p_request_hash: requestHash,
        p_order: safeOrder,
        p_track: safeTrack,
      });
      if (submitError || !submission?.track?.id) {
        const message = String(submitError?.message || "");
        if (message.includes("IDEMPOTENCY_KEY_CONFLICT") || message.includes("IDEMPOTENCY_KEY_RETIRED")) {
          return json({ error: "This submission key was already used. Please refresh the form before submitting a different request." }, 409);
        }
        console.error("atomic commission submission failed", submitError);
        return json({ error: "Could not save this commission request. Please try again." }, 500);
      }

      const savedTrack = submission.track;
      const savedOrder = { ...safeOrder, id: savedTrack.id };
      const notifications = submission.duplicate === true ? [] : await sendCommissionEmails(db, savedOrder, safeForm)
        .catch((error) => {
          console.error("commission notification failed", error);
          return [];
        });
      const { emailHash: _privateEmailHash, ...publicTrack } = savedTrack;
      return json({ track: publicTrack, notifications, duplicate: submission.duplicate === true }, submission.duplicate === true ? 200 : 201);
    }

    if (action === "creator_track") {
      const owner = await requireOwner(req, db);
      if (!owner.ok) return json({ error: owner.error }, owner.status);
      const id = clean(body?.id, 40).toUpperCase();
      const { data: track, error } = await db.from("order_tracks").select("*").eq("id", id).maybeSingle();
      if (error || !track) return json({ error: "Tracking record was not found." }, 404);
      const { emailHash: _privateHash, ...safeTrack } = await addSignedFinalFileUrls(db, track);
      return json({ track: safeTrack });
    }

    if (action === "creator_save_commission") {
      const owner = await requireOwner(req, db);
      if (!owner.ok) return json({ error: owner.error }, owner.status);
      const id = clean(body?.id, 40).toUpperCase();
      const orderPatch = body?.order;
      const trackPatch = body?.track;
      if (!/^COMMISSION-[0-9]{4}-[0-9]{4,}$/.test(id) ||
          !orderPatch || typeof orderPatch !== "object" || Array.isArray(orderPatch) ||
          !trackPatch || typeof trackPatch !== "object" || Array.isArray(trackPatch)) {
        return json({ error: "Invalid commission save payload." }, 400);
      }
      const requestedStatus = clean(orderPatch.status, 40);
      const payment = clean(orderPatch.payment, 30);
      const status = payment === "Paid" && requestedStatus === "Awaiting Payment" ? "Paid" : requestedStatus;
      const allowedStatuses = ["Pending Review", "Reviewing", "Proposal Sent", "Awaiting Client Approval", "Awaiting Payment", "Paid", "In Progress", "Waiting for Feedback", "Revision", "Completed", "Cancelled", "Rejected"];
      const allowedPayments = ["Unpaid", "Invoice sent", "Paid", "Refunded"];
      if (!allowedStatuses.includes(status) || !allowedPayments.includes(payment)) {
        return json({ error: "Invalid commission or payment status." }, 400);
      }
      const finalPrice = orderPatch.finalPrice == null || orderPatch.finalPrice === "" ? null : Number(orderPatch.finalPrice);
      if (finalPrice !== null && (!Number.isFinite(finalPrice) || finalPrice < 0)) {
        return json({ error: "Final price must be a valid non-negative amount." }, 400);
      }
      const patch: Record<string, unknown> = {};
      for (const key of ["proposal", "updates", "finalFiles", "estimate", "custom"]) {
        if (Object.prototype.hasOwnProperty.call(trackPatch, key)) patch[key] = trackPatch[key];
      }
      if (patch.updates !== undefined) {
        if (!Array.isArray(patch.updates)) return json({ error: "Tracking updates must be an array." }, 400);
        const { data: existingTrack, error: existingTrackError } = await db.from("order_tracks")
          .select("updates").eq("id", id).maybeSingle();
        if (existingTrackError || !existingTrack) return json({ error: "Tracking record was not found." }, 404);
        try {
          patch.updates = normalizeCommissionUpdates(patch.updates, status, existingTrack.updates || []);
        } catch (error) {
          return json({ error: clean((error as Error)?.message, 240) || "Tracking updates are invalid." }, 400);
        }
      }
      if (patch.finalFiles !== undefined && !Array.isArray(patch.finalFiles)) return json({ error: "Final artwork files must be an array." }, 400);
      if (patch.finalFiles !== undefined && patch.finalFiles.some((file: any) =>
        !file || typeof file !== "object" || Array.isArray(file) ||
        typeof file.name !== "string" || !file.name.trim() ||
        typeof file.path !== "string" || !(file.path.startsWith("incoming/") && /^[A-Za-z0-9-]{20,80}$/.test(file.path.slice(9))) ||
        (file.url && String(file.url).startsWith("blob:"))
      )) return json({ error: "Every Finished Art file must be uploaded to permanent Storage before saving." }, 422);
      if (patch.proposal !== undefined && patch.proposal !== null && (typeof patch.proposal !== "object" || Array.isArray(patch.proposal))) {
        return json({ error: "Proposal data is invalid." }, 400);
      }
      if (patch.estimate !== undefined && (!Number.isFinite(Number(patch.estimate)) || Number(patch.estimate) < 0)) {
        return json({ error: "Tracking estimate is invalid." }, 400);
      }
      const { data: savedTrack, error: saveError } = await db.rpc("sync_commission_state", {
        p_commission_id: id,
        p_status: status,
        p_payment: payment,
        p_notes: clean(orderPatch.notes, 5000),
        p_final_price: finalPrice,
        p_extra_lines: String(orderPatch.extraLines || "").slice(0, 5000),
        p_track_patch: patch,
      });
      if (saveError || !savedTrack?.id) {
        console.error("atomic commission state save failed", { id, error: saveError });
        return json({ error: "Could not synchronize commission, payment, and tracking data." }, 500);
      }
      const { emailHash: _privateHash, ...publicTrack } = savedTrack;
      return json({ ok: true, track: publicTrack });
    }

    if (action === "public_board") {
      const { data, error } = await db.from("order_tracks")
        .select("id,created_at,client_name,serviceTitle,status")
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) {
        console.error("public commission board query failed", error);
        return json({ error: "Could not load the public commission board." }, 500);
      }
      const items = (data || []).map((item: any) => ({
        id: item.id,
        createdAt: item.created_at,
        clientName: item.client_name,
        serviceTitle: item.serviceTitle,
        status: item.status,
      }));
      return json({ items });
    }


    if (action === "track") {
      const id = clean(body?.id, 40).toUpperCase();
      const email = clean(body?.email, 254).toLowerCase();
      const forwardedFor = req.headers.get("x-forwarded-for") || "";
      const ipAddress = clean(
        req.headers.get("cf-connecting-ip") ||
        req.headers.get("x-real-ip") ||
        forwardedFor.split(",")[0] ||
        "unknown",
        100,
      );
      const ipHash = await sha256("track-ip|" + ipAddress);
      const rateEmailHash = await sha256("track-email|" + email);
      const { data: rateResult, error: rateError } = await db.rpc("record_track_attempt", {
        p_ip_hash: ipHash,
        p_email_hash: rateEmailHash,
        p_request_id: id,
      });
      if (rateError || !rateResult) {
        console.error("tracking rate-limit check failed", rateError);
        return json({ error: "No order matches that Request ID and email." }, 503);
      }
      if (rateResult.allowed !== true) {
        return json({ error: "No order matches that Request ID and email." }, 429);
      }

      if (!id || !email) return json({ error: "No order matches that Request ID and email." }, 404);
      const { data: track } = await db.from("order_tracks")
        .select("*").eq("id", id).maybeSingle();
      const suppliedHash = await sha256(email + "|" + id);
      if (!track || track.emailHash !== suppliedHash) {
        return json({ error: "No order matches that Request ID and email." }, 404);
      }

      const { error: markError } = await db.rpc("mark_track_attempt_success", {
        p_attempt_id: rateResult.attempt_id,
      });
      if (markError) {
        // Fail closed for subsequent attempts: this lookup remains counted as
        // failed rather than silently weakening the rate limit.
        console.error("could not mark tracking attempt successful", markError);
      }

      const { emailHash: _privateHash, ...publicTrack } = await addSignedFinalFileUrls(db, track);
      const { data: existingReview } = await db.from("client_reviews")
        .select("id").eq("commission_id", id).maybeSingle();
      return json({ track: publicTrack, reviewSubmitted: Boolean(existingReview) });
    }

    if (action === "submit_review") {
      const id = clean(body?.id, 40).toUpperCase();
      const email = clean(body?.email, 254).toLowerCase();
      const rating = Number(body?.rating);
      const message = clean(body?.message, 1200);
      const isAnonymous = body?.isAnonymous === true;
      if (!id || !email || !Number.isInteger(rating) || rating < 1 || rating > 5 ||
          message.length < 10) {
        return json({ error: "Please provide a valid rating and a review of at least 10 characters." }, 400);
      }

      const { data: track } = await db.from("order_tracks")
        .select("id,status,emailHash,client_name").eq("id", id).maybeSingle();
      const suppliedHash = await sha256(email + "|" + id);
      if (!track || track.emailHash !== suppliedHash) {
        return json({ error: "No order matches that Request ID and email." }, 404);
      }
      if (track.status !== "Completed") {
        return json({ error: "Reviews can only be submitted after a commission is completed." }, 409);
      }

      const { data: existingReview } = await db.from("client_reviews")
        .select("id").eq("commission_id", id).maybeSingle();
      if (existingReview) {
        return json({ error: "A review has already been submitted for this commission." }, 409);
      }

      const { data: review, error } = await db.from("client_reviews").insert({
        commission_id: id,
        rating,
        message,
        display_name: isAnonymous ? "Anonymous" : (clean(track.client_name, 120) || "Client"),
        is_anonymous: isAnonymous,
        status: "pending",
      }).select("id,status").single();
      if (error) {
        if (error.code === "23505") {
          return json({ error: "A review has already been submitted for this commission." }, 409);
        }
        console.error("client review submission failed", error);
        return json({ error: "Could not submit your review. Please try again." }, 500);
      }
      return json({ ok: true, status: review.status, message: "Thank you. Your review has been sent for approval." }, 201);
    }

    if (action === "public_reviews") {
      const { data, error } = await db.from("client_reviews")
        .select("id,rating,message,display_name,is_anonymous,created_at")
        .eq("status", "approved")
        .order("created_at", { ascending: false })
        .limit(30);
      if (error) {
        console.error("public reviews lookup failed", error);
        return json({ error: "Could not load client reviews." }, 500);
      }
      return json({ reviews: data || [] });
    }

    if (action === "reviews_admin_list") {
      const owner = await requireOwner(req, db);
      if (!owner.ok) return json({ error: owner.error }, owner.status);
      const { data, error } = await db.from("client_reviews")
        .select("*").order("created_at", { ascending: false }).limit(200);
      if (error) {
        console.error("creator reviews lookup failed", error);
        return json({ error: "Could not load client reviews." }, 500);
      }
      return json({ reviews: data || [] });
    }

    if (action === "reviews_admin_update") {
      const owner = await requireOwner(req, db);
      if (!owner.ok) return json({ error: owner.error }, owner.status);
      const id = clean(body?.id, 80);
      const status = clean(body?.status, 20);
      if (!id || !["approved", "hidden"].includes(status)) {
        return json({ error: "Invalid review moderation request." }, 400);
      }
      const { error } = await db.from("client_reviews")
        .update({ status, moderated_at: new Date().toISOString() }).eq("id", id);
      if (error) {
        console.error("review moderation failed", error);
        return json({ error: "Could not update this review." }, 500);
      }
      return json({ ok: true });
    }

    if (action === "reviews_admin_delete") {
      const owner = await requireOwner(req, db);
      if (!owner.ok) return json({ error: owner.error }, owner.status);
      const id = clean(body?.id, 80);
      if (!id) return json({ error: "A review ID is required." }, 400);
      const { error } = await db.from("client_reviews").delete().eq("id", id);
      if (error) {
        console.error("review deletion failed", error);
        return json({ error: "Could not delete this review." }, 500);
      }
      return json({ ok: true });
    }


    if (action === "delete_commission") {
      const owner = await requireOwner(req, db);
      if (!owner.ok) return json({ error: owner.error }, owner.status);
      const id = clean(body?.id, 40).toUpperCase();
      if (!/^COMMISSION-[0-9]{4}-[0-9]{4,}$/.test(id)) return json({ error: "Invalid commission ID." }, 400);
      const { data: deleted, error } = await db.rpc("delete_commission_atomic", {
        p_commission_id: id,
      });
      if (error) {
        console.error("atomic commission deletion failed", error);
        return json({ error: "Could not delete this commission." }, 500);
      }
      if (deleted !== true) return json({ error: "Commission request was not found." }, 404);
      return json({ ok: true, id });
    }

    if (action === "respond") {
      const id = clean(body?.id, 40).toUpperCase();
      const email = clean(body?.email, 254).toLowerCase();
      const response = clean(body?.response, 20);
      const note = clean(body?.text, 1000);
      if (!id || !email || !["Accepted", "Declined"].includes(response)) {
        return json({ error: "Invalid proposal response." }, 400);
      }
      const { data: track } = await db.from("order_tracks")
        .select("*").eq("id", id).maybeSingle();
      const suppliedHash = await sha256(email + "|" + id);
      if (!track || track.emailHash !== suppliedHash) {
        return json({ error: "No order matches that Request ID and email." }, 404);
      }
      if (!track.proposal) return json({ error: "A proposal is not available for this order yet." }, 409);

      const proposal = { ...(track.proposal || {}), response };
      const updates = Array.isArray(track.updates) ? track.updates : [];
      updates.push({
        at: new Date().toISOString(),
        from: "client",
        text: note || "Client: " + response,
      });
      const status = response === "Accepted" ? "Awaiting Payment" : "Cancelled";
      const { data: order, error: orderError } = await db.from("commission_requests")
        .select("notes,finalPrice,extraLines").eq("id", id).maybeSingle();
      if (orderError || !order) {
        console.error("client response commission lookup failed", orderError);
        return json({ error: "Could not load the commission record." }, 500);
      }
      const { data: updated, error } = await db.rpc("sync_commission_state", {
        p_commission_id: id,
        p_status: status,
        p_payment: track.payment || "Unpaid",
        p_notes: order.notes || "",
        p_final_price: order.finalPrice,
        p_extra_lines: order.extraLines || "",
        p_track_patch: { proposal, updates },
      });
      if (error || !updated?.id) {
        console.error("client response synchronization failed", error);
        return json({ error: "Could not synchronize your proposal response." }, 500);
      }
      const { emailHash: _privateHash, ...publicTrack } = updated;
      return json({ track: publicTrack });
    }

    if (action === "upload") {
      const type = clean(body?.type, 100);
      const size = Number(body?.size);
      if (!allowedTypes.has(type)) return json({ error: "Unsupported reference file type." }, 400);
      if (!Number.isFinite(size) || size <= 0 || size > 10 * 1024 * 1024) {
        return json({ error: "Reference files must be 10 MB or smaller." }, 400);
      }
      const path = "incoming/" + crypto.randomUUID();
      const { data, error } = await db.storage.from("references").createSignedUploadUrl(path);
      if (error || !data) {
        console.error("signed upload URL failed", error);
        return json({ error: "Could not prepare reference upload." }, 500);
      }
      return json({ path, token: data.token });
    }

    if (action === "portfolio_upload") {
      const owner = await requireOwner(req, db);
      if (!owner.ok) return json({ error: owner.error }, owner.status);

      const base64 = typeof body?.base64 === "string" ? body.base64 : "";
      const contentType = clean(body?.contentType, 80).toLowerCase();
      if (contentType !== "image/webp" || !base64 || base64.length > 5_600_000 ||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
        return json({ error: "Invalid image upload. Please choose a supported image and try again." }, 400);
      }

      let bytes: Uint8Array;
      try {
        const binary = atob(base64);
        if (!binary.length || binary.length > 4 * 1024 * 1024) {
          return json({ error: "Image is too large. The compressed image must be 4 MB or smaller." }, 413);
        }
        bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
      } catch {
        return json({ error: "The image data could not be decoded." }, 400);
      }

      const bucketName = "site-media";
      const { data: bucket, error: bucketLookupError } = await db.storage.getBucket(bucketName);
      if (!bucket) {
        const { error: createBucketError } = await db.storage.createBucket(bucketName, {
          public: true,
          fileSizeLimit: 4 * 1024 * 1024,
          allowedMimeTypes: ["image/webp"],
        });
        if (createBucketError && !/already exists|duplicate/i.test(createBucketError.message || "")) {
          console.error("site media bucket creation failed", createBucketError, bucketLookupError);
          return json({ error: "Could not initialise permanent image storage." }, 503);
        }
      }

      const path = owner.user.id + "/" + crypto.randomUUID() + ".webp";
      const { error: uploadError } = await db.storage.from(bucketName).upload(path, bytes, {
        contentType,
        cacheControl: "31536000",
        upsert: false,
      });
      if (uploadError) {
        console.error("site media upload failed", uploadError);
        return json({ error: "Could not save the image to permanent storage." }, 500);
      }
      const { data: publicData } = db.storage.from(bucketName).getPublicUrl(path);
      return json({ ok: true, bucket: bucketName, path, url: publicData.publicUrl });
    }

    if (action === "save_site") {
      const owner = await requireOwner(req, db);
      if (!owner.ok) return json({ error: owner.error }, owner.status);
      const site = body?.site;
      if (!site || typeof site !== "object" || Array.isArray(site)) {
        return json({ error: "Website content is invalid." }, 400);
      }
      const serialized = JSON.stringify(site);
      if (serialized.length > 4_000_000) {
        return json({ error: "Website content is too large to save. Please reduce or replace large embedded images." }, 413);
      }
      const { error } = await db.from("app_settings").upsert({
        key: "site_content",
        value: site,
        updated_at: new Date().toISOString(),
      }, { onConflict: "key" });
      if (error) {
        console.error("published site content save failed", error);
        return json({ error: "Could not save website content." }, 500);
      }
      // Once a draft is published, remove the old private draft so it cannot
      // overwrite the newly published version when the owner opens the editor.
      const { error: draftError } = await db.from("app_settings").delete().eq("key", "site_draft");
      if (draftError) console.error("published draft cleanup failed", draftError);
      return json({ ok: true });
    }

    if (action === "set_client_updates_muted") {
      const owner = await requireOwner(req, db);
      if (!owner.ok) return json({ error: owner.error }, owner.status);
      const id = clean(body?.id, 40).toUpperCase();
      if (!/^COMMISSION-[0-9]{4}-[0-9]{4,}$/.test(id) || typeof body?.muted !== "boolean") {
        return json({ error: "A valid commission ID and boolean muted value are required." }, 400);
      }
      const { data: updated, error } = await db.from("commission_requests")
        .update({ client_updates_muted: body.muted })
        .eq("id", id)
        .select("id,client_updates_muted")
        .maybeSingle();
      if (error) {
        console.error("client update mute change failed", { id, error });
        return json({ error: "Could not update the client email preference." }, 500);
      }
      if (!updated) return json({ error: "Commission request was not found." }, 404);
      return json({ ok: true, id: updated.id, muted: updated.client_updates_muted === true });
    }

    if (action === "notify_update") {
      const owner = await requireOwner(req, db);
      if (!owner.ok) return json({ error: owner.error }, owner.status);
      const id = clean(body?.id, 40).toUpperCase();
      const eventId = clean(body?.eventId, 36).toLowerCase();
      const eventType = clean(body?.eventType, 30);
      const locale = body?.locale === undefined ? "en" : body.locale;
      if (!/^COMMISSION-[0-9]{4}-[0-9]{4,}$/.test(id)) return json({ error: "A valid commission ID is required." }, 400);
      if (!CLIENT_UPDATE_EVENT_TYPES.has(eventType)) return json({ error: "Unknown client update event type.", code: "INVALID_EVENT_TYPE" }, 400);
      if (locale !== "en" && locale !== "id") return json({ error: "Locale must be en or id.", code: "INVALID_LOCALE" }, 400);
      if (locale === "id" && !CLIENT_UPDATE_INDONESIAN_TEMPLATE_APPROVED) {
        return json({ error: "The Indonesian email template is a draft and is waiting for owner approval.", code: "ID_TEMPLATE_PENDING_APPROVAL" }, 409);
      }

      const { data: order, error: orderError } = await db.from("commission_requests")
        .select("id,form,serviceTitle,status,client_updates_muted")
        .eq("id", id).maybeSingle();
      if (orderError || !order) return json({ error: "Commission request was not found." }, 404);
      if (order.client_updates_muted === true) return json({ error: "Client update emails are muted for this commission.", code: "CLIENT_UPDATES_MUTED" }, 409);

      const { data: track, error: trackError } = await db.from("order_tracks")
        .select("id,updates,finalFiles").eq("id", id).maybeSingle();
      if (trackError || !track) return json({ error: "Tracking record was not found." }, 404);
      const update = (Array.isArray(track.updates) ? track.updates : []).find((item: any) => item?.id === eventId);
      try {
        validateClientUpdateEvent(update, eventId, eventType);
      } catch (error) {
        return json({ error: clean((error as Error)?.message, 240) || "The saved update cannot be emailed.", code: "INVALID_UPDATE_EVENT" }, 400);
      }

      if (eventType === "finished_art") {
        try {
          validateClientUpdateFilesForEvent(eventType, track);
        } catch {
          return json({
            error: "Every Finished Art file must be uploaded to permanent Storage.",
            code: "FINISHED_ART_FILES_NOT_READY"
          }, 409);
        }
      }

      const recipient = clean(order.form?.email, 254).toLowerCase();
      if (!recipient || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
        return json({ error: "The saved commission does not have a valid client email.", code: "INVALID_RECIPIENT" }, 409);
      }
      const notificationKind = "client_evt_" + eventType + "_" + eventId;
      const { data: reservation, error: reservationError } = await db.rpc("reserve_client_update_notification", {
        p_order_id: id,
        p_event_id: eventId,
        p_event_type: eventType,
        p_locale: locale,
        p_kind: notificationKind,
        p_recipient: maskEmail(recipient)
      });
      if (reservationError || !reservation) {
        console.error("client update email reservation failed", { id, eventId, error: reservationError });
        return json({ error: "Could not reserve this update email. No email was sent.", code: "RESERVATION_FAILED" }, 503);
      }
      if (reservation.code === "QUOTA_RESERVED") {
        return json({ error: "The studio email safety limit has been reached for the last 24 hours. New client update emails are paused to reserve capacity for order confirmations.", code: "QUOTA_RESERVED" }, 429);
      }
      if (reservation.code === "ORDER_LIMIT") {
        return json({ error: "This commission has reached the limit of five new update emails in the last 24 hours.", code: "ORDER_UPDATE_LIMIT" }, 429);
      }
      if (reservation.code === "ALREADY_SENT") {
        return json({ ok: true, status: "sent", duplicate: true, notificationId: reservation.notification_id, message: "This update email was already sent." });
      }
      if (reservation.code === "IN_PROGRESS") {
        return json({ error: "This update email is already being processed. Check the email history before trying again.", code: "EMAIL_IN_PROGRESS" }, 409);
      }
      if (reservation.code !== "RESERVED" || !reservation.notification_id) {
        return json({ error: "The update email could not be reserved.", code: "RESERVATION_FAILED" }, 503);
      }

      const reservedLocale = reservation.locale === "id" ? "id" : "en";
      const result = await sendClientUpdateEmail(db, order, update, eventType, reservedLocale, {
        id: reservation.notification_id,
        attempts: reservation.attempts
      });
      if (result.status === "sent") return json({ ok: true, status: "sent", notificationId: result.id, recipient: maskEmail(recipient), duplicate: result.duplicate === true });
      const code = result.errorCode || "EMAIL_DELIVERY_FAILED";
      return json({
        ok: false,
        status: "failed",
        error: code === "QUOTA_EXHAUSTED"
          ? "The Google Mail recipient quota is exhausted. This update is saved and can be retried after the quota resets."
          : "The update email could not be sent. The saved event remains available for retry.",
        code,
        notificationId: result.id,
        recipient: maskEmail(recipient)
      }, code === "QUOTA_EXHAUSTED" ? 429 : 502);
    }

    if (action === "test") {
      const owner = await requireOwner(req, db);
      if (!owner.ok) return json({ error: owner.error }, owner.status);
      return json({
        status: "disabled",
        message: "Standalone test emails are disabled. Verify email delivery with a test commission addressed to a client test inbox.",
      }, 409);
    }

    if (action === "retry") {
      const owner = await requireOwner(req, db);
      if (!owner.ok) return json({ error: owner.error }, owner.status);
      const id = clean(body?.id, 80);
      if (!id) return json({ error: "A commission ID is required." }, 400);
      const { data: failed, error: failedError } = await db.from("notifications")
        .select("*").eq("order_id", id).eq("status", "failed");
      if (failedError) {
        console.error("failed notification lookup failed", failedError);
        return json({ error: "Could not load failed notifications." }, 500);
      }
      const { data: order, error: orderError } = await db.from("commission_requests")
        .select("*").eq("id", id).maybeSingle();
      if (orderError || !order) return json({ error: "Commission request was not found." }, 404);
      const results = [];
      const config = await getEmailConfig(db);
      const { data: retryTrack, error: retryTrackError } = await db.from("order_tracks")
        .select("updates").eq("id", id).maybeSingle();
      if (retryTrackError || !retryTrack) return json({ error: "Tracking record was not found." }, 404);
      const retryUpdates = Array.isArray(retryTrack.updates) ? retryTrack.updates : [];
      const failedOrderNotifications = (failed || []).filter((item: any) =>
        item.kind === "client" || item.kind === "artist" ||
        (typeof item.kind === "string" && item.kind.startsWith("client_evt_") && item.event_id)
      );
      for (const item of failedOrderNotifications) {
        const isArtist = item.kind === "artist";
        if (item.event_id && item.event_type) {
          if (order.client_updates_muted === true) {
            results.push({ id: item.id, status: "skipped", code: "CLIENT_UPDATES_MUTED" });
            continue;
          }
          const update = retryUpdates.find((entry: any) => entry?.id === item.event_id);
          if (!update || update.from !== "artist" || update.kind !== item.event_type ||
              !CLIENT_UPDATE_STATUSES.has(update.statusAtTime)) {
            results.push({ id: item.id, status: "failed", code: "SAVED_EVENT_NOT_FOUND" });
            continue;
          }
          const locale = item.locale === "id" ? "id" : "en";
          if (locale === "id" && !CLIENT_UPDATE_INDONESIAN_TEMPLATE_APPROVED) {
            results.push({ id: item.id, status: "skipped", code: "ID_TEMPLATE_PENDING_APPROVAL" });
            continue;
          }
          results.push(await sendClientUpdateEmail(db, order, update, item.event_type, locale, {
            id: item.id,
            attempts: Number(item.attempts) || 0
          }));
          continue;
        }
        const html = isArtist
          ? creatorEmailHtml(order)
          : commissionEmailHtml(order, clean(order.form?.name, 120), commissionReplyTo(config));
        const plainText = isArtist
          ? creatorEmailText(order)
          : commissionEmailText(order, clean(order.form?.name, 120), commissionReplyTo(config));
        results.push(await deliverEmail(db, config, {
          to: clean(item.recipient, 254),
          subject: isArtist
            ? "Order baru: " + id
            : commissionHeaderText("We received your commission request (" + id + ") - Malkiaa Studio", 240),
          html,
          text: plainText,
          orderId: id,
          kind: item.kind,
          idempotencyKey: id + ":" + item.kind,
          replyTo: isArtist ? clean(order.form?.email, 254) : commissionReplyTo(config),
          existingId: item.id,
          previousAttempts: Number(item.attempts) || 0,
        }));
      }
      return json({ notifications: results });
    }

    return json({ error: "Unknown API action." }, 400);
  } catch (error) {
    console.error("commission-api error", error);
    return json({ error: "Unexpected server error." }, 500);
  }
});
