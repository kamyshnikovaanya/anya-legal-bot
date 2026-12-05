/**
 * Поиск юристов в городе клиента — бесплатно, без платных ключей.
 * Город ищем в Nominatim (OpenStreetMap), организации — в Overpass API
 * по тегам office=lawyer и shop=lawyer в радиусе 15 км от центра города.
 * Ничего не выдумываем: если данных нет — так и пишем.
 */

const NOMINATIM = "https://nominatim.openstreetmap.org/search";
// Публичный Overpass — это несколько серверов за одним адресом: при перегрузке
// один отвечает 502/429, другой в ту же секунду отдаёт данные. Поэтому чередуем адреса.
const OVERPASS_HOSTS = [
  // Проверено 05.12.2026: основной overpass-api.de отдаёт 502 «at capacity»,
  // зеркало maps.mail.ru отвечает стабильно и первым.
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  "https://overpass-api.de/api/interpreter",
  "https://z.overpass-api.de/api/interpreter",
];
const UA = "anya-legal-bot/1.0 (legal help bot; contact: @anya_legal_help)";
const RADIUS_M = 15_000;

export type LawyerOrg = {
  name: string;
  address: string;
  phone: string;
  site: string;
  distanceKm: number;
};

export type LawyerSearchResult =
  | { ok: true; city: string; place: string; orgs: LawyerOrg[]; total: number }
  | { ok: false; city: string; error: "city" | "network" };

/** Запрос с таймаутом: без него Overpass может держать соединение минутами. */
async function timedFetch(url: string, init: RequestInit, ms: number): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Повторы при сбое сети/сервера. Overpass при перегрузке отвечает 502/429 —
 * ждём и пробуем снова (пауза растёт), иначе честно говорим, что карта недоступна.
 */
async function fetchWithRetry(url: string, init: RequestInit, ms: number, attempts = 2): Promise<Response | null> {
  let wait = 2_000;
  for (let i = 0; i < attempts; i++) {
    try {
      const r = await timedFetch(url, init, ms);
      if (r.ok) return r;
      // 4xx кроме 429 повторять бессмысленно.
      if (r.status < 500 && r.status !== 429) return null;
    } catch {
      /* пробуем ещё раз */
    }
    if (i + 1 < attempts) {
      await new Promise((r) => setTimeout(r, wait));
      wait = Math.min(wait + 2_000, 6_000);
    }
  }
  return null;
}

/** Варианты названия города: клиент пишет «в Мурманске», а OSM ждёт «Мурманск». */
export function cityCandidates(raw: string): string[] {
  const base = raw.trim().replace(/[.,!?;:]+$/g, "");
  if (!base) return [];
  const out = new Set<string>([base]);
  const low = base.toLowerCase();
  const add = (s: string) => {
    if (s.length > 1) out.add(s[0].toUpperCase() + s.slice(1));
  };
  if (low.endsWith("е")) add(base.slice(0, -1));
  if (low.endsWith("и")) {
    add(base.slice(0, -1) + "ь");
    add(base.slice(0, -1) + "а");
    add(base.slice(0, -1));
  }
  if (low.endsWith("у") || low.endsWith("ю")) add(base.slice(0, -1) + "а");
  if (low.endsWith("ы")) add(base.slice(0, -1));
  if (low.endsWith("ом") || low.endsWith("ем")) add(base.slice(0, -2));
  if (low.endsWith("ой") || low.endsWith("ей")) add(base.slice(0, -2) + "а");
  if (low.endsWith("ах") || low.endsWith("ях")) add(base.slice(0, -2) + "и");
  return [...out];
}

export type GeoPoint = { lat: number; lon: number; name: string };

/** Город → координаты. Nominatim требует осмысленный User-Agent. */
export async function geocodeCity(city: string): Promise<GeoPoint | null> {
  for (const cand of cityCandidates(city)) {
    for (const feature of ["city", ""]) {
      const url =
        `${NOMINATIM}?q=${encodeURIComponent(cand)}&format=json&limit=3&accept-language=ru` +
        (feature ? `&featureType=${feature}` : "");
      const r = await fetchWithRetry(url, { headers: { "User-Agent": UA, Accept: "application/json" } }, 15_000, 1);
      if (!r) return null; // сеть недоступна — дальше перебирать бессмысленно
      let list: any[] = [];
      try {
        list = (await r.json()) as any[];
      } catch {
        list = [];
      }
      const good = list.find((p) => ["city", "town", "village", "hamlet", "administrative", "municipality"].includes(String(p?.type)));
      const pick = good || (feature ? null : list[0]);
      if (pick) {
        return {
          lat: Number(pick.lat),
          lon: Number(pick.lon),
          name: String(pick.display_name || cand).split(",").slice(0, 2).join(",").trim(),
        };
      }
    }
  }
  return null;
}

function haversineKm(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const R = 6371;
  const dLat = ((bLat - aLat) * Math.PI) / 180;
  const dLon = ((bLon - aLon) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((aLat * Math.PI) / 180) * Math.cos((bLat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

/** Overpass: организации с тегами office=lawyer и shop=lawyer в радиусе 15 км. */
export async function overpassLawyers(p: GeoPoint): Promise<any[] | null> {
  const around = `(around:${RADIUS_M},${p.lat},${p.lon})`;
  const q = `[out:json][timeout:20];
(
  node["office"="lawyer"]${around};
  way["office"="lawyer"]${around};
  node["shop"="lawyer"]${around};
  way["shop"="lawyer"]${around};
);
out center 30;`;
  const body = new URLSearchParams({ data: q }).toString();
  const init: RequestInit = {
    method: "POST",
    headers: {
      "User-Agent": UA,
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body,
  };
  // При перегрузке сервер отвечает 429/502 («все воркеры заняты»). Чередуем
  // адреса Overpass; общий срок — 35 с, иначе клиент ждёт слишком долго.
  // Не вышло — честно говорим, что карта недоступна.
  const deadline = Date.now() + 35_000;
  for (let round = 0; round < 2; round++) {
    for (const host of OVERPASS_HOSTS) {
      if (Date.now() > deadline) return null;
      const left = Math.max(5_000, Math.min(15_000, deadline - Date.now()));
      const r = await fetchWithRetry(host, init, left, 1);
      if (!r) continue;
      try {
        const j: any = await r.json();
        if (Array.isArray(j?.elements)) return j.elements;
      } catch {
        /* попробуем другой адрес */
      }
    }
    if (round < 1 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 1_500));
  }
  return null;
}

function pickTag(tags: Record<string, string>, keys: string[]): string {
  for (const k of keys) {
    const v = tags?.[k];
    if (v && String(v).trim()) return String(v).trim();
  }
  return "";
}

function formatAddress(tags: Record<string, string>): string {
  if (!tags) return "";
  const street = pickTag(tags, ["addr:street"]);
  const house = pickTag(tags, ["addr:housenumber"]);
  const city = pickTag(tags, ["addr:city", "addr:town", "addr:place"]);
  const post = pickTag(tags, ["addr:postcode"]);
  const parts: string[] = [];
  if (street) parts.push(house ? `${street}, ${house}` : street);
  else if (tags["addr:full"]) parts.push(tags["addr:full"]);
  if (city) parts.push(city);
  if (post) parts.push(post);
  return parts.join(", ");
}

function normalizePhone(raw: string): string {
  const s = raw.replace(/[^\d+]/g, "");
  return s || raw;
}

/** Организации: имя, адрес, телефон/сайт (если есть в OSM), расстояние от центра. */
export function orgsFromElements(elements: any[], p: GeoPoint): LawyerOrg[] {
  const orgs: LawyerOrg[] = [];
  const seen = new Set<string>();
  for (const el of elements) {
    const tags: Record<string, string> = el?.tags || {};
    const lat = Number(el?.lat ?? el?.center?.lat);
    const lon = Number(el?.lon ?? el?.center?.lon);
    const name = pickTag(tags, ["name:ru", "name", "official_name", "operator", "brand"]);
    const address = formatAddress(tags);
    const key = `${(name || address).toLowerCase()}|${Math.round((lat || 0) * 500)},${Math.round((lon || 0) * 500)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    orgs.push({
      name: name || "Название в OpenStreetMap не указано",
      address: address || "Адрес в OpenStreetMap не указан",
      phone: normalizePhone(pickTag(tags, ["phone", "contact:phone", "contact:mobile", "mobile"])),
      site: pickTag(tags, ["website", "contact:website", "url", "contact:facebook"]),
      distanceKm: Number.isFinite(lat) && Number.isFinite(lon) && lat && lon ? haversineKm(p.lat, p.lon, lat, lon) : NaN,
    });
  }
  // Сначала ближние; организации без координат — в конце.
  orgs.sort((a, b) => (Number.isFinite(a.distanceKm) ? a.distanceKm : 1e9) - (Number.isFinite(b.distanceKm) ? b.distanceKm : 1e9));
  return orgs;
}

export async function findLawyersInCity(city: string, pre?: GeoPoint | null): Promise<LawyerSearchResult> {
  let point = pre ?? (await geocodeCity(city));
  // «Нижний Новгород» ищем целиком, но если фраза оказалась длиннее названия
  // («Мурманск по трудовому спору») — пробуем первое слово.
  if (!point && city.trim().includes(" ")) point = await geocodeCity(city.trim().split(/\s+/)[0]);
  if (!point) return { ok: false, city, error: "city" };
  const els = await overpassLawyers(point);
  if (!els) return { ok: false, city, error: "network" };
  const all = orgsFromElements(els, point);
  // Показываем до 5: сначала те, у кого есть телефон или адрес — по ним можно позвонить.
  const withContact = all.filter((o) => o.phone || (o.address && !o.address.includes("не указан")));
  const list = (withContact.length >= 3 ? withContact : all).slice(0, 5);
  return { ok: true, city, place: point.name, orgs: list, total: all.length };
}

/**
 * Понять, что клиент просит юриста, и вытащить город из фразы.
 *
 * Важно: одного слова «юрист» мало. «Сколько стоит консультация юриста» и
 * «юрист по трудовому спору» — это вопрос о праве и о цене, а не просьба
 * подобрать специалиста в городе. Поэтому нужен глагол поиска/потребности
 * либо конструкция «юрист в <город>».
 */
export function lawyerIntent(text: string): { matched: boolean; city: string } {
  const t = text.trim();
  const low = t.toLowerCase().replace(/ё/g, "е");
  const person = /(юрист|адвокат|lawyer|attorney|solicitor|rechtsanwalt|anwalt|avocat|abogado|advokat|advocate)/.test(low);
  if (!person) return { matched: false, city: "" };
  const searchVerb = /(найд|ищ[уе]|поиск|подбер|посовет|порекоменд|search|find|suchen|finden|cherche|trouver|busca|encontr|trova)/.test(low);
  const needVerb = /(нужен|нужна|нужно|требует|need|brauche|besoin|necesito|ho bisogno)/.test(low);
  const plain = /^(?:мне\s+|пожалуйста,?\s+)?(?:юрист|юристы|адвокат|адвокаты|lawyer|lawyers|anwalt|avocat|abogado)\s+(?:в|во|in|a|à)\s+/i.test(t);
  if (!searchVerb && !needVerb && !plain) return { matched: false, city: "" };
  // Город после «в / во / около / рядом с / город». JS `\b` не работает с кириллицей —
  // поэтому границы слова задаём явными классами символов (включая латиницу с диакритикой).
  const WORD = "[A-Za-zÀ-ÖØ-öø-ÿА-Яа-яЁё]";
  const REST = "[\\wÀ-ÖØ-öø-ÿА-Яа-яЁё-]";
  const m = t.match(
    new RegExp(`(?:^|[^а-яёa-z])(?:в|во|около|рядом\\s+с|город[еа]?|city\\s+of|in)\\s+(${WORD}${REST}*(?:\\s+${WORD}${REST}*)?)`, "i"),
  );
  let city = m ? m[1].trim() : "";
  // «юрист Мурманск» без предлога: слово с заглавной буквы после «юрист».
  if (!city) {
    const m2 = t.match(new RegExp(`(?:юрист|адвокат)[а-яё]*\\s+([A-ZА-ЯЁÀ-ÖØ-Þ]${REST}+)`));
    if (m2) city = m2[1];
  }
  // «в моём городе» — это не название города: город спросим отдельно.
  city = city.replace(/^(мо[её]м|сво[её]м|нашем|вашем|этом)\s+/i, "");
  if (/^(мо[её]м|сво[её]м|городе|города|город|мне|нам|сейчас|срочно|нужен|нужна|пожалуйста)$/i.test(city)) city = "";
  if (/^город[еа]?\b/i.test(city)) city = "";
  // Второе слово часто не часть названия: «в Мурманске по трудовому спору».
  const words = city.split(/\s+/);
  if (words.length > 1) {
    const tail = words.slice(1).join(" ").toLowerCase();
    if (/^(по|за|о|об|про|для|с|со|на|и|или|чтобы|что|к|ко|от|до|мне|пожалуйста)\b/.test(tail)) city = words[0];
  }
  return { matched: true, city };
}

/** Текст ответа клиенту (русский; дальше локализуется в index.ts). */
export function lawyersReply(res: LawyerSearchResult): string {
  if (!res.ok && res.error === "city") {
    return (
      `🔎 Не нашёл город «${res.city}» на карте. Напишите название города ещё раз — например: Мурманск, Казань, Берлин.`
    );
  }
  if (!res.ok) {
    return (
      `🔎 Сейчас карта OpenStreetMap не отвечает, поэтому список юристов в городе «${res.city}» я показать не могу — ` +
      `выдумывать названия и телефоны не буду. Попробуйте, пожалуйста, через пару минут.\n\n` +
      `Пока могу подсказать бесплатный ориентир: на сайте Федеральной палаты адвокатов advokaty.rf есть поиск адвоката по региону, ` +
      `а на портале «Госуслуги» — раздел «Юридическая помощь».`
    );
  }
  if (!res.orgs.length) {
    return (
      `🔎 В городе ${res.place} в OpenStreetMap нет организаций с пометкой «юрист» в радиусе 15 км от центра. ` +
      `Я не буду придумывать контакты: посмотрите поиск адвокатов по региону на advokaty.rf или спросите в местной юридической консультации.\n\n` +
      `Цены этих юристов мне неизвестны — уточняйте по телефону.`
    );
  }
  const lines: string[] = [];
  lines.push(`🔎 Юристы в городе ${res.place} (по данным OpenStreetMap, в радиусе 15 км от центра):`);
  lines.push("");
  res.orgs.forEach((o, i) => {
    const dist = Number.isFinite(o.distanceKm) ? ` — ${o.distanceKm.toFixed(1).replace(".", ",")} км от центра` : "";
    lines.push(`${i + 1}. ${o.name}${dist}`);
    lines.push(`   Адрес: ${o.address}`);
    lines.push(`   Телефон: ${o.phone || "в OpenStreetMap не указан — уточните в справочнике или при визите"}`);
    if (o.site) lines.push(`   Сайт: ${o.site}`);
  });
  lines.push("");
  lines.push(
    `⚠️ Цены этих юристов мне неизвестны — спрашивайте по телефону до консультации. ` +
      `Отзывы и рейтинги я не показываю: их у меня нет, а придумывать не стану.`,
  );
  lines.push("");
  lines.push(
    `Данные карты OpenStreetMap могут быть неполными: если телефона нет — организация его не публиковала. ` +
      `Список адвокатов по региону есть на advokaty.rf.`,
  );
  return lines.join("\n");
}
