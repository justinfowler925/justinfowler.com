import { createHash, createPublicKey, verify } from "node:crypto";

export const OWNER_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAXwjqPhgQcYN5eZ3tyjebsANr0dCmX5TJ0/azLcvU42s=
-----END PUBLIC KEY-----
`;

export function requestBytes(req) {
  if (typeof req.rawBody === "string") return req.rawBody;
  if (Buffer.isBuffer(req.rawBody)) return req.rawBody.toString("utf8");
  if (typeof req.body === "string") return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString("utf8");
  return "";
}

export async function captureRawBody(req) {
  const direct = requestBytes(req);
  if (direct) return direct;
  if (req?.body && typeof req.body === "object") return "";
  if (req == null || typeof req[Symbol.asyncIterator] !== "function") return "";
  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

export function ownerAuthed(req, publicKeyPem) {
  if (!publicKeyPem) return false;
  const time = String(req.headers["x-signet-time"] || "");
  const sig = String(req.headers["x-signet-sig"] || "");
  if (!/^\d{10,16}$/.test(time) || !sig) return false;
  if (Math.abs(Date.now() - Number(time)) > 5 * 60 * 1000) return false;
  const url = new URL(req.url || "/", "https://justinfowler.com");
  const bodyHash = createHash("sha256").update(requestBytes(req)).digest("base64url");
  const message = Buffer.from(`${time}\n${String(req.method || "GET").toUpperCase()}\n${url.pathname}${url.search}\n${bodyHash}`);
  try {
    return verify(null, message, createPublicKey(publicKeyPem), Buffer.from(sig, "base64url"));
  } catch {
    return false;
  }
}
