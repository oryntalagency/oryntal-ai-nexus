// Downloads every video attached to a product in MongoDB.
// Videos uploaded via the admin panel are stored as public Vercel Blob URLs in
// products.video (loom.com links are skipped — they are external embeds).
//
// Usage: node scripts/download-videos.mjs [outdir]
// Reads MONGODB_URI from .env.local (same loader as the app server).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, basename } from "node:path";
import { MongoClient } from "mongodb";

const outDir = resolve(process.argv[2] ?? "downloads/videos");

function loadEnv() {
  const path = resolve(process.cwd(), ".env.local");
  if (!existsSync(path)) throw new Error(".env.local not found");
  for (const raw of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadEnv();
const uri = process.env.MONGODB_URI;
if (!uri) throw new Error("MONGODB_URI is not set in .env.local");

const client = new MongoClient(uri, { serverSelectionTimeoutMS: 15000 });
await client.connect();
const db = client.db();

const products = await db
  .collection("products")
  .find({}, { projection: { title: 1, slug: 1, video: 1, loom_url: 1 } })
  .toArray();

const entries = [];
for (const p of products) {
  for (const [field, url] of [
    ["video", p.video],
    ["loom_url", p.loom_url],
  ]) {
    if (typeof url === "string" && url.trim()) {
      entries.push({ title: p.title ?? p.slug ?? "untitled", field, url: url.trim() });
    }
  }
}

console.log(`Found ${entries.length} video reference(s) across ${products.length} products.`);

mkdirSync(outDir, { recursive: true });
const manifest = [];
let downloaded = 0;
let skipped = 0;

for (const entry of entries) {
  const isLoom = /loom\.com/.test(entry.url);
  const extMatch = entry.url.split("?")[0].match(/\.(mp4|webm|mov|m4v)(?:$|\?)/i);
  const ext = extMatch ? `.${extMatch[1].toLowerCase()}` : ".mp4";
  const safeTitle = (entry.title || "video").replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  const fileName = `${safeTitle}-${entry.field}${ext}`;
  const filePath = resolve(outDir, fileName);

  if (isLoom) {
    console.log(`SKIP (loom embed, not downloadable): ${entry.title} -> ${entry.url}`);
    manifest.push({ ...entry, file: null, status: "skipped-loom" });
    skipped++;
    continue;
  }

  try {
    const res = await fetch(entry.url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    writeFileSync(filePath, buf);
    console.log(`OK ${fileName} (${(buf.length / 1024 / 1024).toFixed(1)} MB)`);
    manifest.push({ ...entry, file: fileName, bytes: buf.length, status: "downloaded" });
    downloaded++;
  } catch (err) {
    console.log(`FAIL ${entry.title}: ${err.message} (${entry.url})`);
    manifest.push({ ...entry, file: null, status: `failed: ${err.message}` });
  }
}

writeFileSync(resolve(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
console.log(`\nDone. Downloaded ${downloaded}, skipped ${skipped}. Output: ${outDir}`);

await client.close();
