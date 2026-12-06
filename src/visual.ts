/**
 * Генерация уникальной 3D-картинки под тему поста.
 *
 * Идея: фон рисуется по промпту темы (Pollinations, flux), поверх — вырезанная
 * 3D-Анна из anna_cut.png. Каждый пост получает свой seed, поэтому картинки
 * не повторяются. Если генерация не удалась — отдаём готовый кадр из пула.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { kvGet, kvSet } from "./db";
import { ffmpegPath } from "./media";

const GEN_DIR = process.env.GEN_IMAGE_DIR || "/data/gen";
const CUTOUT = process.env.ANNA_CUTOUT || "/data/anna_cut.png";
const USED_KEY = "promo:gen_used";

/** Тематические подсказки по ключевым словам — чтобы фон был под статью поста. */
const HINTS: { words: string[]; scene: string }[] = [
  { words: ["банк", "кредит", "карт", "вклад", "финанс", "списан", "перевод"], scene: "modern bank hall, payment terminal and documents, warm daylight" },
  { words: ["договор", "контракт", "подпис", "купл", "аренд", "подряд"], scene: "office table with two contract documents and pens, close-up" },
  { words: ["квартир", "жиль", "жил", "сосед", "выселен", "жкх", "управляющ", "шум"], scene: "bright apartment hallway with keys and a notice on the door" },
  { words: ["авто", "дтп", "машин", "гибдд", "осаго", "страхов", "дорожн"], scene: "city street after a minor collision, police car and damaged bumper" },
  { words: ["семь", "развод", "алимент", "дет", "брак", "усынов", "родител"], scene: "cozy family room with toys and warm lamp light" },
  { words: ["наслед", "завещан", "нотариус", "преемник", "подарок"], scene: "quiet study with an old will, ribbon and reading lamp" },
  { words: ["медиц", "врач", "клиник", "лечен", "больничн", "здоровь", "пациент"], scene: "bright clinic reception desk with medical chart" },
  { words: ["суд", "иск", "заседан", "решен", "жалоб", "апелляц", "обвин", "адвокат"], scene: "courtroom interior with wooden benches and scales of justice" },
  { words: ["юриспруденц", "юрист", "прав", "закон", "кодекс", "норм", "статья"], scene: "law office with a wall of legal codes, brass scales and a fountain pen on the desk" },
  { words: ["налог", "фнс", "ндс", "вычет", "учёт", "отчётност"], scene: "tax office desk with calculator, ledger and stamp" },
  { words: ["земл", "участ", "кадастр", "эколог", "лес", "вырубк", "дач", "огород", "сотк"], scene: "rural land plot with forest edge, survey markers and a wooden fence" },
  { words: ["международн", "иностран", "границ", "перелет", "юрисдикц", "авиа"], scene: "airport hall with departure board and suitcase" },
  { words: ["работ", "зарплат", "увольнен", "труд", "ваканс", "коллектив", "карьер"], scene: "modern open-plan office with desks and colleagues" },
  { words: ["магазин", "покупк", "товар", "гаранти", "возврат", "потребител", "чек", "посылк"], scene: "clothing store counter with shopping bag and receipt" },
  { words: ["документ", "заявлен", "исковое", "образец", "оформлен", "бумаг"], scene: "desk with neatly stacked official papers and an ink stamp" },
  { words: ["контрагент", "проверк", "реестр", "егрюл", "ддс", "контракт"], scene: "screen glow with business registry charts on a dark desk" },
  { words: ["интеллект", "авторск", "товарн", "патент", "фото", "лиценз"], scene: "design studio with camera, drawings and color swatches" },
  { words: ["транспорт", "перевозк", "логист", "доставк", "груз"], scene: "logistics warehouse with trucks and pallets" },
];

/** Стандартный 3D-фон, если тема не узнана. */
const DEFAULT_SCENE = "modern law office interior with desk, folders and city view through the window";

/** Побеждает тема с наибольшим числом совпавших слов — «аренда земли» важнее «договора». */
function sceneFor(topic: string): string {
  const t = (topic || "").toLowerCase();
  let best = DEFAULT_SCENE;
  let bestScore = 0;
  for (const h of HINTS) {
    const hits = h.words.filter((w) => t.includes(w));
    const score = hits.length + hits.reduce((a, w) => a + Math.min(w.length, 8) / 20, 0);
    if (score > bestScore) {
      bestScore = score;
      best = h.scene;
    }
  }
  return best;
}

/** Разные ракурсы и время суток — чтобы посты одной отрасли тоже отличались. */
const VARIANTS = [
  "wide shot, morning light",
  "close-up detail, warm evening light",
  "low angle view, overcast daylight",
  "slightly from above, golden hour",
  "side view, soft studio light",
];

function usedHashes(): string[] {
  return (kvGet(USED_KEY) || "").split("|||").filter(Boolean);
}

function markHash(h: string) {
  const list = usedHashes().filter((x) => x !== h);
  list.push(h);
  kvSet(USED_KEY, list.slice(-200).join("|||"));
}

/** Скачивает кадр с Pollinations. */
async function fetchBackground(prompt: string, seed: number): Promise<Buffer | null> {
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=1080&height=1920&model=flux&nologo=true&seed=${seed}`;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": "anya-legal-bot/1.0" }, signal: AbortSignal.timeout(90_000) });
      if (!res.ok) {
        // 402/503 — лимит (1 картинка в 45 с) или перегрузка: ждём окно и пробуем снова
        await new Promise((r) => setTimeout(r, 5000 * attempt * attempt));
        continue;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 15000) return buf;
    } catch {
      await new Promise((r) => setTimeout(r, 3000 * attempt));
    }
  }
  return null;
}

/** Накладывает вырезанную 3D-Анну на фон. */
async function compose(background: string, out: string, seed: number): Promise<boolean> {
  if (!existsSync(CUTOUT)) return false;
  try {
    const cut = await Bun.file(CUTOUT).arrayBuffer();
    await Bun.write("/tmp/anna_cut.png", new Uint8Array(cut));
    // Каждый пост — другой кадр: чередуем зеркало, размер и сторону, где стоит Анна.
    const flip = seed % 2 === 0 ? ",hflip" : "";
    const h = 780 + (seed % 5) * 45; // 780–960 px
    const left = seed % 3 === 0;
    const overlay = left ? "overlay=30:H-h-30:format=auto" : "overlay=W-w-30:H-h-30:format=auto";
    const proc = Bun.spawn(
      [
        ffmpegPath(), "-hide_banner", "-loglevel", "error", "-y",
        "-i", background,
        "-i", "/tmp/anna_cut.png",
        "-filter_complex",
        `[1:v]scale=-1:${h}${flip}[c];[0:v]crop=iw:ih-96:0:0[bg];[bg][c]${overlay},scale=1080:1920`,
        out,
      ],
      { stdout: "ignore", stderr: "ignore" },
    );
    const code = await proc.exited;
    return code === 0 && existsSync(out);
  } catch {
    return false;
  }
}

const HASH_KEY = "promo:gen_hashes";
/** Отпечатки СГЕНЕРИРОВАННЫХ файлов — отдельный ключ, сравнение по картинке, а не по имени. */
const GEN_DHASH_KEY = "promo:gen_dhashes";

/** Отпечаток картинки 8×8 — чтобы замечать визуально одинаковые кадры. */
export async function dhash(file: string): Promise<string> {
  try {
    const proc = Bun.spawn(
      [ffmpegPath(), "-hide_banner", "-loglevel", "error", "-i", file, "-vf", "scale=9:8,format=gray", "-f", "rawvideo", "-"],
      { stdout: "pipe", stderr: "ignore" },
    );
    const buf = Buffer.from(await new Response(proc.stdout).arrayBuffer());
    await proc.exited;
    if (buf.length < 72) return "";
    let bits = "";
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        bits += buf[y * 9 + x] < buf[y * 9 + x + 1] ? "1" : "0";
      }
    }
    return bits;
  } catch {
    return "";
  }
}

export function hamming(a: string, b: string): number {
  if (!a || !b || a.length !== b.length) return 99;
  let d = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++;
  return d;
}

/** Проверяет, не похожа ли картинка на одну из последних опубликованных. */
export async function tooSimilar(file: string, minDistance = 8): Promise<boolean> {
  const h = await dhash(file);
  if (!h) return false;
  const seen = (kvGet(HASH_KEY) || "").split("|||").filter(Boolean);
  const gen = (kvGet(GEN_DHASH_KEY) || "").split("|||").filter(Boolean);
  return [...seen, ...gen].some((s) => hamming(s, h) < minDistance);
}

/** Запоминает отпечаток СГЕНЕРИРОВАННОГО файла (по картинке, а не по имени). */
export async function rememberGeneratedHash(file: string): Promise<void> {
  const h = await dhash(file);
  if (!h) return;
  const gen = (kvGet(GEN_DHASH_KEY) || "").split("|||").filter(Boolean);
  if (gen.includes(h)) return;
  gen.push(h);
  kvSet(GEN_DHASH_KEY, gen.slice(-60).join("|||"));
}

/** Отпечатки уже опубликованных и сгенерированных картинок — по картинке, а не по имени. */
export function publishedHashes(): string[] {
  const seen = (kvGet(HASH_KEY) || "").split("|||").filter(Boolean);
  const gen = (kvGet(GEN_DHASH_KEY) || "").split("|||").filter(Boolean);
  return [...seen, ...gen];
}

/** Запоминает отпечаток опубликованной картинки. */
export async function rememberImageHash(file: string) {
  const h = await dhash(file);
  if (!h) return;
  const seen = (kvGet(HASH_KEY) || "").split("|||").filter(Boolean);
  seen.push(h);
  kvSet(HASH_KEY, seen.slice(-60).join("|||"));
}

/**
 * Создаёт уникальную 3D-картинку под тему. Возвращает путь к файлу или null.
 */
export async function generateThemedImage(topic: string): Promise<string | null> {
  try {
    mkdirSync(GEN_DIR, { recursive: true });
    const scene = sceneFor(topic);
    for (let attempt = 0; attempt < 2; attempt++) {
      // Ракурс и кроп не должны повторяться у соседних постов: берём счётчик,
      // а не чистую случайность — пять кадров подряд получают разные ракурсы.
      const nRaw = Number(kvGet("visual:n") || "0") + 1;
      kvSet("visual:n", String(nRaw));
      const seed = (nRaw * 7919 + attempt * 104729 + Math.floor(Math.random() * 997)) % 99991;
      const hash = createHash("sha1").update(topic + "|" + seed).digest("hex").slice(0, 12);
      const out = `${GEN_DIR}/gen_${hash}.jpg`;
      if (existsSync(out)) continue;

      const prompt = `3d cartoon style illustration, ${scene}, ${VARIANTS[seed % VARIANTS.length]}, no people, no humans, no faces, no characters, no text, cinematic soft lighting, vertical composition, high detail`;
      const bg = await fetchBackground(prompt, seed);
      if (!bg) return null;
      const bgPath = `/tmp/bg_${hash}.jpg`;
      writeFileSync(bgPath, bg);
      const ok = await compose(bgPath, out, seed);
      if (!ok) return null;
      // Кадр не должен повторять уже опубликованные — иначе берём другой.
      if (await tooSimilar(out)) continue;
      // Отпечаток generated-файла — отдельный ключ: сравнение по картинке,
      // а не по имени файла (имя уникально всегда, картинка — нет).
      await rememberGeneratedHash(out);
      markHash(hash);
      return out;
    }
    return null;
  } catch {
    return null;
  }
}
