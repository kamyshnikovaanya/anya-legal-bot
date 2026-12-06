/**
 * Собирает архив исходников бота (tgz, base64) для публикации на assets-сайте.
 * Из архива workflow import-src разворачивает код в ветку main репозитория.
 *
 * Запуск: bun tools/build_source_bundle.ts <путь-к-json>
 */
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.env.BUNDLE_ROOT || "/workspace/legal-bot";
const OUT = process.argv[2] || "/tmp/source-bundle-new.json";

const SKIP_DIRS = new Set(["node_modules", "tmp", ".git", "assets-site"]);
const DIRS = ["src", "scripts", "test", "tools"];
const EXTRA_FILES = [
  "package.json",
  "tsconfig.json",
  "bunfig.toml",
  "bun.lock",
  "assets/lawbase.json",
  "assets/anna_selfie.jpg",
];

function walk(dir: string, acc: string[] = []): string[] {
  for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const rel = join(dir, e.name);
    if (e.isDirectory()) walk(rel, acc);
    else acc.push(rel);
  }
  return acc;
}

const files = [...DIRS.flatMap((d) => walk(d)), ...EXTRA_FILES.filter((f) => {
  try {
    statSync(join(ROOT, f));
    return true;
  } catch {
    return false;
  }
})].sort();

// Собираем tgz вручную (gzip + tar), чтобы не тянуть зависимости.
import { gunzipSync, gzipSync } from "node:zlib";

function tarHeader(name: string, size: number): Buffer {
  const h = Buffer.alloc(512);
  h.write(name.slice(0, 100), 0, "utf8");
  h.write("0000644\0", 100, "utf8");
  h.write("0000000\0", 108, "utf8");
  h.write("0000000\0", 116, "utf8");
  h.write(size.toString(8).padStart(11, "0") + "\0", 124, "utf8");
  h.write("00000000000\0", 136, "utf8");
  h.write("        ", 148, "utf8");
  h.write("0", 156, "utf8");
  h.write("ustar\0" + "00", 257, "utf8");
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "utf8");
  return h;
}

const chunks: Buffer[] = [];
for (const f of files) {
  const data = readFileSync(join(ROOT, f));
  const name = relative(ROOT, join(ROOT, f));
  chunks.push(tarHeader(name, data.length));
  chunks.push(data);
  const pad = (512 - (data.length % 512)) % 512;
  if (pad) chunks.push(Buffer.alloc(pad));
}
chunks.push(Buffer.alloc(1024));
const tar = Buffer.concat(chunks);
const tgz = gzipSync(tar, { level: 9 });
const b64 = tgz.toString("base64");
writeFileSync(OUT, JSON.stringify({ tgz_b64: b64 }));
console.log(`файлов: ${files.length}, tgz: ${tgz.length} Б, base64: ${b64.length} симв. → ${OUT}`);
