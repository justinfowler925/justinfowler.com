import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";

function filePath(dir, key) {
  const safe = key.split("/").filter((part) => part && part !== "." && part !== "..").join("/");
  return join(dir, safe);
}

export function fileStore(dir) {
  function readJson(key) {
    const path = filePath(dir, `${key}.json`);
    if (!existsSync(path)) return null;
    return JSON.parse(readFileSync(path, "utf8"));
  }
  function writeJson(key, value) {
    const path = filePath(dir, `${key}.json`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(value));
  }
  return {
    async list() {
      const ids = readJson("index") || [];
      const rows = [];
      for (const id of ids) {
        const row = readJson(`envelopes/${id}`);
        if (row) rows.push(row);
      }
      return rows.reverse();
    },
    async get(id) {
      return readJson(`envelopes/${id}`);
    },
    async put(envelope) {
      writeJson(`envelopes/${envelope.id}`, envelope);
      const ids = new Set(readJson("index") || []);
      ids.add(envelope.id);
      writeJson("index", [...ids]);
      for (const person of envelope.recipients) writeJson(`tokens/${person.token}`, { id: envelope.id });
    },
    async getBytes(key) {
      const path = filePath(dir, `${key}.bin`);
      if (!existsSync(path)) return null;
      const bytes = readFileSync(path);
      return bytes.length ? bytes : null;
    },
    async putBytes(key, bytes) {
      const path = filePath(dir, `${key}.bin`);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes);
    },
    async findToken(token) {
      const pointer = readJson(`tokens/${token}`);
      if (!pointer?.id) return null;
      const envelope = readJson(`envelopes/${pointer.id}`);
      if (!envelope) return null;
      const person = envelope.recipients.find((item) => item.token === token);
      if (!person) return null;
      return { envelope, person };
    },
  };
}

export function blobStore() {
  const prefix = process.env.VERCEL_ENV === "preview" ? "signet/preview/" : "signet/production/";
  let blob;
  async function api() {
    if (!blob) blob = await import("@vercel/blob");
    return blob;
  }
  async function readJson(key) {
    const { get, BlobNotFoundError } = await api();
    try {
      const result = await get(`${prefix}${key}.json`, { access: "private", useCache: false });
      if (!result) return null;
      return await new Response(result.stream).json();
    } catch (error) {
      if (error instanceof BlobNotFoundError) return null;
      throw error;
    }
  }
  async function writeJson(key, value) {
    const { put } = await api();
    await put(`${prefix}${key}.json`, JSON.stringify(value), {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: "application/json",
    });
  }
  return {
    async list() {
      const ids = (await readJson("index")) || [];
      const rows = [];
      for (const id of ids) {
        const row = await readJson(`envelopes/${id}`);
        if (row) rows.push(row);
      }
      return rows.reverse();
    },
    async get(id) {
      return readJson(`envelopes/${id}`);
    },
    async put(envelope) {
      await writeJson(`envelopes/${envelope.id}`, envelope);
      const ids = new Set((await readJson("index")) || []);
      ids.add(envelope.id);
      await writeJson("index", [...ids]);
      for (const person of envelope.recipients) await writeJson(`tokens/${person.token}`, { id: envelope.id });
    },
    async getBytes(key) {
      const { get, BlobNotFoundError } = await api();
      try {
        const result = await get(`${prefix}${key}.bin`, { access: "private", useCache: false });
        if (!result) return null;
        const bytes = Buffer.from(await new Response(result.stream).arrayBuffer());
        return bytes.length ? bytes : null;
      } catch (error) {
        if (error instanceof BlobNotFoundError) return null;
        throw error;
      }
    },
    async putBytes(key, bytes) {
      const { put } = await api();
      await put(`${prefix}${key}.bin`, bytes, {
        access: "private",
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: "application/octet-stream",
      });
    },
    async findToken(token) {
      const pointer = await readJson(`tokens/${token}`);
      if (!pointer?.id) return null;
      const envelope = await readJson(`envelopes/${pointer.id}`);
      if (!envelope) return null;
      const person = envelope.recipients.find((item) => item.token === token);
      if (!person) return null;
      return { envelope, person };
    },
  };
}
