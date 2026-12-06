/**
 * «Создание мультиков» — короткий вертикальный ролик (1080×1920) с 3D-кадрами Анны,
 * субтитрами и озвучкой. Бот сам предлагает тему, Анна подтверждает, и только потом
 * ролик рендерится и публикуется в канале.
 *
 * Факты — только из каталога: реальные услуги, цены в рублях и нормы.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, writeFile, rm, readFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { kvGet, kvSet } from "./db";
import { CATEGORY_TITLES, SERVICES, type Category } from "./catalog";
import { generate, generateFast, generateQuick } from "./llm";
import { CHANNEL_ID, BOT_USERNAME } from "./areas";
import { pickArea, rememberChannelText } from "./promo";
import { generateThemedImage } from "./visual";
import { pickImage } from "./pool";

const run = promisify(execFile);

const FFMPEG = process.env.FFMPEG_PATH || (existsSync("/data/bin/ffmpeg") ? "/data/bin/ffmpeg" : "ffmpeg");
const FONTS = [
  process.env.FONT_PATH,
  "/data/fonts/Roboto-MediumItalic.ttf",
  "/data/fonts/DejaVuSans.ttf",
  "/app/assets/Roboto-MediumItalic.ttf",
  "/app/assets/DejaVuSans.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
].filter(Boolean) as string[];
const FONT = FONTS.find((f) => existsSync(f)) || "";
const WORK = (process.env.DATA_DIR || "/data") + "/cartoon";
const FPS = 25;

const money = (n: number) => n.toLocaleString("ru-RU") + " ₽";

/* ---------- идея мультика ---------- */

const USED = "promo:used_cartoons";
const REJECTED = "promo:rejected_cartoons";

function listOf(key: string): string[] {
  return (kvGet(key) || "").split("|||").filter(Boolean);
}
function pushTo(key: string, v: string, max = 100) {
  const l = listOf(key).filter((x) => x !== v);
  l.push(v);
  kvSet(key, l.slice(-max).join("|||"));
}

export type CartoonIdea = { cat: Category; topic: string; image: string };

const IDEA_SYS = `Ты — редактор коротких вертикальных роликов юриста Анны Камышниковой.
Придумай ОДНУ новую тему ролика по заданной отрасли права: конкретную жизненную ситуацию клиента.
Верни строго одну строку: ТЕМА: короткий заголовок с эмодзи (до 70 знаков), без кавычек и markdown.
Нельзя выдумывать кейсы, отзывы, цифры клиентов и обещать результат.`;

export async function proposeCartoonIdea(): Promise<CartoonIdea> {
  const cat = pickArea();
  const title = CATEGORY_TITLES[cat].replace(" — услуги", "");
  const avoid = listOf(USED).concat(listOf(REJECTED)).slice(-15);
  let topic = "";
  try {
    const r = await generateFast(
      IDEA_SYS,
      `Отрасль: «${title}».` + (avoid.length ? `\nЭти темы уже были — не повторяй:\n${avoid.map((a) => `— ${a}`).join("\n")}` : ""),
      12000,
    );
    const raw = (r?.text || "").trim();
    if (!/Free limit reached|get unlimited replies|enter\.pollinations/i.test(raw)) {
      topic = (raw.match(/ТЕМА:\s*(.+)/i)?.[1] || "").trim().replace(/\*\*/g, "").slice(0, 80);
    }
  } catch {
    /* запасной вариант ниже */
  }
  if (!topic) {
    const pool = SERVICES.filter((s) => s.category === cat);
    const svc = pool.length ? pool[Math.floor(Math.random() * pool.length)] : undefined;
    topic = svc ? svc.title : `${title}: разбор ситуации`;
  }
  return { cat, topic, image: pickImage(topic, cat) };
}

export function rejectCartoonIdea(topic: string) {
  pushTo(REJECTED, topic);
}

/* ---------- сценарий ---------- */

export type Scene = { image: string; lines: string[] };

const SCRIPT_SYS = `Ты — сценарист короткого вертикального ролика (30–40 секунд) для юриста Анны Камышниковой.
Ролик состоит из 4 сцен. Для каждой сцены напиши 1–2 коротких предложения — это будут субтитры и озвучка.
Пиши живым разговорным русским языком, без markdown, без кавычек, без эмодзи внутри текста.
Нельзя: выдумывать кейсы, отзывы, цифры клиентов, номера дел, обещать результат или выигрыш, писать про представление в суде, называть суммы.
Нельзя упоминать канал, бота, ссылку, @username, Telegram или призыв написать — в ролике только по существу.
Формат ответа — ровно 4 строки, каждая начинается с «СЦЕНА:».`;

function wrap(text: string, max = 30): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const w of para.split(/\s+/)) {
      if ((line + " " + w).trim().length > max) {
        if (line) out.push(line);
        line = w;
      } else line = (line + " " + w).trim();
    }
    if (line) out.push(line);
  }
  return out.slice(0, 8);
}

export async function cartoonScenes(idea: CartoonIdea): Promise<Scene[]> {
  const title = CATEGORY_TITLES[idea.cat].replace(" — услуги", "");
  const svc = SERVICES.filter((s) => s.category === idea.cat)[0];
  let body: string[] = [];
  try {
    const r = await generateFast(SCRIPT_SYS, `Тема ролика: «${idea.topic}». Отрасль: «${title}».`, 20000, 1400);
    const raw = (r?.text || "").trim();
    if (!/Free limit reached|get unlimited replies|enter\.pollinations/i.test(raw)) {
      body = raw
        .split("\n")
        .map((l) => l.replace(/^СЦЕНА:\s*/i, "").replace(/\*\*/g, "").trim())
        .filter((l) => l.length > 12)
        .slice(0, 4);
    }
  } catch {
    body = [];
  }
  if (body.length < 4) {
    body = [
      `${idea.topic}`,
      `Разбираем ситуацию по нормам закона: ${svc ? svc.basis[0] : "ГК РФ"}.`,
      `Что подготовить: договоры, переписку, квитанции и ответы ведомств.`,
      svc ? `Помощь по теме — «${svc.title}», ${money(svc.price)}.` : "Разберём вашу ситуацию онлайн.",
    ];
  }
  // В конце ролика никаких ссылок на канал и бота — только содержание.
  const texts = [body[0], body[1], body[2], body[3] || `Разбираем вашу ситуацию по нормам закона.`];
  // Кадры в ролике не повторяются: первый — под тему, остальные — под текст сцены.
  const used = [idea.image];
  const scenes: Scene[] = [];
  // Фоны для всех сцен рисуются параллельно — так ролик собирается заметно быстрее.
  const tG = Date.now();
  const gens = await Promise.all(texts.map((_, i) => generateThemedImage(`${idea.topic} ${body[i] || ""}`)));
  console.log("cartoon: images", Date.now() - tG, "ms");
  for (let i = 0; i < texts.length; i++) {
    const t = texts[i];
    const topic = `${idea.topic} ${body[i] || ""}`;
    let img = i === 0 ? idea.image : pickImage(topic, idea.cat, used);
    const gen = gens[i];
    if (gen) img = gen;
    used.push(img);
    scenes.push({ image: img, lines: wrap(t) });
  }
  return scenes;
}

/* ---------- озвучка ---------- */

async function speak(text: string, out: string): Promise<boolean> {
  // Сервис озвучки иногда обрывает поток — пробуем много раз с растущей паузой.
  const deadline = Date.now() + 150000;
  for (let attempt = 1; attempt <= 10; attempt++) {
    if (await speakOnce(text, out)) return true;
    if (Date.now() > deadline) break;
    await new Promise((r) => setTimeout(r, 1200 + attempt * 800));
  }
  return false;
}

async function speakOnce(text: string, out: string): Promise<boolean> {
  try {
    const mod: any = await import("msedge-tts");
    const MsEdgeTTS = mod.MsEdgeTTS || mod.default?.MsEdgeTTS;
    const OUTPUT_FORMAT = mod.OUTPUT_FORMAT || mod.default?.OUTPUT_FORMAT;
    if (!MsEdgeTTS) throw new Error("msedge-tts: нет класса MsEdgeTTS");
    const tts = new MsEdgeTTS();
    await tts.setMetadata("ru-RU-SvetlanaNeural", OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    // Каждой сцене — своя папка: иначе параллельные озвучки пишут в один audio.mp3.
    const dir = out.replace(/\/[^/]+$/, "") + "/tts" + Math.random().toString(36).slice(2, 8);
    await mkdir(dir, { recursive: true });
    const res: any = await tts.toFile(dir, text.replace(/\n/g, " "));
    const produced = res?.audioFilePath || `${dir}/audio.mp3`;
    console.log("cartoon: tts", produced);
    if (existsSync(produced)) {
      await run("mv", [produced, out]);
      // Отбрасываем обрезанный или пустой файл: иначе сцена останется без голоса.
      let size = 0;
      try {
        size = (await stat(out)).size;
      } catch {
        size = 0;
      }
      const dur = await duration(out);
      if (size < 1500 || dur < 0.8) {
        console.log("cartoon: tts short", size, dur);
        try {
          await rm(out, { force: true });
        } catch {
          /* ignore */
        }
        return false;
      }
      console.log("cartoon: tts ok", size, dur);
      return true;
    }
  } catch (e) {
    console.log("cartoon: tts fail", String(e).slice(0, 300));
  }
  return false;
}

async function duration(file: string): Promise<number> {
  try {
    const { stdout } = await run(FFMPEG.replace(/ffmpeg$/, "ffprobe"), [
      "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file,
    ]);
    const d = parseFloat(stdout.trim());
    return Number.isFinite(d) ? d : 0;
  } catch {
    return 0;
  }
}

/* ---------- рендер ---------- */

function assFile(lines: string[]): string {
  const text = lines.join("\\N");
  return [
    "[Script Info]",
    "ScriptType: v4.00+",
    "PlayResX: 1080",
    "PlayResY: 1920",
    "WrapStyle: 2",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    "Style: Sub,Roboto,46,&H00FFFFFF,&H00FFFFFF,&H00201018,&H96000000,0,-1,0,0,100,100,1,0,1,3.2,2,2,70,70,210,1",
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    `Dialogue: 0,0:00:00.00,9:59:59.00,Sub,,0,0,0,,${text}`,
    "",
  ].join("\n");
}

function escDraw(p: string) {
  return p.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
}

/** Рендер с автоповтором всего ролика: 3 попытки, на последней — допускаем сцены без голоса. */
export async function renderCartoon(idea: CartoonIdea): Promise<{ file: string; seconds: number }> {
  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await renderOnce(idea, attempt === 3);
    } catch (e) {
      lastErr = e;
      console.log("cartoon: render attempt failed", attempt, String((e as Error)?.message || e).slice(0, 200));
      await new Promise((r) => setTimeout(r, 4000));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

async function renderOnce(idea: CartoonIdea, allowSilent: boolean): Promise<{ file: string; seconds: number }> {
  if (!FONT) throw new Error("Не найден шрифт с кириллицей (DejaVuSans.ttf)");
  const id = Date.now().toString(36);
  const dir = `${WORK}/${id}`;
  await mkdir(dir, { recursive: true });
  const scenes = await cartoonScenes(idea);
  // Свой fonts.conf: без него libass ругается «Cannot load default config file» и сцены падают.
  const fontsConf = `${dir}/fonts.conf`;
  await writeFile(
    fontsConf,
    `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>${FONT.replace(/\/[^/]+$/, "")}</dir><cachedir>${dir}/fc</cachedir></fontconfig>`,
    "utf8",
  );
  const ffmpegEnv = { ...process.env, FONTCONFIG_FILE: fontsConf, FONTCONFIG_PATH: dir };
  const parts: string[] = [];
  let total = 0;

  // Озвучка всех сцен идёт параллельно: это сетевые запросы, они не мешают друг другу.
  const tV = Date.now();
  const voiceJobs = scenes.map((sc, i) => speak(sc.lines.join(" "), `${dir}/s${i}.mp3`));
  const voicedFlags = await Promise.all(voiceJobs);
  console.log("cartoon: voice", Date.now() - tV, "ms");
  if (!allowSilent && voicedFlags.some((v) => !v)) {
    throw new Error("Не получилась озвучка сцены — попробуйте ещё раз");
  }

  // Сцены собираются по очереди: в контейнере 2 ядра, параллельный ffmpeg только тормозит.
  const buildScene = async (i: number) => {
    const sc = scenes[i];
    if (!existsSync(sc.image)) throw new Error(`Нет кадра: ${sc.image}`);
    const audio = `${dir}/s${i}.mp3`;
    const voiced = voicedFlags[i];
    if (!voiced) console.log("cartoon: scene without voice (last attempt)");
    const adur = voiced ? await duration(audio) : 0;
    const dur = voiced ? Math.max(4.5, Math.min(12, adur + 0.8)) : 6;
    const frames = Math.round(dur * FPS);
    total += dur;

    const ass = `${dir}/s${i}.ass`;
    await writeFile(ass, assFile(sc.lines), "utf8");
    // Плавный кадр без zoompan: zoompan давал дёрганье на смене кадров.
    const vf = [
      "scale=1080:1920:force_original_aspect_ratio=increase",
      "crop=1080:1920",
      "fps=25",
      "eq=saturation=1.22:brightness=0.03:contrast=1.05",
      `fade=t=in:st=0:d=0.5,fade=t=out:st=${Math.max(0, dur - 0.5).toFixed(2)}:d=0.5`,
      `subtitles=${escDraw(ass)}:fontsdir=${escDraw(FONT.replace(/\/[^/]+$/, ""))}`,
    ].join(",");

    const part = `${dir}/p${i}.mp4`;
    const args = ["-y", "-loglevel", "error", "-loop", "1", "-i", sc.image];
    if (voiced) args.push("-i", audio);
    else args.push("-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono");
    args.push(
      "-vf", vf,
      "-af", "apad,loudnorm=I=-14:TP=-1.5:LRA=11",
      "-t", String(dur),
      "-r", String(FPS),
      "-c:v", "libx264", "-preset", "ultrafast", "-threads", "2", "-crf", "30", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "96k", "-ar", "24000", "-ac", "1",
      part,
    );
    // Сцена может не собраться из-за нехватки памяти — пробуем ещё раз.
    let done = false;
    let lastErr = "";
    for (let attempt = 1; attempt <= 3 && !done; attempt++) {
      try {
        await run(FFMPEG, args, { maxBuffer: 64 * 1024 * 1024, env: ffmpegEnv as any });
        done = true;
      } catch (e) {
        lastErr = String((e as Error).message || e).slice(-400);
        console.log("cartoon: scene fail", i, attempt, lastErr);
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
    if (!done) throw new Error(`Сцена ${i + 1} не собралась: ${lastErr}`);
    return part;
  };

  const tF = Date.now();
  const built: string[] = [];
  for (let i = 0; i < scenes.length; i++) built.push(await buildScene(i));
  parts.push(...built);
  console.log("cartoon: render", Date.now() - tF, "ms");

  const list = `${dir}/list.txt`;
  await writeFile(list, parts.map((p) => `file '${p}'`).join("\n"), "utf8");
  const out = `${dir}/cartoon.mp4`;
  await run(FFMPEG, ["-y", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", "-movflags", "+faststart", out]);
  return { file: out, seconds: Math.round(total) };
}

/* ---------- публикация ---------- */

export function cartoonCaption(idea: CartoonIdea): string {
  const svc = SERVICES.filter((s) => s.category === idea.cat)[0];
  const title = CATEGORY_TITLES[idea.cat].replace(" — услуги", "");
  return (
    `🎬 ${idea.topic}\n\n` +
    `Отрасль: ${title}.\n` +
    (svc ? `Услуга по теме: «${svc.title}» — ${money(svc.price)}.\nОснование: ${svc.basis.slice(0, 2).join("; ")}.\n` : "") +
    `\nРазберём вашу ситуацию онлайн: @anyakam_legal_bot`
  );
}

async function sendVideo(chatId: string | number, file: string, caption: string, keyboard?: unknown) {
  const buf = await readFile(file);
  const fd = new FormData();
  fd.append("chat_id", String(chatId));
  fd.append("caption", caption);
  fd.append("supports_streaming", "true");
  if (keyboard) fd.append("reply_markup", JSON.stringify(keyboard));
  fd.append("video", new Blob([new Uint8Array(buf)], { type: "video/mp4" }), "cartoon.mp4");
  const res = await fetch(`https://api.telegram.org/bot${process.env.BOT_TOKEN}/sendVideo`, { method: "POST", body: fd });
  const j = (await res.json()) as any;
  if (!j.ok) throw new Error(`sendVideo: ${j.description}`);
  return j.result.message_id as number;
}

const PREVIEW_KEY = "cartoon:preview";
export type CartoonPreview = { file: string; cat: Category; topic: string; seconds: number; chatId: number; msgId: number };

export function savePreview(p: CartoonPreview) {
  kvSet(PREVIEW_KEY, JSON.stringify(p));
}
export function loadPreview(): CartoonPreview | null {
  try {
    const raw = kvGet(PREVIEW_KEY);
    return raw ? (JSON.parse(raw) as CartoonPreview) : null;
  } catch {
    return null;
  }
}
export function clearPreview() {
  kvSet(PREVIEW_KEY, "");
}

/** Готовый ролик: отправляем Анне на просмотр. В канал — только после её «Опубликовать». */
export async function sendCartoonPreview(idea: CartoonIdea, chatId: number): Promise<{ msgId: number; seconds: number }> {
  const { file, seconds } = await renderCartoon(idea);
  const keyboard = {
    inline_keyboard: [
      [{ text: "✅ Опубликовать в канал", callback_data: "cab:cartoon_pub" }],
      [{ text: "🔁 Переделать", callback_data: "cab:cartoon_redo" }],
    ],
  };
  const msgId = await sendVideo(chatId, file, `🎬 Черновик мультика\nТема: ${idea.topic}\n\nЕсли что-то не так — жмите «Переделать».`, keyboard);
  savePreview({ file, cat: idea.cat, topic: idea.topic, seconds, chatId, msgId });
  return { msgId, seconds };
}

/** Публикация уже проверенного Анной ролика в канал. */
export async function publishCartoon(idea: CartoonIdea): Promise<{ id: number; topic: string; seconds: number }> {
  const prev = loadPreview();
  let file: string;
  let seconds: number;
  if (prev && prev.topic === idea.topic && existsSync(prev.file)) {
    file = prev.file;
    seconds = prev.seconds;
  } else {
    const r = await renderCartoon(idea);
    file = r.file;
    seconds = r.seconds;
  }
  const id = await sendVideo(CHANNEL_ID, file, cartoonCaption(idea));
  pushTo(USED, idea.topic);
  rememberChannelText(cartoonCaption(idea));
  kvSet("channel:last_cartoon_day", new Date().toISOString().slice(0, 10));
  clearPreview();
  try {
    await rm(file, { force: true });
  } catch {
    /* не критично */
  }
  return { id, topic: idea.topic, seconds };
}
