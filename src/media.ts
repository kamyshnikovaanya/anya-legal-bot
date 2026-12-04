import { existsSync } from "node:fs";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import pdf from "pdf-parse/lib/pdf-parse.js";
import * as XLSX from "xlsx";

/** Путь к ffmpeg: сначала /data/bin (в контейнере приложения), потом системный. */
export function ffmpegPath(): string {
  const candidates = ["/data/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg"];
  for (const c of candidates) if (existsSync(c)) return c;
  return "ffmpeg";
}

export function ffprobePath(): string {
  const candidates = ["/data/bin/ffprobe", "/usr/local/bin/ffprobe", "/usr/bin/ffprobe"];
  for (const c of candidates) if (existsSync(c)) return c;
  return "ffprobe";
}

/** Скачивает файл Telegram по file_path. */
export async function downloadTelegramFile(token: string, filePath: string): Promise<Buffer> {
  const res = await fetch(`https://api.telegram.org/file/bot${token}/${filePath}`, {
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`telegram file download failed: ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function runFfmpeg(args: string[]): Promise<void> {
  const proc = Bun.spawn([ffmpegPath(), "-hide_banner", "-loglevel", "error", "-y", ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const code = await proc.exited;
  const err = await new Response(proc.stderr).text();
  if (code !== 0) throw new Error(`ffmpeg failed (${code}): ${err.slice(0, 400)}`);
}

/** Конвертирует любой аудиофайл (ogg/oga/mp4/webm/opus) в моно 16 кГц mp3. */
export async function toMp3(input: Buffer, name = "audio.ogg"): Promise<Buffer> {
  const dir = mkdtempSync(join(tmpdir(), "sb-"));
  try {
    const src = join(dir, name.replace(/[^\w.-]/g, "_"));
    const dst = join(dir, "out.mp3");
    writeFileSync(src, input);
    await runFfmpeg(["-i", src, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "64k", dst]);
    return readFileSync(dst);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Достаёт аудиодорожку из видео (mp3), если она есть. */
export async function extractAudio(input: Buffer, name = "video.mp4"): Promise<Buffer | null> {
  const dir = mkdtempSync(join(tmpdir(), "sb-"));
  try {
    const src = join(dir, name.replace(/[^\w.-]/g, "_"));
    const dst = join(dir, "a.mp3");
    writeFileSync(src, input);
    try {
      await runFfmpeg(["-i", src, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "64k", dst]);
    } catch {
      return null;
    }
    if (!existsSync(dst)) return null;
    return readFileSync(dst);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Достаёт до count кадров из видео как jpeg (буфер). */
export async function extractFrames(input: Buffer, count = 3, name = "video.mp4"): Promise<Buffer[]> {
  const dir = mkdtempSync(join(tmpdir(), "sb-"));
  try {
    const src = join(dir, name.replace(/[^\w.-]/g, "_"));
    writeFileSync(src, input);
    let duration = 0;
    try {
      const probe = Bun.spawn([ffprobePath(), "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", src], {
        stdout: "pipe",
        stderr: "pipe",
      });
      const out = (await new Response(probe.stdout).text()).trim();
      await probe.exited;
      duration = Number(out.split(",")[0]) || 0;
    } catch {
      duration = 0;
    }
    const stamps: number[] = [];
    if (duration > 1) {
      for (let i = 0; i < count; i++) stamps.push(Math.max(0, (duration * (i + 1)) / (count + 1)));
    } else {
      stamps.push(0);
    }
    const frames: Buffer[] = [];
    for (let i = 0; i < stamps.length; i++) {
      const dst = join(dir, `f${i}.jpg`);
      try {
        await runFfmpeg(["-ss", String(stamps[i]), "-i", src, "-frames:v", "1", "-vf", "scale=640:-1", dst]);
        if (existsSync(dst)) frames.push(readFileSync(dst));
      } catch {
        /* кадр не извлёкся — пропускаем */
      }
    }
    return frames;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Минимальный распаковщик ZIP (docx — это zip-архив с XML внутри).
 * Возвращает карту «имя файла → содержимое».
 */
export function unzipEntries(buf: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  // Конец центрального каталога (EOCD).
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 66000; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) return out;
  const count = buf.readUInt16LE(eocd + 10);
  let pos = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count && pos + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break;
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOff = buf.readUInt32LE(pos + 42);
    const name = buf.toString("utf8", pos + 46, pos + 46 + nameLen);
    pos += 46 + nameLen + extraLen + commentLen;
    if (localOff + 30 > buf.length) continue;
    if (buf.readUInt32LE(localOff) !== 0x04034b50) continue;
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const data = buf.subarray(dataStart, dataStart + compSize);
    try {
      if (method === 0) out.set(name, Buffer.from(data));
      else if (method === 8) out.set(name, inflateRawSync(data));
    } catch {
      /* повреждённая запись — пропускаем */
    }
  }
  return out;
}

/** Текст из XML docx: склеиваем <w:t> и разрывы абзацев. */
function docxText(xml: string): string {
  const withBreaks = xml.replace(/<\/w:p>/g, "\n").replace(/<w:br[^>]*\/>/g, "\n");
  const parts = withBreaks.match(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g) || [];
  const text = parts
    .map((p) => p.replace(/<[^>]+>/g, ""))
    .join("\u0001")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
  return text
    .replace(/\u0001/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length)
    .join("\n")
    .trim();
}

/** Извлекает текст из документа: pdf, docx, xlsx, txt, csv. */
export async function extractTextFromFile(filename: string, buf: Buffer): Promise<string> {
  const name = (filename || "").toLowerCase();
  if (name.endsWith(".pdf")) {
    try {
      const r = await pdf(buf);
      return String(r.text || "").trim();
    } catch {
      return "";
    }
  }
  if (name.endsWith(".xlsx") || name.endsWith(".xls")) {
    try {
      const wb = XLSX.read(buf, { type: "buffer" });
      const rows: string[] = [];
      for (const s of wb.SheetNames) rows.push(XLSX.utils.sheet_to_csv(wb.Sheets[s]));
      return rows.join("\n").trim();
    } catch {
      return "";
    }
  }
  if (name.endsWith(".docx")) {
    try {
      const zip = unzipEntries(buf);
      const doc = zip.get("word/document.xml");
      if (doc) {
        const t = docxText(doc.toString("utf8"));
        if (t) return t;
      }
      // Запасной путь: некоторые файлы приходят без сжатия или с другой структурой.
      const s = buf.toString("utf8");
      const parts = s.match(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g) || [];
      if (parts.length) return docxText(s);
    } catch {
      return "";
    }
    return "";
  }
  return buf.toString("utf8").trim();
}
