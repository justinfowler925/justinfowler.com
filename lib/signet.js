import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { ownerAuthed } from "./signet-owner.js";

export const CONSENT =
  "I agree to sign this document electronically. I intend this signature to be my signature on the document, and I can download a copy.";

const WEEK = 60 * 60 * 24 * 7 * 1000;
const TYPES = new Set(["signature", "date", "name", "text"]);

export function adminSecret() {
  return (process.env.ADMIN_SECRET || process.env.HOLLYWOOD_FEEDBACK_ADMIN_SECRET || "").trim();
}

export function secretsMatch(input, secret) {
  if (!secret || !input) return false;
  const left = createHash("sha256").update(String(input)).digest();
  const right = createHash("sha256").update(secret).digest();
  return timingSafeEqual(left, right);
}

export function sealSession(secret, email, now = Date.now(), extra = {}) {
  const payload = Buffer.from(JSON.stringify({ exp: now + WEEK, email: String(email || ""), ...extra })).toString("base64url");
  const sig = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function readSession(value, secret, now = Date.now()) {
  if (!value || !secret) return null;
  const dot = value.lastIndexOf(".");
  if (dot <= 0) return null;
  const payload = value.slice(0, dot);
  const sig = value.slice(dot + 1);
  const expected = createHmac("sha256", secret).update(payload).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const body = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    const email = String(body.email || "").trim().toLowerCase();
    if (typeof body.exp !== "number" || body.exp <= now || !email) return null;
    return { email, token: typeof body.token === "string" ? body.token : "" };
  } catch {
    return null;
  }
}

export function sessionValid(value, secret, now = Date.now()) {
  return Boolean(readSession(value, secret, now));
}

export function signedDate(date) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

function chicagoTime(date) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    month: "long",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function nid() {
  return randomBytes(12).toString("base64url");
}

function ntoken() {
  return randomBytes(32).toString("base64url");
}

function clean(value, max, label) {
  const text = String(value ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim();
  if (!text) throw fail(`${label} is required.`);
  if (text.length > max) throw fail(`${label} is too long.`);
  return text;
}

export function fail(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function isPdf(bytes) {
  return bytes.subarray(0, 5).toString("utf8") === "%PDF-";
}

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function parseCookie(header, name) {
  const source = header || "";
  for (const part of source.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return "";
}

function pngBytes(dataUrl) {
  const match = String(dataUrl || "").match(/^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) throw fail("The signature has to be a PNG.");
  const bytes = Buffer.from(match[1].replace(/\s/g, ""), "base64");
  if (bytes.length < 40 || bytes.length > 700000) throw fail("That signature image is the wrong size.");
  if (bytes[0] !== 0x89) throw fail("The signature has to be a PNG.");
  return bytes;
}

export async function pageCount(pdf) {
  const doc = await PDFDocument.load(pdf);
  return doc.getPageCount();
}

function wrap(line, width) {
  if (line.length <= width) return [line];
  const out = [];
  let current = "";
  for (const word of line.split(" ")) {
    const next = current ? `${current} ${word}` : word;
    if (next.length > width) {
      if (current) out.push(current);
      current = word;
    } else current = next;
  }
  if (current) out.push(current);
  return out;
}

export async function buildSignedPdf(input) {
  const doc = await PDFDocument.load(input.original);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const pages = doc.getPages();
  for (const field of input.fields) {
    const page = pages[field.page];
    if (!page) continue;
    const { width, height } = page.getSize();
    const boxW = field.w * width;
    const boxH = field.h * height;
    const x = field.x * width;
    const y = height - field.y * height - boxH;
    if (field.type === "signature") {
      if (!field.image || field.image.length < 8) continue;
      const embedded = await doc.embedPng(field.image);
      const scale = Math.min(boxW / embedded.width, boxH / embedded.height);
      const drawW = embedded.width * scale;
      const drawH = embedded.height * scale;
      page.drawImage(embedded, {
        x: x + (boxW - drawW) / 2,
        y: y + (boxH - drawH) / 2,
        width: drawW,
        height: drawH,
      });
      continue;
    }
    const text = (field.value ?? "").trim();
    if (!text) continue;
    const size = Math.max(8, Math.min(boxH * 0.62, 12));
    page.drawText(text.slice(0, 180), {
      x: x + 2,
      y: y + Math.max(2, (boxH - size) / 2),
      size,
      font,
      color: rgb(0.07, 0.06, 0.05),
    });
  }
  if (input.includeCertificate) {
    const page = doc.addPage([612, 792]);
    const ink = rgb(0.05, 0.04, 0.035);
    const mute = rgb(0.35, 0.33, 0.31);
    page.drawText("Certificate of completion", { x: 48, y: 740, size: 20, font: bold, color: ink });
    page.drawText("Electronic signature record kept by Justin Fowler.", { x: 48, y: 716, size: 11, font, color: mute });
    const lines = [
      `Document: ${input.title}`,
      `Envelope: ${input.envelopeId}`,
      `Original SHA-256: ${input.originalSha}`,
      "",
      "Each person below agreed to sign electronically.",
      "",
    ];
    for (const person of input.recipients) {
      lines.push(`${person.role}: ${person.name}${person.email ? ` <${person.email}>` : ""}`);
      lines.push(person.signedAt ? `Signed: ${chicagoTime(new Date(person.signedAt))} (Chicago)` : "Signed: not yet");
      if (person.ip) lines.push(`Network address reported to the server: ${person.ip}`);
      lines.push("");
    }
    lines.push(`Consent: ${CONSENT}`);
    let cursor = 680;
    for (const line of lines) {
      for (const chunk of wrap(line, 86)) {
        if (cursor < 48) break;
        page.drawText(chunk, { x: 48, y: cursor, size: 10, font, color: ink });
        cursor -= 14;
      }
    }
  }
  return Buffer.from(await doc.save());
}

function publicOrigin(req) {
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "justinfowler.com").split(",")[0].trim();
  const proto = String(req.headers["x-forwarded-proto"] || "https").split(",")[0].trim();
  return `${proto}://${host}`;
}

function clientIp(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return (forwarded || req.socket?.remoteAddress || "").slice(0, 80);
}

async function rebuild(store, envelope, certificate) {
  const original = await store.getBytes(`${envelope.id}/original`);
  if (!original) throw fail("The original PDF is missing.", 500);
  const signed = await buildSignedPdf({
    original,
    title: envelope.title,
    envelopeId: envelope.id,
    originalSha: envelope.originalSha,
    includeCertificate: certificate,
    recipients: envelope.recipients,
    fields: envelope.fields.map((field) => {
      const person = envelope.recipients.find((item) => item.id === field.recipientId);
      return {
        ...field,
        image: field.type === "signature" && person?.signaturePng ? Buffer.from(person.signaturePng, "base64") : null,
      };
    }),
  });
  await store.putBytes(`${envelope.id}/signed`, signed);
}

function defaultBody(recipients) {
  const person = recipients.find((item) => !item.owner);
  const first = person?.name.split(" ")[0] || "Hello";
  return `${first},\n\nA document is ready for your signature. Open the link and type your name in the browser. The date is stamped for you. Nothing opens in Acrobat.\n\n{{link}}\n\nJustin Fowler`;
}

function viewEnvelope(envelope) {
  return {
    id: envelope.id,
    title: envelope.title,
    status: envelope.status,
    message: envelope.message,
    emailSubject: envelope.emailSubject,
    emailBody: envelope.emailBody,
    emailError: envelope.emailError,
    completionMailedAt: envelope.completionMailedAt || null,
    completionMailError: envelope.completionMailError || null,
    createdAt: envelope.createdAt,
    queuedAt: envelope.queuedAt,
    sentAt: envelope.sentAt,
    completedAt: envelope.completedAt,
    pageCount: envelope.pageCount,
    recipients: envelope.recipients.map((person) => ({
      id: person.id,
      name: person.name,
      email: person.email,
      role: person.role,
      order: person.order,
      owner: person.owner,
      status: person.status,
      signedAt: person.signedAt,
      token: person.token,
    })),
    fields: envelope.fields,
    events: envelope.events,
    datePreview: signedDate(new Date()),
  };
}

function assertReady(envelope) {
  for (const person of envelope.recipients) {
    const signature = envelope.fields.some(
      (field) => field.recipientId === person.id && field.type === "signature" && field.required !== false,
    );
    if (!signature) throw fail(`${person.name} needs a signature field.`);
  }
}

export function createApi(store, options = {}) {
  const secret = () => options.secret?.() ?? adminSecret();
  const attempts = new Map();
  const deskEmails = new Set((options.deskEmails || []).map(normalizeEmail).filter(Boolean));
  const allowFirst = Boolean(options.allowFirst);

  function limited(key, max, windowMs) {
    const now = Date.now();
    const rows = (attempts.get(key) || []).filter((time) => now - time < windowMs);
    if (rows.length >= max) return true;
    rows.push(now);
    attempts.set(key, rows);
    return false;
  }

  function setSession(res, email) {
    const cookie = sealSession(secret(), email);
    res.setHeader(
      "Set-Cookie",
      `signet_session=${cookie}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${WEEK / 1000}${process.env.NODE_ENV === "production" ? "; Secure" : ""}`,
    );
  }

  function setSignerCookie(res, email, token) {
    const cookie = sealSession(secret(), email, Date.now(), { token });
    res.setHeader(
      "Set-Cookie",
      `signet_signer=${cookie}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${WEEK / 1000}${process.env.NODE_ENV === "production" ? "; Secure" : ""}`,
    );
  }

  function signerUnlocked(req, token, person) {
    const session = readSession(parseCookie(req.headers.cookie, "signet_signer"), secret());
    if (!session || !person?.email) return false;
    return session.email === normalizeEmail(person.email) && session.token === token;
  }

  async function accessFor(email) {
    const normalized = normalizeEmail(email);
    if (!normalized) return { role: null, email: "", owner: false };
    if (deskEmails.has(normalized)) return { role: "desk", email: normalized, owner: true };
    return { role: null, email: normalized, owner: false };
  }

  function canTouch(envelope, gate) {
    if (gate?.owner) return true;
    if (!gate?.email) return false;
    if (gate.role === "desk" && deskEmails.has(gate.email)) return true;
    return false;
  }

  function viewFor(envelope, gate) {
    const view = viewEnvelope(envelope);
    const ownerHere = envelope.recipients.some((person) => person.owner && person.email && person.email === gate?.email);
    if (gate?.owner || (gate?.role === "desk" && deskEmails.has(gate.email)) || ownerHere) return view;
    view.recipients = view.recipients.map((person) => ({
      ...person,
      token: person.email && person.email === gate?.email ? person.token : "",
    }));
    return view;
  }

  async function handle(req, res) {
    try {
      const url = new URL(req.url || "/", "https://justinfowler.com");
      const action = url.searchParams.get("action") || "";
      const session = readSession(parseCookie(req.headers.cookie, "signet_session"), secret());
      const owner = ownerAuthed(req, options.ownerPublicKey || "");
      const gate = owner
        ? { role: "desk", email: "justin@justinfowler.com", owner: true }
        : session
          ? await accessFor(session.email)
          : { role: null, email: "", owner: false };
      if (action === "login" && req.method === "POST") {
        if (limited(`login:${clientIp(req)}`, 8, 15 * 60 * 1000)) throw fail("Too many attempts. Wait and try again.", 429);
        const body = req.body || {};
        if (!secret()) throw fail("The desk is not ready yet.", 503);
        const email = normalizeEmail(body.email);
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw fail("Enter an email.");
        const next = await accessFor(email);
        if (!next.role) throw fail("Contracts are managed in Alicia.", 401);
        setSession(res, email);
        return json(res, 200, { ok: true, desk: next.role === "desk" });
      }
      if (action === "logout" && req.method === "POST") {
        res.setHeader("Set-Cookie", "signet_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
        return json(res, 200, { ok: true });
      }
      if (action === "session" && req.method === "GET") {
        return json(res, 200, { ok: Boolean(gate.role), desk: gate.role === "desk" });
      }
      if (action === "open" && req.method === "GET") {
        return json(res, 200, await openSigning(url.searchParams.get("token") || "", req));
      }
      if (action === "unlock" && req.method === "POST") {
        const token = url.searchParams.get("token") || "";
        const found = await store.findToken(token);
        if (!found) throw fail("This signing link is not valid.", 404);
        const email = normalizeEmail(req.body?.email);
        if (!found.person.email || email !== normalizeEmail(found.person.email)) {
          throw fail("That email does not match this invite.", 401);
        }
        setSignerCookie(res, email, token);
        const done = found.person.status === "signed" || found.envelope.status === "completed";
        return json(res, 200, { ok: true, done });
      }
      if (action === "sign-pdf" && req.method === "GET") {
        const token = url.searchParams.get("token") || "";
        const found = await store.findToken(token);
        if (!found) throw fail("This signing link is not valid.", 404);
        if (!signerUnlocked(req, token, found.person)) throw fail("Type the email the invite was sent to.", 401);
        return sendPdf(res, await signingPdf(token));
      }
      if (action === "complete" && req.method === "POST") {
        if (limited(`sign:${clientIp(req)}`, 20, 10 * 60 * 1000)) throw fail("Too many attempts. Wait and try again.", 429);
        return json(res, 200, await complete(req.body || {}, url.searchParams.get("token") || "", req));
      }
      if (action === "create" && req.method === "POST" && allowFirst && (await store.list()).length === 0) {
        if (req.headers["x-signet"] !== "1") throw fail("Rejected.", 400);
        const made = await create(req.body || {});
        const email = made.recipients.find((person) => person.email)?.email || "";
        if (email) setSession(res, email);
        return json(res, 200, viewFor(made, { role: "signer", email }));
      }
      if (!gate.role) throw fail("Contracts are managed in Alicia.", 401);
      if (req.method === "POST" && req.headers["x-signet"] !== "1") throw fail("Rejected.", 400);
      if (action === "list" && req.method === "GET") {
        const rows = (await store.list()).filter((row) => canTouch(row, gate));
        return json(res, 200, { envelopes: rows.map((row) => viewFor(row, gate)) });
      }
      if (action === "create" && req.method === "POST") {
        if (gate.role !== "desk") throw fail("The desk is locked.", 401);
        return json(res, 200, viewFor(await create(req.body || {}), gate));
      }
      const id = url.searchParams.get("id") || "";
      if (action === "get" && req.method === "GET") return json(res, 200, viewFor(await mustTouch(id, gate), gate));
      if (action === "pdf" && req.method === "GET") {
        const which = url.searchParams.get("which") === "signed" ? "signed" : "original";
        const envelope = await mustTouch(id, gate);
        const bytes = (await store.getBytes(`${id}/${which}`)) || (which === "signed" ? await store.getBytes(`${id}/original`) : null);
        if (!bytes) throw fail("The PDF is missing.", 404);
        return sendPdf(res, { bytes, title: envelope.title });
      }
      if (action === "fields" && req.method === "POST") return json(res, 200, viewFor(await saveFields(id, req.body?.fields || [], gate), gate));
      if (action === "queue" && req.method === "POST") return json(res, 200, viewFor(await queue(id, req.body || {}, gate), gate));
      if (action === "send" && req.method === "POST") {
        const sent = await send(id, publicOrigin(req), gate);
        return json(res, 200, { ...viewFor(sent.envelope, gate), delivery: sent.delivery });
      }
      if (action === "owner-sign" && req.method === "POST") return json(res, 200, viewFor(await ownerSign(id, req.body || {}, req, gate), gate));
      if (action === "replace" && req.method === "POST") return json(res, 200, viewFor(await replace(id, req.body || {}, gate), gate));
      if (action === "mark-mailed" && req.method === "POST") return json(res, 200, viewFor(await markMailed(id, gate, req.body || {}), gate));
      if (action === "mail-copy" && req.method === "POST") return json(res, 200, viewFor(await mailCopy(id, gate), gate));
      if (action === "void" && req.method === "POST") return json(res, 200, viewFor(await voidEnvelope(id, gate), gate));
      throw fail("Not found.", 404);
    } catch (error) {
      return json(res, error.status || 500, { error: error.status ? error.message : "Something went wrong." });
    }
  }

  async function must(id) {
    const envelope = await store.get(id);
    if (!envelope) throw fail("That packet is not on the desk.", 404);
    return envelope;
  }

  async function mustTouch(id, gate) {
    const envelope = await must(id);
    if (!canTouch(envelope, gate)) throw fail("That packet is not on the desk.", 404);
    return envelope;
  }

  async function save(envelope) {
    await store.put(envelope);
    return envelope;
  }

  async function create(body) {
    const pdf = Buffer.from(String(body.pdfBase64 || ""), "base64");
    if (!isPdf(pdf)) throw fail("That file is not a PDF.");
    if (pdf.length > 4 * 1024 * 1024) throw fail("Keep the PDF under 4 MB.");
    const pages = await pageCount(pdf);
    if (pages < 1 || pages > 40) throw fail("Use a PDF of 1 to 40 pages.");
    const people = Array.isArray(body.recipients) ? body.recipients : [];
    if (people.length < 1 || people.length > 6) throw fail("Add at least one signer.");
    const envelope = {
      id: nid(),
      title: clean(body.title, 160, "Title"),
      status: "draft",
      message: String(body.message || "").trim().slice(0, 4000),
      emailSubject: "",
      emailBody: "",
      emailError: null,
      completionMailedAt: null,
      completionMailError: null,
      originalSha: sha256(pdf),
      pageCount: pages,
      createdAt: new Date().toISOString(),
      queuedAt: null,
      sentAt: null,
      completedAt: null,
      recipients: people.map((person, index) => {
        const owner = Boolean(person.owner);
        const email = String(person.email || "").trim().toLowerCase();
        if (!owner && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw fail("Enter a real email for the signer.");
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw fail("That email is not valid.");
        return {
          id: nid(),
          name: clean(person.name, 120, "Name"),
          email,
          role: clean(person.role || "Signer", 40, "Role"),
          order: index + 1,
          owner,
          status: "waiting",
          token: ntoken(),
          signaturePng: null,
          signedAt: null,
          ip: null,
          userAgent: null,
        };
      }),
      fields: [],
      events: [{ at: new Date().toISOString(), type: "created", detail: clean(body.title, 160, "Title") }],
    };
    await store.putBytes(`${envelope.id}/original`, pdf);
    return save(envelope);
  }

  function openForEdits(envelope) {
    if (envelope.status === "void" || envelope.status === "completed" || envelope.status === "declined") {
      throw fail("This packet is closed.", 409);
    }
    if (envelope.recipients.some((person) => person.status === "signed")) {
      throw fail("Someone already signed, so the layout stays put.", 409);
    }
  }

  async function saveFields(id, fields, gate) {
    const envelope = await mustTouch(id, gate);
    openForEdits(envelope);
    if (fields.length > 40) throw fail("Too many fields.");
    const known = new Set(envelope.recipients.map((person) => person.id));
    envelope.fields = fields.map((field) => {
      if (!known.has(field.recipientId)) throw fail("That field is assigned to nobody.");
      if (!TYPES.has(field.type)) throw fail("Unknown field.");
      const page = Number(field.page);
      const x = Number(field.x);
      const y = Number(field.y);
      const w = Number(field.w);
      const h = Number(field.h);
      if (!Number.isInteger(page) || page < 0 || page >= envelope.pageCount) throw fail("Field is off the page.");
      for (const value of [x, y, w, h]) {
        if (!Number.isFinite(value) || value < 0 || value > 1) throw fail("Field is off the page.");
      }
      if (w < 0.02 || h < 0.015) throw fail("Field is too small.");
      return {
        id: typeof field.id === "string" && /^[A-Za-z0-9_-]{8,80}$/.test(field.id) ? field.id : nid(),
        recipientId: field.recipientId,
        type: field.type,
        page,
        x,
        y,
        w,
        h,
        required: field.required !== false,
        label: String(field.label || "").slice(0, 80),
        value: null,
      };
    });
    return save(envelope);
  }

  async function queue(id, body, gate) {
    const envelope = await mustTouch(id, gate);
    openForEdits(envelope);
    assertReady(envelope);
    envelope.emailSubject = clean(body.subject || envelope.emailSubject || `Please sign: ${envelope.title}`, 160, "Subject");
    envelope.emailBody = clean(body.body || envelope.emailBody || defaultBody(envelope.recipients), 8000, "Email");
    if (!envelope.emailBody.includes("{{link}}")) throw fail("The email needs a {{link}} where the signing link goes.");
    envelope.emailError = null;
    if (envelope.status === "draft" || envelope.status === "queued") {
      envelope.status = "queued";
      envelope.queuedAt = envelope.queuedAt || new Date().toISOString();
      envelope.events.push({ at: new Date().toISOString(), type: "queued", detail: "Held for review. No email was sent." });
    } else {
      envelope.events.push({ at: new Date().toISOString(), type: "updated", detail: "The message was updated. The layout stays editable until someone signs." });
    }
    return save(envelope);
  }

  async function send(id, origin, gate) {
    const envelope = await mustTouch(id, gate);
    openForEdits(envelope);
    if (envelope.status !== "queued" && envelope.status !== "sent") throw fail("Queue the packet before sending it.", 409);
    const targets = envelope.recipients.filter((person) => !person.owner && person.email && person.status !== "signed");
    if (targets.length === 0) throw fail("There is nobody to email.");
    const delivery = targets.map((person) => {
      const text = envelope.emailBody.replaceAll("{{link}}", `${origin}/sign/?s=${person.token}`);
      return { to: person.email, subject: envelope.emailSubject, text };
    });
    envelope.emailError = null;
    if (envelope.status !== "sent") {
      envelope.status = "sent";
      envelope.sentAt = new Date().toISOString();
      advance(envelope);
      envelope.events.push({
        at: envelope.sentAt,
        type: "sent",
        detail: `Marked sent for ${targets.map((person) => person.email).join(", ")}`,
      });
    }
    await save(envelope);
    return { envelope, delivery };
  }

  function advance(envelope) {
    if (envelope.recipients.some((person) => person.status === "declined")) {
      envelope.status = "declined";
      return;
    }
    if (envelope.recipients.every((person) => person.status === "signed")) return;
    let opened = false;
    for (const person of envelope.recipients) {
      if (person.status === "signed") continue;
      person.status = opened ? "waiting" : "current";
      opened = true;
    }
  }

  async function applySignature(envelope, person, body, req) {
    if (body.consent !== true) throw fail("Sign only if you agree to the electronic signature.");
    if (person.status === "signed") throw fail("You already signed this.", 409);
    const mine = envelope.fields.filter((field) => field.recipientId === person.id);
    const signature = pngBytes(body.signaturePng);
    if (mine.some((field) => field.type === "signature" && field.required !== false) && !signature) throw fail("A signature is required.");
    const texts = body.text || {};
    for (const field of mine) {
      if (field.type === "text" && field.required !== false && !String(texts[field.id] || "").trim()) {
        throw fail(`Fill in ${field.label || "the blank"}.`);
      }
    }
    const when = new Date();
    const dateValue = signedDate(when);
    person.status = "signed";
    person.signaturePng = signature.toString("base64");
    person.signedAt = when.toISOString();
    person.ip = clientIp(req);
    person.userAgent = String(req.headers["user-agent"] || "").slice(0, 300);
    for (const field of mine) {
      if (field.type === "date") field.value = dateValue;
      if (field.type === "name") field.value = person.name;
      if (field.type === "text") field.value = String(texts[field.id] || "").trim().slice(0, 240);
    }
    envelope.events.push({ at: when.toISOString(), type: "signed", detail: `${person.name} signed. Date stamped ${dateValue}.` });
    const everyone = envelope.recipients.every((item) => item.status === "signed");
    if (everyone && envelope.status === "sent") {
      await rebuild(store, envelope, true);
      envelope.status = "completed";
      envelope.completedAt = when.toISOString();
      envelope.events.push({ at: when.toISOString(), type: "completed", detail: "Every required signature is on the document." });
      envelope.completionMailedAt = null;
      envelope.completionMailError = null;
      envelope.events.push({
        at: when.toISOString(),
        type: "copy_ready",
        detail: "Signed copy is ready to send from justin@justinfowler.com.",
      });
    } else {
      await rebuild(store, envelope, false);
      if (envelope.status === "sent") advance(envelope);
    }
    await save(envelope);
    return dateValue;
  }

  async function ownerSign(id, body, req, gate) {
    const envelope = await mustTouch(id, gate);
    const owns = envelope.recipients.some((item) => item.owner && item.email && item.email === gate.email);
    if (!gate?.owner && !owns && !(gate.role === "desk" && deskEmails.has(gate.email))) throw fail("The desk is locked.", 401);
    if (envelope.status === "void" || envelope.status === "declined" || envelope.status === "completed") {
      throw fail("This packet can no longer be signed.", 409);
    }
    const person = envelope.recipients.find((item) => item.owner);
    if (!person) throw fail("There is no owner signature on this packet.", 404);
    await applySignature(envelope, person, body, req);
    return envelope;
  }

  async function openSigning(token, req) {
    if (!/^[A-Za-z0-9_-]{20,128}$/.test(token)) throw fail("This signing link is not valid.", 404);
    const found = await store.findToken(token);
    if (!found) throw fail("This signing link is not valid.", 404);
    const { envelope, person } = found;
    const held = envelope.status === "draft" || envelope.status === "queued" || envelope.status === "void";
    if (held) {
      return {
        held: true,
        title: envelope.title,
        status: envelope.status,
        recipientName: person.name,
        message: envelope.status === "void" ? "This packet was voided." : "This packet is still with Justin Fowler. It has not been sent.",
      };
    }
    if (!signerUnlocked(req, token, person)) return { locked: true };
    return {
      held: false,
      title: envelope.title,
      status: envelope.status,
      message: envelope.message,
      consent: CONSENT,
      datePreview: signedDate(new Date()),
      recipient: { id: person.id, name: person.name, role: person.role, status: person.status },
      fields: envelope.fields.map((field) => ({
        ...field,
        mine: field.recipientId === person.id,
        recipientName: envelope.recipients.find((item) => item.id === field.recipientId)?.name || "",
      })),
      done: person.status === "signed" || envelope.status === "completed",
    };
  }

  async function signingPdf(token) {
    const found = await store.findToken(token);
    if (!found) throw fail("This signing link is not valid.", 404);
    const { envelope } = found;
    if (envelope.status === "draft" || envelope.status === "void") {
      throw fail("This packet has not been sent yet.", 423);
    }
    const bytes = (await store.getBytes(`${envelope.id}/signed`)) || (await store.getBytes(`${envelope.id}/original`));
    if (!bytes) throw fail("The PDF is missing.", 404);
    return { bytes, title: envelope.title };
  }

  async function complete(body, token, req) {
    const found = await store.findToken(token);
    if (!found) throw fail("This signing link is not valid.", 404);
    const { envelope, person } = found;
    if (envelope.status === "void" || envelope.status === "declined") throw fail("This packet is closed.", 409);
    if (envelope.status !== "sent") throw fail("This packet has not been sent yet.", 423);
    if (!signerUnlocked(req, token, person)) throw fail("Type the email the invite was sent to.", 401);
    if (person.status !== "current") throw fail("It is not your turn yet.", 409);
    await applySignature(envelope, person, body, req);
    return openSigning(token, req);
  }

  async function markMailed(id, gate, body) {
    const envelope = await mustTouch(id, gate);
    if (envelope.status !== "completed") throw fail("It is not signed yet.", 409);
    envelope.completionMailedAt = new Date().toISOString();
    envelope.completionMailError = null;
    const messageId = String(body.messageId || "").slice(0, 80);
    envelope.events.push({
      at: envelope.completionMailedAt,
      type: "copy_mailed",
      detail: `Signed copy mailed from justin@justinfowler.com${messageId ? ` (${messageId})` : ""}.`,
    });
    return save(envelope);
  }

  async function mailCopy(id, gate) {
    const envelope = await mustTouch(id, gate);
    if (envelope.status !== "completed") throw fail("It is not signed yet.", 409);
    const mailed = await mailCompleted(store, envelope);
    envelope.completionMailedAt = mailed.sent ? new Date().toISOString() : envelope.completionMailedAt || null;
    envelope.completionMailError = mailed.sent ? null : mailed.error;
    await save(envelope);
    if (!mailed.sent) throw fail(mailed.error, 409);
    return envelope;
  }

  async function replace(id, body, gate) {
    const envelope = await mustTouch(id, gate);
    openForEdits(envelope);
    const pdf = Buffer.from(String(body.pdfBase64 || ""), "base64");
    if (!isPdf(pdf)) throw fail("That file is not a PDF.");
    if (pdf.length > 4 * 1024 * 1024) throw fail("Keep the PDF under 4 MB.");
    const pages = await pageCount(pdf);
    if (pages < 1 || pages > 40) throw fail("Use a PDF of 1 to 40 pages.");
    if (envelope.fields.some((field) => field.page >= pages)) throw fail("This PDF has fewer pages than the fields already placed.");
    envelope.originalSha = sha256(pdf);
    envelope.pageCount = pages;
    await store.putBytes(`${id}/original`, pdf);
    await store.putBytes(`${id}/signed`, Buffer.alloc(0));
    envelope.events.push({ at: new Date().toISOString(), type: "pdf_replaced", detail: "The PDF was replaced. No email was sent." });
    return save(envelope);
  }

  async function voidEnvelope(id, gate) {
    const envelope = await mustTouch(id, gate);
    if (envelope.status === "completed") throw fail("A completed packet stays on record.", 409);
    envelope.status = "void";
    envelope.events.push({ at: new Date().toISOString(), type: "void", detail: "Voided before completion." });
    return save(envelope);
  }

  return { handle };
}

export async function mailCompleted(store, envelope) {
  const targets = envelope.recipients.filter((person) => person.email && !person.owner).map((person) => person.email);
  if (!targets.length) return { sent: false, error: "There is nobody to email.", to: [] };
  const host = (process.env.SIGNET_SMTP_HOST || "").trim();
  const user = (process.env.SIGNET_SMTP_USER || "").trim();
  const pass = process.env.SIGNET_SMTP_PASS || "";
  if (!host || !user || !pass) {
    return { sent: false, error: "The justinfowler.com mailbox is not connected yet.", to: targets };
  }
  const pdf = await store.getBytes(`${envelope.id}/signed`);
  if (!pdf?.length) return { sent: false, error: "The signed PDF is missing.", to: targets };
  const nodemailer = await import("nodemailer");
  const port = Number(process.env.SIGNET_SMTP_PORT || 465);
  const transport = nodemailer.createTransport({
    host,
    port,
    secure: port !== 587,
    auth: { user, pass },
  });
  const filename = `${envelope.title.replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 80) || "signed"}.pdf`;
  const who = envelope.recipients.find((person) => !person.owner)?.name.split(" ")[0] || "Hello";
  await transport.sendMail({
    from: process.env.SIGNET_FROM || "Justin Fowler <justin@justinfowler.com>",
    to: targets,
    subject: `Signed copy: ${envelope.title}`,
    text: `${who},\n\nThe signed copy of ${envelope.title} is attached.\n\nJustin Fowler\nhttps://justinfowler.com\n`,
    attachments: [{ filename, content: pdf, contentType: "application/pdf" }],
  });
  return { sent: true, error: null, to: targets };
}

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

function sendPdf(res, { bytes, title }) {
  const name = `${String(title).replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 80) || "document"}.pdf`;
  res.statusCode = 200;
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(bytes);
}

export function memoryStore() {
  const docs = new Map();
  const files = new Map();
  return {
    async list() {
      return [...docs.values()];
    },
    async get(id) {
      const row = docs.get(id);
      return row ? structuredClone(row) : null;
    },
    async put(envelope) {
      docs.set(envelope.id, structuredClone(envelope));
    },
    async getBytes(key) {
      const bytes = files.get(key);
      return bytes && bytes.length ? Buffer.from(bytes) : null;
    },
    async putBytes(key, bytes) {
      files.set(key, Buffer.from(bytes));
    },
    async findToken(token) {
      for (const row of docs.values()) {
        if (!row.recipients.some((item) => item.token === token)) continue;
        const envelope = structuredClone(row);
        const person = envelope.recipients.find((item) => item.token === token);
        return { envelope, person };
      }
      return null;
    },
  };
}
