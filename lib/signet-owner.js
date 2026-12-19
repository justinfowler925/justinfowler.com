import { createHash, createPublicKey, verify } from "node:crypto";

export const OWNER_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAXwjqPhgQcYN5eZ3tyjebsANr0dCmX5TJ0/azLcvU42s=
-----END PUBLIC KEY-----
`;

export function canonicalJson(value) {
  if (value === undefined) return "";
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "";
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    .join(",")}}`;
}

export function requestBytes(req) {
  if (typeof req.rawBody === "string") return req.rawBody;
  if (Buffer.isBuffer(req.rawBody)) return req.rawBody.toString("utf8");
  if (typeof req.body === "string") return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString("utf8");
  return "";
}

async function readStream(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

export async function captureRawBody(req) {
  const direct = requestBytes(req);
  if (direct) return direct;
  if (req?.body && typeof req.body.getReader === "function") return readStream(req.body);
  if (req?.body && typeof req.body === "object") return "";
  if (req == null || typeof req[Symbol.asyncIterator] !== "function") return "";
  return readStream(req);
}

export function ownerAuthed(req, publicKeyPem) {
  if (!publicKeyPem) return false;
  const time = String(req.headers["x-signet-time"] || "");
  const sig = String(req.headers["x-signet-sig"] || "");
  if (!/^\d{10,16}$/.test(time) || !sig) return false;
  if (Math.abs(Date.now() - Number(time)) > 5 * 60 * 1000) return false;
  const url = new URL(req.url || "/", "https://justinfowler.com");
  const method = String(req.method || "GET").toUpperCase();
  const path = `${url.pathname}${url.search}`;
  const key = createPublicKey(publicKeyPem);
  const signature = Buffer.from(sig, "base64url");
  const checks = [requestBytes(req)];
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) checks.push(canonicalJson(req.body));
  return checks.some((body) => {
    try {
      const bodyHash = createHash("sha256").update(body).digest("base64url");
      const message = Buffer.from(`${time}\n${method}\n${path}\n${bodyHash}`);
      return verify(null, message, key, signature);
    } catch {
      return false;
    }
  });
}
