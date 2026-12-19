import { createApi } from "../lib/signet.js";
import { OWNER_PUBLIC_KEY, captureRawBody } from "../lib/signet-owner.js";
import { blobStore, fileStore } from "../lib/signet-store.js";

const store = process.env.BLOB_READ_WRITE_TOKEN
  ? blobStore()
  : fileStore(process.env.SIGNET_DIR || "/tmp/signet-data");

const api = createApi(store, { allowFirst: true, ownerPublicKey: OWNER_PUBLIC_KEY });

export const config = { api: { bodyParser: false } };

export default async function handler(req, res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "no-store");
  const raw = await captureRawBody(req);
  req.rawBody = raw;
  if (raw) {
    try {
      req.body = JSON.parse(raw);
    } catch {
      req.body = {};
    }
  } else if (!req.body || typeof req.body !== "object") {
    req.body = {};
  }
  return api.handle(req, res);
}
