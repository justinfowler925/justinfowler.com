import { createApi } from "../lib/signet.js";
import { blobStore, fileStore } from "../lib/signet-store.js";

const store = process.env.BLOB_READ_WRITE_TOKEN
  ? blobStore()
  : fileStore(process.env.SIGNET_DIR || "/tmp/signet-data");

const api = createApi(store, { allowFirst: true });

export default async function handler(req, res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "no-store");
  if (typeof req.body === "string" && req.body) {
    try {
      req.body = JSON.parse(req.body);
    } catch {
      req.body = {};
    }
  }
  if (!req.body) req.body = {};
  return api.handle(req, res);
}
