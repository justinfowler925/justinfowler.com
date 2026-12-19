import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import { PDFDocument } from "pdf-lib";
import { createApi, memoryStore, signedDate } from "../lib/signet.js";
import { canonicalJson, captureRawBody, ownerAuthed } from "../lib/signet-owner.js";

const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

async function pdf() {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return Buffer.from(await doc.save()).toString("base64");
}

function harness(fetchImpl) {
  process.env.ADMIN_SECRET = "desk-secret";
  delete process.env.RESEND_API_KEY;
  const api = createApi(memoryStore(), { fetchImpl, deskEmails: ["justin@justinfowler.com"] });
  const cookies = new Map();
  async function call(method, action, body, extra = {}) {
    const headers = {
      cookie: [...cookies.entries()].map(([key, value]) => `${key}=${value}`).join("; "),
      "x-signet": extra.intent === false ? "" : "1",
      "user-agent": "test",
      ...extra.headers,
    };
    const res = {
      statusCode: 0,
      headers: {},
      body: Buffer.alloc(0),
      setHeader(name, value) {
        this.headers[name.toLowerCase()] = value;
      },
      end(payload) {
        this.body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || "");
      },
    };
    const query = new URLSearchParams({ action, ...extra.query });
    await api.handle({ method, url: `/api/signet?${query}`, headers, body: body || {} }, res);
    const set = res.headers["set-cookie"];
    if (set) {
      const [pair] = set.split(";");
      const [key, value] = pair.split("=");
      if (!value) cookies.delete(key);
      else cookies.set(key, value);
    }
    const type = String(res.headers["content-type"] || "");
    const json = type.includes("json") ? JSON.parse(res.body.toString("utf8") || "{}") : null;
    return { status: res.statusCode, json, headers: res.headers, body: res.body };
  }
  return { call };
}

test("queue does not send mail, and a signer cannot sign early", async () => {
  let fetches = 0;
  const { call } = harness(async () => {
    fetches += 1;
    return { ok: true, text: async () => "" };
  });
  const created = await call("POST", "create", {
    title: "Sample lane",
    pdfBase64: await pdf(),
    recipients: [
      { name: "Ada Signer", email: "tenant@example.com", role: "Tenant" },
      { name: "Justin Fowler", email: "", role: "Landlord", owner: true },
    ],
  });
  assert.equal(created.status, 401);
  assert.equal((await call("POST", "login", { email: "nope@example.com" }, { intent: false })).status, 401);
  assert.equal((await call("POST", "login", { email: "justin@justinfowler.com" }, { intent: false })).status, 200);
  const made = await call("POST", "create", {
    title: "Sample lane",
    pdfBase64: await pdf(),
    recipients: [
      { name: "Ada Signer", email: "tenant@example.com", role: "Tenant" },
      { name: "Justin Fowler", email: "", role: "Landlord", owner: true },
    ],
  });
  assert.equal(made.status, 200);
  const id = made.json.id;
  const tenant = made.json.recipients[0].id;
  const owner = made.json.recipients[1].id;
  const fields = await call("POST", "fields", {
    fields: [
      { recipientId: tenant, type: "signature", page: 0, x: 0.1, y: 0.7, w: 0.3, h: 0.05 },
      { recipientId: tenant, type: "date", page: 0, x: 0.5, y: 0.7, w: 0.3, h: 0.04 },
      { recipientId: tenant, type: "text", page: 0, x: 0.1, y: 0.6, w: 0.4, h: 0.04, label: "Address" },
      { recipientId: owner, type: "signature", page: 0, x: 0.1, y: 0.4, w: 0.3, h: 0.05 },
      { recipientId: owner, type: "date", page: 0, x: 0.5, y: 0.4, w: 0.3, h: 0.04 },
    ],
  }, { query: { id } });
  assert.equal(fields.status, 200);
  const queued = await call("POST", "queue", { subject: "Please sign", body: "Hello\n\n{{link}}\n" }, { query: { id } });
  assert.equal(queued.status, 200);
  assert.equal(queued.json.status, "queued");
  assert.equal(fetches, 0);
  const token = queued.json.recipients.find((person) => !person.owner).token;
  assert.equal((await call("POST", "login", { email: "tenant@example.com" }, { intent: false })).status, 401);
  const early = await call("POST", "complete", { consent: true, signaturePng: PNG, text: {} }, { query: { token }, intent: false });
  assert.equal(early.status, 423);
  const held = await call("GET", "open", null, { query: { token }, intent: false });
  assert.equal(held.json.held, true);
  await call("POST", "logout", {}, { intent: false });
  const denied = await call("POST", "create", { title: "Nope", pdfBase64: await pdf(), recipients: [{ name: "Ada Signer", email: "tenant@example.com" }] });
  assert.equal(denied.status, 401);
});

test("owner sign stamps today and ignores a typed date", async () => {
  const { call } = harness(async () => ({ ok: true, text: async () => "" }));
  assert.equal((await call("POST", "login", { email: "nope@example.com" }, { intent: false })).status, 401);
  assert.equal((await call("POST", "login", { email: "justin@justinfowler.com" }, { intent: false })).status, 200);
  const made = await call("POST", "create", {
    title: "Sample lane",
    pdfBase64: await pdf(),
    recipients: [
      { name: "Ada Signer", email: "tenant@example.com", role: "Tenant" },
      { name: "Justin Fowler", role: "Landlord", owner: true },
    ],
  });
  const id = made.json.id;
  const tenant = made.json.recipients[0].id;
  const owner = made.json.recipients[1].id;
  const placed = await call("POST", "fields", {
    fields: [
      { id: "text_owner_1", recipientId: owner, type: "text", page: 0, x: 0.1, y: 0.2, w: 0.4, h: 0.04, label: "Note" },
      { id: "date_owner_1", recipientId: owner, type: "date", page: 0, x: 0.5, y: 0.4, w: 0.32, h: 0.04 },
      { recipientId: owner, type: "signature", page: 0, x: 0.1, y: 0.4, w: 0.3, h: 0.05 },
      { recipientId: tenant, type: "signature", page: 0, x: 0.1, y: 0.7, w: 0.3, h: 0.05 },
      { recipientId: tenant, type: "date", page: 0, x: 0.5, y: 0.7, w: 0.32, h: 0.04 },
    ],
  }, { query: { id } });
  assert.equal(placed.status, 200);
  await call("POST", "queue", { subject: "Please sign", body: "Hello\n\n{{link}}\n" }, { query: { id } });
  const signed = await call("POST", "owner-sign", {
    consent: true,
    signaturePng: PNG,
    text: { text_owner_1: "11 Birch Trail", date_owner_1: "January 1, 1999" },
  }, { query: { id } });
  assert.equal(signed.status, 200, JSON.stringify(signed.json));
  const ownerDate = signed.json.fields.find((field) => field.id === "date_owner_1");
  const tenantDate = signed.json.fields.find((field) => field.recipientId === tenant && field.type === "date");
  assert.equal(ownerDate.value, signedDate(new Date()));
  assert.equal(ownerDate.value.includes("1999"), false);
  assert.equal(tenantDate.value, null);
  assert.equal(signed.json.recipients.find((person) => person.owner).status, "signed");
  assert.equal(signed.json.status, "queued");
});

test("send hands the invite to Gmail and does not call a mail api", async () => {
  let fetches = 0;
  const { call } = harness(async () => {
    fetches += 1;
    return { ok: true, async text() { return ""; } };
  });
  await call("POST", "login", { email: "justin@justinfowler.com" }, { intent: false });
  const made = await call("POST", "create", {
    title: "Sample lane",
    pdfBase64: await pdf(),
    recipients: [{ name: "Ada Signer", email: "tenant@example.com", role: "Tenant" }],
  });
  const id = made.json.id;
  const tenant = made.json.recipients[0].id;
  await call("POST", "fields", {
    fields: [
      { recipientId: tenant, type: "signature", page: 0, x: 0.1, y: 0.7, w: 0.3, h: 0.05 },
      { id: "date_tenant_1", recipientId: tenant, type: "date", page: 0, x: 0.5, y: 0.7, w: 0.32, h: 0.04 },
      { id: "text_tenant_1", recipientId: tenant, type: "text", page: 0, x: 0.1, y: 0.5, w: 0.4, h: 0.04, label: "Address" },
    ],
  }, { query: { id } });
  await call("POST", "queue", { subject: "Please sign", body: "Sign\n\n{{link}}\n" }, { query: { id } });
  const sent = await call("POST", "send", {}, { query: { id } });
  assert.equal(fetches, 0);
  assert.equal(sent.status, 200);
  assert.equal(sent.json.status, "sent");
  assert.equal(sent.json.delivery[0].gmail, undefined);
  assert.match(sent.json.events.find((event) => event.type === "sent").detail, /^Marked sent for tenant@example.com$/);
  assert.match(sent.json.delivery[0].text, /\/sign\/\?s=/);
  const moved = await call("POST", "fields", {
    fields: [
      { recipientId: tenant, type: "signature", page: 0, x: 0.2, y: 0.55, w: 0.3, h: 0.05 },
      { id: "date_tenant_1", recipientId: tenant, type: "date", page: 0, x: 0.55, y: 0.55, w: 0.32, h: 0.04 },
      { id: "text_tenant_1", recipientId: tenant, type: "text", page: 0, x: 0.2, y: 0.4, w: 0.4, h: 0.04, label: "Address" },
    ],
  }, { query: { id } });
  assert.equal(moved.status, 200, JSON.stringify(moved.json));
  assert.equal(moved.json.fields.find((field) => field.type === "signature").x, 0.2);
  const stillSent = await call("POST", "queue", { subject: "Please sign", body: "Sign\n\n{{link}}\n" }, { query: { id } });
  assert.equal(stillSent.status, 200, JSON.stringify(stillSent.json));
  assert.equal(stillSent.json.status, "sent");
  const again = await call("POST", "send", {}, { query: { id } });
  assert.equal(again.status, 200);
  assert.equal(again.json.events.filter((event) => event.type === "sent").length, 1);
  const list = await call("GET", "get", null, { query: { id } });
  assert.equal(list.json.status, "sent");
  const token = list.json.recipients[0].token;
  const lockedOpen = await call("GET", "open", null, { query: { token }, intent: false });
  assert.equal(lockedOpen.json.locked, true);
  assert.equal(lockedOpen.json.fields, undefined);
  assert.equal((await call("GET", "sign-pdf", null, { query: { token }, intent: false })).status, 401);
  assert.equal((await call("POST", "unlock", { email: "other@example.com" }, { query: { token }, intent: false })).status, 401);
  assert.equal((await call("POST", "unlock", { email: "tenant@example.com" }, { query: { token }, intent: false })).status, 200);
  const finished = await call("POST", "complete", {
    consent: true,
    signaturePng: PNG,
    text: { text_tenant_1: "11 Birch Trail", date_tenant_1: "January 1, 1999" },
  }, { query: { token }, intent: false });
  assert.equal(finished.status, 200, JSON.stringify(finished.json));
  assert.equal(finished.json.done, true);
  const date = finished.json.fields.find((field) => field.id === "date_tenant_1");
  assert.equal(date.value, signedDate(new Date()));
  const locked = await call("POST", "fields", {
    fields: [{ recipientId: tenant, type: "signature", page: 0, x: 0.3, y: 0.5, w: 0.3, h: 0.05 }],
  }, { query: { id } });
  assert.equal(locked.status, 409);
  await call("POST", "login", { email: "justin@justinfowler.com" }, { intent: false });
  const lockedDesk = await call("POST", "fields", {
    fields: [{ recipientId: tenant, type: "signature", page: 0, x: 0.3, y: 0.5, w: 0.3, h: 0.05 }],
  }, { query: { id } });
  assert.equal(lockedDesk.status, 409);
  delete process.env.RESEND_API_KEY;
});

test("the customer email does not open the desk, and an owner signature does", async () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const api = createApi(memoryStore(), { ownerPublicKey: publicKey.export({ type: "spki", format: "pem" }) });
  const body = JSON.stringify({
    title: "Sample lane",
    pdfBase64: await pdf(),
    recipients: [{ name: "Ada Signer", email: "tenant@example.com", role: "Tenant" }],
  });
  const time = String(Date.now());
  const path = "/api/signet?action=create";
  const hash = createHash("sha256").update(body).digest("base64url");
  const sig = sign(null, Buffer.from(`${time}\nPOST\n${path}\n${hash}`), privateKey).toString("base64url");
  const res = {
    statusCode: 0,
    headers: {},
    body: Buffer.alloc(0),
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    end(payload) { this.body = Buffer.from(payload || ""); },
  };
  await api.handle({
    method: "POST",
    url: path,
    headers: { "x-signet": "1", "x-signet-time": time, "x-signet-sig": sig },
    rawBody: body,
    body: JSON.parse(body),
  }, res);
  assert.equal(res.statusCode, 200, res.body.toString("utf8"));
  const denied = {
    statusCode: 0,
    headers: {},
    body: Buffer.alloc(0),
    setHeader() {},
    end(payload) { this.body = Buffer.from(payload || ""); },
  };
  await api.handle({
    method: "POST",
    url: "/api/signet?action=login",
    headers: { "x-signet-time": time },
    rawBody: JSON.stringify({ email: "tenant@example.com" }),
    body: { email: "tenant@example.com" },
  }, denied);
  assert.equal(denied.statusCode, 401);
});

test("owner auth uses the raw POST body, not the parsed object", async () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pem = publicKey.export({ type: "spki", format: "pem" });
  const raw = JSON.stringify({ consent: true, text: {} });
  const time = String(Date.now());
  const path = "/api/signet?action=owner-sign&id=packet";
  const hash = createHash("sha256").update(raw).digest("base64url");
  const sig = sign(null, Buffer.from(`${time}\nPOST\n${path}\n${hash}`), privateKey).toString("base64url");
  const headers = { "x-signet-time": time, "x-signet-sig": sig };
  assert.equal(ownerAuthed({ method: "POST", url: path, headers, rawBody: raw, body: { consent: true, text: {} } }, pem), true);
  const spaced = '{"text": {}, "consent": true}';
  const spacedHash = createHash("sha256").update(spaced).digest("base64url");
  const spacedSig = sign(null, Buffer.from(`${time}\nPOST\n${path}\n${spacedHash}`), privateKey).toString("base64url");
  assert.equal(
    ownerAuthed({ method: "POST", url: path, headers: { "x-signet-time": time, "x-signet-sig": spacedSig }, body: { consent: true, text: {} } }, pem),
    false,
  );
  async function* chunks() {
    yield Buffer.from(raw.slice(0, 8));
    yield Buffer.from(raw.slice(8));
  }
  const captured = await captureRawBody(chunks());
  assert.equal(captured, raw);
  const canonical = canonicalJson({ text: {}, consent: true });
  const canonicalHash = createHash("sha256").update(canonical).digest("base64url");
  const canonicalSig = sign(null, Buffer.from(`${time}\nPOST\n${path}\n${canonicalHash}`), privateKey).toString("base64url");
  assert.equal(
    ownerAuthed(
      { method: "POST", url: path, headers: { "x-signet-time": time, "x-signet-sig": canonicalSig }, body: { text: {}, consent: true } },
      pem,
    ),
    true,
  );
});
