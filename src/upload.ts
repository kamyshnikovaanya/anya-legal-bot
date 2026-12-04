/**
 * Загрузка файлов в Telegram через прямой multipart-запрос.
 * grammY-овский InputFile нельзя смешивать со сборкой приложения
 * (разные копии класса), поэтому фото уходит обычным fetch.
 */
import { readFile } from "node:fs/promises";
import { basename } from "node:path";

export async function sendPhotoFile(
  chatId: number | string,
  filePath: string,
  caption?: string,
): Promise<number> {
  const token = process.env.BOT_TOKEN!;
  const buf = await readFile(filePath);
  const fd = new FormData();
  fd.append("chat_id", String(chatId));
  if (caption) fd.append("caption", caption);
  fd.append(
    "photo",
    new Blob([new Uint8Array(buf)], { type: "image/jpeg" }),
    basename(filePath),
  );
  const res = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, {
    method: "POST",
    body: fd,
  });
  const j = (await res.json()) as any;
  if (!j.ok) throw new Error(`sendPhoto failed: ${j.description}`);
  return j.result.message_id;
}
