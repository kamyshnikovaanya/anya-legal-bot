import { kvGet, kvSet, getOrder, listOrders } from "./db";

/**
 * Абонентское обслуживание: тарифы «Старт», «Бизнес», «Премиум».
 * Абонемент живёт 30 дней с даты подтверждённой оплаты, хранит остаток часов
 * и договоров, списывает время за каждое обращение и напоминает о продлении.
 */

export type SubPlan = {
  code: string;
  title: string;
  /** Лимит часов в месяц; 0 — без лимита. */
  hours: number;
  /** Лимит договоров в месяц; 0 — без лимита. */
  contracts: number;
};

export const SUB_PLANS: Record<string, SubPlan> = {
  sub_start: { code: "sub_start", title: "Старт", hours: 5, contracts: 2 },
  sub_business: { code: "sub_business", title: "Бизнес", hours: 15, contracts: 2 },
  sub_premium: { code: "sub_premium", title: "Премиум", hours: 0, contracts: 0 },
};

export const SUB_DAYS = 30;
const DAY = 86_400_000;
/** Грубая оценка списания: консультация — 15 минут, проверка договора — 30. */
export const SUB_CHARGE_CONSULT_MIN = 15;
export const SUB_CHARGE_CONTRACT_MIN = 30;

export type Sub = {
  userId: number;
  plan: string;
  title: string;
  orderId: number;
  startedAt: number;
  endsAt: number;
  /** Лимит в минутах; 0 — без лимита. */
  minutesLimit: number;
  minutesUsed: number;
  contractsLimit: number;
  contractsUsed: number;
  closed: boolean;
};

function key(userId: number): string {
  return `sub:${userId}`;
}

export function isSubPlan(code: string): boolean {
  return !!SUB_PLANS[code];
}

export function getSub(userId: number): Sub | null {
  try {
    const raw = kvGet(key(userId));
    if (!raw) return null;
    const s = JSON.parse(raw) as Sub;
    if (!s || typeof s.userId !== "number") return null;
    return s;
  } catch {
    return null;
  }
}

function saveSub(s: Sub): void {
  kvSet(key(s.userId), JSON.stringify(s));
}

export function subActive(s: Sub | null, now = Date.now()): boolean {
  return !!s && !s.closed && now < s.endsAt;
}

export function activeSub(userId: number, now = Date.now()): Sub | null {
  const s = getSub(userId);
  return subActive(s, now) ? s : null;
}

function fmtDate(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()}`;
}

function fmtLeft(min: number): string {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  if (h <= 0) return `${m} мин`;
  return m ? `${h} ч ${m} мин` : `${h} ч`;
}

/** Строка остатка для клиента: «Тариф «Старт»: осталось 3 ч 45 мин и 1 договор из 2, действует до 05.01.2027». */
export function subLine(s: Sub): string {
  const hours = s.minutesLimit > 0 ? fmtLeft(Math.max(0, s.minutesLimit - s.minutesUsed)) : "без ограничения по времени";
  const contracts =
    s.contractsLimit > 0
      ? `${Math.max(0, s.contractsLimit - s.contractsUsed)} договор(а) из ${s.contractsLimit}`
      : "договоры без ограничения";
  return `Тариф «${s.title}»: осталось ${hours} и ${contracts}, действует до ${fmtDate(s.endsAt)}.`;
}

/** Оформление абонемента по оплаченному заказу. Продление продлевает срок и обнуляет расход. */
export function startSub(orderId: number, now = Date.now()): { sub: Sub; renewed: boolean } | null {
  const order = getOrder(orderId);
  if (!order) return null;
  const plan = SUB_PLANS[order.service_code];
  if (!plan) return null;
  const prev = getSub(order.user_id);
  const renewed = subActive(prev, now);
  const base = renewed && prev ? prev.endsAt : now;
  const sub: Sub = {
    userId: order.user_id,
    plan: plan.code,
    title: plan.title,
    orderId,
    startedAt: now,
    endsAt: base + SUB_DAYS * DAY,
    minutesLimit: plan.hours * 60,
    minutesUsed: 0,
    contractsLimit: plan.contracts,
    contractsUsed: 0,
    closed: false,
  };
  saveSub(sub);
  kvSet(`subremind:${order.user_id}:${sub.endsAt}`, "");
  return { sub, renewed };
}

export type ChargeResult = { ok: boolean; sub: Sub; line: string; message?: string };

/** Списание времени (и договора) за обращение в рамках абонемента. */
export function chargeSub(userId: number, kind: "consult" | "contract", now = Date.now()): ChargeResult | null {
  const s = getSub(userId);
  if (!subActive(s, now) || !s) return null;
  const minutes = kind === "contract" ? SUB_CHARGE_CONTRACT_MIN : SUB_CHARGE_CONSULT_MIN;
  if (s.minutesLimit > 0 && s.minutesUsed + minutes > s.minutesLimit) {
    return {
      ok: false,
      sub: s,
      line: subLine(s),
      message:
        `Лимит тарифа «${s.title}» по времени выбран (${s.minutesLimit / 60} ч).\n` +
        `Абонемент действует до ${fmtDate(s.endsAt)} — можно продлить его по текущей цене или перейти на тариф выше, ` +
        `и я продолжу работу без новых ограничений.`,
    };
  }
  if (kind === "contract" && s.contractsLimit > 0 && s.contractsUsed + 1 > s.contractsLimit) {
    return {
      ok: false,
      sub: s,
      line: subLine(s),
      message:
        `Лимит договоров тарифа «${s.title}» выбран (${s.contractsLimit}).\n` +
        `Абонемент действует до ${fmtDate(s.endsAt)} — продлите его или перейдите на тариф выше.`,
    };
  }
  s.minutesUsed += minutes;
  if (kind === "contract") s.contractsUsed += 1;
  saveSub(s);
  return { ok: true, sub: s, line: subLine(s) };
}

/** Закрыть истёкшие абонементы: дальше — обычные цены. */
export function closeExpiredSubs(now = Date.now()): Sub[] {
  const closed: Sub[] = [];
  const seen = new Set<number>();
  for (const o of listOrders()) {
    if (!isSubPlan(o.service_code) || seen.has(o.user_id)) continue;
    seen.add(o.user_id);
    const s = getSub(o.user_id);
    if (s && !s.closed && now >= s.endsAt) {
      s.closed = true;
      saveSub(s);
      closed.push(s);
    }
  }
  return closed;
}

/** Абонементы, которые кончаются в ближайшие 3 дня и о которых ещё не напоминали. */
export function subsToRemind(now = Date.now()): Sub[] {
  const out: Sub[] = [];
  const seen = new Set<number>();
  for (const o of listOrders()) {
    if (!isSubPlan(o.service_code) || seen.has(o.user_id)) continue;
    seen.add(o.user_id);
    const s = getSub(o.user_id);
    if (!subActive(s, now) || !s) continue;
    if (s.endsAt - now > 3 * DAY) continue;
    const flag = `subremind:${s.userId}:${s.endsAt}`;
    if (kvGet(flag) === "1") continue;
    out.push(s);
  }
  return out;
}

export function markSubReminded(s: Sub): void {
  kvSet(`subremind:${s.userId}:${s.endsAt}`, "1");
}

export function subPrice(planCode: string): number {
  const o = listOrders().find((x) => x.service_code === planCode && x.base_price > 0);
  return o ? o.base_price : 0;
}

export { fmtDate };
