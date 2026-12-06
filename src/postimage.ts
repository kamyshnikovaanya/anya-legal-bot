/**
 * Единый выбор картинки для всех публикаций (промо, канал, отрасли, профиль,
 * автоматические посты).
 *
 * Порядок выбора:
 * 1) свежесгенерированный тематический 3D-фон с Анной (generateThemedImage);
 * 2) кадр из пула, который НЕ похож (по dHash отпечатку картинки) на последние
 *    опубликованные;
 * 3) если пул исчерпан — новая генерация с другим seed.
 *
 * Каждая выбранная картинка запоминается: markImageUsed (имя файла) и
 * rememberImageHash (отпечаток картинки), поэтому следующая публикация
 * не повторит её — сравнение всегда по картинке, а не по имени файла.
 */

import { existsSync } from "node:fs";
import type { Category } from "./catalog";
import { generateThemedImage, rememberImageHash, tooSimilar, dhash, publishedHashes } from "./visual";
import { markImageUsed, poolCandidates } from "./pool";

/** Порог «похожести»: расстояние dHash меньше — считаем ту же картинку. */
export const SIMILARITY_MIN_DISTANCE = 8;

export type ImageSource = "generated" | "pool" | "regenerated";

export type SelectedImage = {
  /** Файл картинки, который уходит в публикацию. */
  file: string;
  /** Откуда взяли: сгенерировали, взяли из пула или перегенерировали с новым seed. */
  source: ImageSource;
  /** Отпечаток картинки (dHash). */
  hash: string;
  /** Расстояние до ближайшей ранее опубликованной картинки. */
  distance: number;
};

/** Каталог с картинками профиля — запасной источник кадров. */
const PROFILE_DIR = process.env.PROFILE_IMAGE_DIR || "/data/profile";

/** Все запасные кадры: пул + картинка отрасли + картинки профиля. */
function fallbackCandidates(topic: string, cat: Category, exclude: string[]): string[] {
  const out: string[] = [];
  for (const f of poolCandidates(topic, cat)) if (!exclude.includes(f)) out.push(f);
  const area = process.env.AREA_IMAGE_DIR || "/data/areas3d";
  const areaFile = `${area}/${cat}.jpg`;
  if (!exclude.includes(areaFile)) out.push(areaFile);
  for (const name of ["actual", "audience", "objections", "needs", "solution", "closing", "closeobjections"]) {
    const f = `${PROFILE_DIR}/${name}.jpg`;
    if (!exclude.includes(f)) out.push(f);
  }
  return out;
}

/**
 * Минимальное расстояние от картинки-кандидата до всех уже опубликованных.
 * Сравнение идёт по отпечатку картинки (dHash), а не по имени файла.
 */
export async function distanceToPublished(file: string): Promise<number> {
  const h = await dhash(file);
  if (!h) return 99;
  let best = 99;
  for (const s of publishedHashes()) {
    let d = 0;
    if (s.length !== h.length) continue;
    for (let i = 0; i < h.length; i++) if (s[i] !== h[i]) d++;
    if (d < best) best = d;
  }
  return best;
}

/**
 * Единый выбор картинки для публикации.
 * Помечает выбранный кадр использованным и запоминает его отпечаток.
 */
export async function selectPostImage(
  topic: string,
  cat: Category,
  exclude: string[] = [],
): Promise<SelectedImage | null> {
  // 1) Свежий тематический 3D-фон с Анной.
  const generated = await generateThemedImage(topic);
  if (generated) {
    const hash = await dhash(generated);
    markImageUsed(generated);
    await rememberImageHash(generated);
    return { file: generated, source: "generated", hash, distance: 99 };
  }

  // 2) Кадр из пула, не похожий на последние публикации (по картинке).
  const candidates = fallbackCandidates(topic, cat, exclude);
  for (const cand of candidates) {
    if (!existsSync(cand)) continue;
    if (await tooSimilar(cand)) continue;
    const hash = await dhash(cand);
    const distance = await distanceToPublished(cand);
    markImageUsed(cand);
    await rememberImageHash(cand);
    return { file: cand, source: "pool", hash, distance };
  }

  // 3) Пул исчерпан — новая генерация с другим seed.
  const regen = await generateThemedImage(`${topic} ${Math.random().toString(36).slice(2, 8)}`);
  if (regen) {
    const hash = await dhash(regen);
    markImageUsed(regen);
    await rememberImageHash(regen);
    return { file: regen, source: "regenerated", hash, distance: 99 };
  }

  // Совсем крайний случай: любой доступный кадр.
  const any = candidates.find((c) => existsSync(c));
  if (any) {
    const hash = await dhash(any);
    markImageUsed(any);
    await rememberImageHash(any);
    return { file: any, source: "pool", hash, distance: 0 };
  }
  return null;
}
