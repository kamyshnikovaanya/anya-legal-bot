/**
 * Пул 3D-кадров с Анной и подбор картинки под тему поста.
 *
 * Правила:
 * — кадр подбирается по ключевым словам темы, иначе — по отрасли;
 * — последние использованные кадры не повторяются: картинки в канале чередуются;
 * — внутри одного ролика сцены получают разные кадры.
 */

import { kvGet, kvSet } from "./db";
import { CATEGORY_TITLES, type Category } from "./catalog";

export const AREA_IMAGE_DIR = process.env.AREA_IMAGE_DIR || "/data/areas3d";

export const AREA_IMAGE: Record<Category, string> = {
  diag: AREA_IMAGE_DIR + "/diag.jpg",
  criminal: AREA_IMAGE_DIR + "/criminal.jpg",
  admin: AREA_IMAGE_DIR + "/admin.jpg",
  family: AREA_IMAGE_DIR + "/family.jpg",
  housing: AREA_IMAGE_DIR + "/housing.jpg",
  labor: AREA_IMAGE_DIR + "/labor.jpg",
  inherit: AREA_IMAGE_DIR + "/inherit.jpg",
  consumer: AREA_IMAGE_DIR + "/consumer.jpg",
  corporate: AREA_IMAGE_DIR + "/corporate.jpg",
  tax: AREA_IMAGE_DIR + "/tax.jpg",
  finance: AREA_IMAGE_DIR + "/finance.jpg",
  land: AREA_IMAGE_DIR + "/land.jpg",
  ip: AREA_IMAGE_DIR + "/ip.jpg",
  traffic: AREA_IMAGE_DIR + "/traffic.jpg",
  medical: AREA_IMAGE_DIR + "/medical.jpg",
  intl: AREA_IMAGE_DIR + "/intl.jpg",
  docs: AREA_IMAGE_DIR + "/docs.jpg",
  check: AREA_IMAGE_DIR + "/check.jpg",
  consult: AREA_IMAGE_DIR + "/consult.jpg",
};

const POOL_DIR = process.env.PROMO_POOL_DIR || "/data/pool";

const POOL2_DIR = process.env.PROMO_POOL2_DIR || "/data/pool2";
const POOL3_DIR = process.env.PROMO_POOL3_DIR || "/data/pool3";
const POOL4_DIR = process.env.PROMO_POOL4_DIR || "/data/pool4";

/** Дополнительные 3D-кадры: новые темы и ротация, чтобы посты не повторялись картинками. */
const POOL_EXTRA: { file: string; tags: string[] }[] = [
  { file: POOL2_DIR + "/airport.jpg", tags: ["международн", "иностран", "границ", "перелет", "авиа", "контрагент за рубежом", "юрисдикц"] },
  { file: POOL2_DIR + "/bank2.jpg", tags: ["банк", "кредит", "рассрочка", "займ", "счёт", "платёж", "финанс", "ипотек", "вклад"] },
  { file: POOL2_DIR + "/clinic.jpg", tags: ["медиц", "врач", "клиник", "лечен", "операц", "здоровь", "больничн"] },
  { file: POOL2_DIR + "/desk.jpg", tags: ["документ", "шаблон", "заявлен", "иск", "образец", "оформлен", "бумаг", "договор"] },
  { file: POOL2_DIR + "/folder.jpg", tags: ["договор", "контракт", "подпис", "аренда", "подряд", "купля", "условия", "документ"] },
  { file: POOL2_DIR + "/land2.jpg", tags: ["земл", "участок", "кадастр", "эколог", "природ", "дача", "лес", "вырубк"] },
  { file: POOL3_DIR + "/intl.jpg", tags: ["международн", "иностран", "границ", "юрисдикц", "экспорт", "импорт"] },
  { file: POOL3_DIR + "/finance.jpg", tags: ["банк", "кредит", "рассрочка", "займ", "счёт", "платёж", "финанс", "ипотек", "вклад", "ндс"] },
  { file: POOL3_DIR + "/lawoffice.jpg", tags: ["суд", "исковое", "заседание", "решение", "апелляц", "юрист", "адвокат", "консультац", "защит"] },
  { file: POOL3_DIR + "/court.jpg", tags: ["суд", "исковое", "заседание", "решение", "апелляц", "жалоба в суд", "приговор", "обвинени"] },
  { file: POOL3_DIR + "/education.jpg", tags: ["обуч", "образован", "учеб", "вычет", "школ", "детск", "кружок", "секци", "студент", "диплом"] },
  { file: POOL3_DIR + "/consult2.jpg", tags: ["консультац", "разбор", "вопрос", "совет", "диагностик", "бесплатн", "помощь"] },
  { file: POOL3_DIR + "/housing.jpg", tags: ["квартир", "жиль", "недвижим", "выселен", "прописк", "регистрац", "жкх", "управляющ", "собственник"] },
  { file: POOL3_DIR + "/traffic.jpg", tags: ["авто", "машин", "дтп", "гибдд", "штраф", "страхов", "осаго", "транспорт", "вожд"] },
  { file: POOL3_DIR + "/family.jpg", tags: ["семь", "развод", "алимент", "дет", "брак", "имуществ", "совместн", "усынов"] },
  { file: POOL3_DIR + "/consumer.jpg", tags: ["магазин", "покупк", "товар", "гаранти", "возврат товара", "потребител", "сервис", "продавц"] },
  { file: POOL4_DIR + "/bank3.jpg", tags: ["банк", "кредит", "рассрочка", "займ", "счёт", "платёж", "финанс", "ипотек", "карта", "списание"] },
  { file: POOL4_DIR + "/medical2.jpg", tags: ["медиц", "врач", "клиник", "лечен", "операц", "здоровь", "больничн", "пациент"] },
  { file: POOL4_DIR + "/consult3.jpg", tags: ["консультац", "разбор", "вопрос", "совет", "диагностик", "бесплатн", "помощь", "обращен"] },
  { file: POOL4_DIR + "/lawoffice2.jpg", tags: ["юрист", "адвокат", "консультац", "документ", "защит", "закон", "право"] },
  { file: POOL4_DIR + "/intl2.jpg", tags: ["международн", "иностран", "границ", "юрисдикц", "перелет", "авиа", "экспорт", "импорт"] },
  { file: POOL4_DIR + "/traffic2.jpg", tags: ["авто", "машин", "дтп", "гибдд", "штраф", "страхов", "осаго", "транспорт", "авари"] },
  { file: POOL4_DIR + "/work2.jpg", tags: ["работ", "увольнен", "зарплат", "труд", "коллектив", "ваканс", "больничн", "офис", "карьер"] },
  { file: POOL4_DIR + "/shop3.jpg", tags: ["магазин", "покупк", "товар", "гаранти", "возврат товара", "потребител", "продавц", "чек", "посылк"] },
  { file: POOL4_DIR + "/family2.jpg", tags: ["семь", "развод", "алимент", "дет", "брак", "имуществ", "совместн", "усынов", "родител"] },
  { file: POOL4_DIR + "/inherit2.jpg", tags: ["наслед", "завещан", "нотариус", "преемник", "доля", "подарок"] },
  { file: POOL4_DIR + "/office2.jpg", tags: ["договор", "контракт", "подпис", "аренда", "подряд", "купля", "условия", "бизнес", "компани"] },
  { file: POOL4_DIR + "/land2b.jpg", tags: ["земл", "участок", "кадастр", "эколог", "природ", "дача", "лес", "вырубк"] },
];


/** Готовые 3D-изображения с Анной: файл + теги, по которым подбираем кадр под тему. */
const POOL: { file: string; tags: string[] }[] = [
  { file: POOL_DIR + "/contract.jpg", tags: ["договор", "контракт", "подпис", "аренда", "подряд", "купля", "проверка договора", "условия"] },
  { file: POOL_DIR + "/claim.jpg", tags: ["претензия", "жалоба", "досудебн", "письмо", "ответ", "возврат", "отказ"] },
  { file: POOL_DIR + "/bank.jpg", tags: ["банк", "кредит", "рассрочка", "займ", "счёт", "платёж", "финанс", "ипотек"] },
  { file: POOL_DIR + "/flat.jpg", tags: ["квартир", "жиль", "недвижим", "выселен", "прописк", "регистрац", "жкх", "управляющ"] },
  { file: POOL_DIR + "/car.jpg", tags: ["авто", "машин", "дтп", "гибдд", "штраф", "страхов", "осаго", "транспорт"] },
  { file: POOL_DIR + "/work.jpg", tags: ["работ", "увольнен", "зарплат", "труд", "коллектив", "ваканс", "больничн"] },
  { file: POOL_DIR + "/family.jpg", tags: ["семь", "развод", "алимент", "дет", "брак", "имуществ", "совместн"] },
  { file: POOL_DIR + "/inherit.jpg", tags: ["наслед", "завещан", "нотариус", "преемник", "доля"] },
  { file: POOL_DIR + "/business.jpg", tags: ["бизнес", "ооо", "компани", "учредител", "устав", "партнёр", "сделк", "корпоратив"] },
  { file: POOL_DIR + "/tax.jpg", tags: ["налог", "фнс", "декларац", "вычет", "проверк", "ндс", "усн"] },
  { file: POOL_DIR + "/docs.jpg", tags: ["документ", "шаблон", "заявлен", "иск", "образец", "оформлен", "бумаг"] },
  { file: POOL_DIR + "/consult.jpg", tags: ["консультац", "разбор", "вопрос", "совет", "диагностик", "бесплатн"] },
  { file: POOL_DIR + "/court.jpg", tags: ["суд", "исковое", "заседание", "решение", "апелляц", "жалоба в суд"] },
  { file: POOL_DIR + "/shop.jpg", tags: ["магазин", "покупк", "товар", "гаранти", "возврат товара", "потребител", "сервис"] },
  { file: POOL_DIR + "/medicine.jpg", tags: ["медиц", "врач", "клиник", "лечен", "операц", "здоровь"] },
  { file: POOL_DIR + "/land.jpg", tags: ["земл", "участок", "кадастр", "эколог", "природ", "дача"] },
  { file: POOL_DIR + "/ip.jpg", tags: ["авторск", "товарный знак", "бренд", "сайт", "контент", "лицензи", "интеллектуал"] },
  { file: POOL_DIR + "/intl.jpg", tags: ["международн", "иностран", "границ", "контрагент за рубежом", "юрисдикц"] },
  { file: POOL_DIR + "/criminal.jpg", tags: ["уголовн", "преступлен", "следств", "дознани", "подозр", "обвинен"] },
  { file: POOL_DIR + "/admin.jpg", tags: ["административн", "штраф", "государственн", "ведомств", "чиновник", "миграц", "лицензи"] },
  { file: POOL_DIR + "/check.jpg", tags: ["контрагент", "проверка компании", "выписк", "егрюл", "риск", "должник"] },
];

const ALL_POOL = [...POOL, ...POOL_EXTRA];

/** Кадры, которые уже использовались в публикациях, — чтобы не повторять картинки. */
const USED_IMAGES_KEY = "promo:used_images";

function usedImages(): string[] {
  return (kvGet(USED_IMAGES_KEY) || "").split("|||").filter(Boolean);
}

/** Помечает кадр использованным, чтобы следующий пост взял другой. */
export function markImageUsed(file: string) {
  const list = usedImages().filter((f) => f !== file);
  list.push(file);
  kvSet(USED_IMAGES_KEY, list.slice(-120).join("|||"));
}

/**
 * Подбирает кадр под тему поста.
 * Приоритет: тематический кадр → кадр, который ещё ни разу не публиковался → свободный кадр пула.
 * exclude — файлы, уже занятые в этом же ролике.
 */
export function pickImage(topic: string, cat: Category, exclude: string[] = []): string {
  const low = (topic + " " + CATEGORY_TITLES[cat]).toLowerCase();
  const used = usedImages();
  const candidates = ALL_POOL.filter((p) => !exclude.includes(p.file));

  const scoreOf = (p: { file: string; tags: string[] }) => {
    let score = 0;
    for (const t of p.tags) if (low.includes(t)) score += t.length;
    // Кадр, который ещё не светился в канале, всегда лучше повторённого.
    if (used.includes(p.file)) score -= 100;
    return score;
  };

  let best = "";
  let bestScore = -Infinity;
  for (const p of candidates) {
    const s = scoreOf(p);
    if (s > bestScore) {
      bestScore = s;
      best = p.file;
    }
  }
  if (best) return best;

  // Совпадений нет — берём кадр отрасли, если он не занят, иначе любой свободный.
  const area = AREA_IMAGE[cat];
  if (area && !exclude.includes(area) && !used.includes(area)) return area;
  const fresh = candidates.filter((p) => !used.includes(p.file));
  if (fresh.length) return fresh[0].file;
  return area;
}

/**
 * Кандидаты из пула, отсортированные по убыванию релевантности теме.
 * Единый публикатор картинок перебирает их по очереди, пока не найдёт
 * кадр, не похожий на последние публикации (по dHash).
 */
export function poolCandidates(topic: string, cat: Category): string[] {
  const low = (topic + " " + CATEGORY_TITLES[cat]).toLowerCase();
  const used = usedImages();
  const scoreOf = (p: { file: string; tags: string[] }) => {
    let score = 0;
    for (const t of p.tags) if (low.includes(t)) score += t.length;
    if (used.includes(p.file)) score -= 100;
    return score;
  };
  return [...ALL_POOL]
    .map((p) => ({ file: p.file, score: scoreOf(p) }))
    .sort((a, b) => b.score - a.score)
    .map((p) => p.file);
}

/** Все кадры пула — для подбора разных кадров внутри одного ролика. */
export function poolFiles(): string[] {
  return ALL_POOL.map((p) => p.file);
}
