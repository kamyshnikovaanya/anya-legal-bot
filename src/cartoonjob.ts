/**
 * Фоновый рендер мультика: вызывается из бота отдельным процессом,
 * чтобы вебхук не ждал несколько минут. Ролик уходит Анне на просмотр;
 * в канал он попадает только после её подтверждения.
 *
 * Запуск: bun run src/cartoonjob.ts <category> <topic> <adminChatId>
 */
import { sendCartoonPreview } from "./cartoon";
import { pickImage } from "./promo";
import type { Category } from "./catalog";
import { readdir, rm, stat, writeFile } from "node:fs/promises";

const [cat, topic, admin] = process.argv.slice(2);
const token = process.env.BOT_TOKEN || "";

/** Убираем старые рабочие папки рендера, чтобы /data не переполнялся. */
async function cleanup() {
  const work = (process.env.DATA_DIR || "/data") + "/cartoon";
  try {
    const dirs = await readdir(work);
    const now = Date.now();
    for (const d of dirs) {
      const p = `${work}/${d}`;
      const st = await stat(p).catch(() => null);
      if (st && st.isDirectory() && now - st.mtimeMs > 20 * 60 * 1000) await rm(p, { recursive: true, force: true });
    }
  } catch {
    /* не критично */
  }
}

async function say(text: string) {
  if (!token || !admin) return;
  try {
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: Number(admin), text }),
    });
  } catch {
    /* уведомление не критично */
  }
}

/** Один рендер за раз: два параллельных рендера перегружают память. */
const LOCK = (process.env.DATA_DIR || "/data") + "/cartoon.lock";

async function acquireLock(): Promise<boolean> {
  try {
    const st = await stat(LOCK).catch(() => null);
    if (st && Date.now() - st.mtimeMs < 15 * 60 * 1000) return false;
    await writeFile(LOCK, String(Date.now()), "utf8");
    return true;
  } catch {
    return true;
  }
}
async function releaseLock() {
  try {
    await rm(LOCK, { force: true });
  } catch {
    /* не критично */
  }
}

async function main() {
  if (!cat || !topic) throw new Error("Не переданы отрасль или тема");
  await cleanup();
  if (!(await acquireLock())) {
    console.log("CARTOON_BUSY");
    await say("⏳ Сейчас уже делается другой мультик. Дождитесь его — или нажмите «Переделать» после, и я сделаю новый.");
    return;
  }
  try {
    const idea = { cat: cat as Category, topic, image: pickImage(topic, cat as Category) };
    // Две попытки: если озвучка или сборка сцены сорвалась, пробуем ещё раз сами.
    let lastErr: unknown = null;
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        const r = await sendCartoonPreview(idea, Number(admin));
        console.log("CARTOON_READY", r.msgId, r.seconds, topic);
        await say("✅ Мультик готов, посмотрите его выше. Если всё нравится — жмите «Опубликовать в канал», если нет — «Переделать».");
        return;
      } catch (e) {
        lastErr = e;
        console.log("CARTOON_RETRY", attempt, String(e).slice(0, 300));
        await new Promise((r) => setTimeout(r, 4000));
      }
    }
    throw lastErr;
  } finally {
    await releaseLock();
  }
}

main().catch(async (e) => {
  console.log("CARTOON_FAIL", String(e).slice(0, 500));
  await say(
    `⚠️ Мультик не собрался с четырёх попыток: ${String((e as Error).message || e).slice(0, 200)}.\n` +
      `Скажите «переделай мультик» — запущу заново. Обычно помогает: сбой был в озвучке или сборке кадра.`,
  );
  process.exit(1);
});
