import pdf from "pdf-parse/lib/pdf-parse.js";
import * as XLSX from "xlsx";
// Используем ту же БД, что и заказы: иначе сверка не найдёт таблицу orders.
import { db } from "./db";

db.exec(`CREATE TABLE IF NOT EXISTS statement (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  amount INTEGER NOT NULL,
  payer TEXT NOT NULL DEFAULT '',
  raw TEXT NOT NULL DEFAULT '',
  matched INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);`);

export type StmtRow = {
  id: number;
  ts: number;
  amount: number;
  payer: string;
  raw: string;
  matched: number;
  created_at: number;
};

export function addStatement(rows: { ts: number; amount: number; payer: string; raw: string }[]): number {
  const ins = db.prepare(
    "INSERT INTO statement (ts, amount, payer, raw, matched, created_at) VALUES (?,?,?,?,0,?)"
  );
  let n = 0;
  for (const r of rows) {
    ins.run(r.ts, r.amount, r.payer, r.raw, Date.now());
    n++;
  }
  return n;
}

export function listStatement(limit = 50): StmtRow[] {
  return db.query("SELECT * FROM statement ORDER BY ts DESC LIMIT ?").all(limit) as StmtRow[];
}

/** Допуск при сопоставлении: 1 копейка (округление и разбор выписки). */
const TOL = 0.011;

/** Точное совпадение суммы с допуском в 1 копейку. */
export function findPayment(amount: number, sinceTs: number): StmtRow | null {
  const rows = db
    .query("SELECT * FROM statement WHERE matched=0 AND ts>=? ORDER BY ts DESC LIMIT 200")
    .all(sinceTs) as StmtRow[];
  const hit = rows.find((r) => Math.abs(r.amount - amount) <= TOL);
  return hit ?? null;
}

/**
 * Поиск оплаты по заказу.
 *
 * Сумма к оплате уникальна: базовая цена + рост за полные дни ожидания + копейки заказа.
 * Принимаем и сумму, названную раньше (за меньшее число дней ожидания), — у неё те же
 * копейки заказа, поэтому платёж всё равно однозначно принадлежит этому заказу.
 * Чужие суммы (другие клиенты) не подходят: у них свои копейки.
 */
export function findPaymentForOrder(
  base: number,
  total: number,
  sinceTs: number,
  step: number,
  kopecks: number = 0,
  orderId: number = 0,
): StmtRow | null {
  if (total <= 0) return null;
  const kop = Math.max(0, Math.min(99, kopecks));
  const days = step > 0 ? Math.max(0, Math.round((total - base - kop / 100) / step)) : 0;
  // Допустимые суммы: за текущий день ожидания и за все предыдущие.
  const acceptable: number[] = [];
  for (let k = days; k >= 0; k--) {
    acceptable.push(Math.round((base + k * step + kop / 100) * 100) / 100);
  }
  // Выписка без времени операции датируется полуднем: платёж, пришедший в тот же день
  // позже заказа, иначе не находился. Поэтому берём строки с начала дня заказа.
  const dayStart = new Date(sinceTs);
  dayStart.setHours(0, 0, 0, 0);
  const rows = db
    .query("SELECT * FROM statement WHERE matched=0 AND ts>=? ORDER BY ts DESC LIMIT 300")
    .all(dayStart.getTime()) as StmtRow[];
  const cents = (n: number) => Math.round(n * 100);
  // Сначала — точное совпадение до копейки: так платёж не перехватит другой заказ.
  for (const a of acceptable) {
    const c = cents(a);
    const hit = rows.find((r) => cents(r.amount) === c);
    if (hit) return hit;
  }
  // Допуск в 1 копейку (округление перевода). Платёж с отклонением в копейку
  // не подхватим, если эти копейки принадлежат другому заказу.
  for (const a of acceptable) {
    const c = cents(a);
    // Перебираем ВСЕ близкие строки, а не только первую: первая может принадлежать другому заказу.
    const cands = rows
      .filter((r) => Math.abs(cents(r.amount) - c) <= 1)
      .sort((x, y) => Math.abs(cents(x.amount) - c) - Math.abs(cents(y.amount) - c));
    for (const hit of cands) {
      if (kop === 0) return hit;
      const devKop = cents(hit.amount) - cents(base) - Math.round(days * step * 100);
      // Копейки платежа отличаются от копеек заказа: такое отклонение допускаем,
      // только если эти копейки не принадлежат другому неоплаченному заказу.
      if (devKop >= 1 && devKop <= 99) {
        const other = db
          .query(
            "SELECT id FROM orders WHERE kopecks=? AND id<>? AND paid_at IS NULL LIMIT 1",
          )
          .get(devKop, orderId) as { id: number } | null;
        if (other) continue;
      }
      return hit;
    }
  }
  return null;
}

export function markMatched(id: number): void {
  db.prepare("UPDATE statement SET matched=1 WHERE id=?").run(id);
}

const MONEY = /(\d[\d\s ]*(?:[.,]\d{1,2})?)\s*(?:₽|руб|rub|р\.?)/gi;
const DATE_DMY = /\b(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{2,4})\b/;
const DATE_ISO = /\b(\d{4})-(\d{2})-(\d{2})\b/;

function parseAmount(raw: string): number | null {
  const n = raw.replace(/[\s ]/g, "").replace(",", ".");
  const v = Number(n);
  return Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : null;
}

function norm(s: string): string {
  return s.replace(/ё/gi, "е").replace(/\s+/g, " ").trim();
}

function fmt(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Достаёт операции из текстовой выписки: дата + суммы + назначение. */

/** Убирает из строки дату и служебные слова — остаётся имя плательщика. */
function extractPayer(line: string): string {
  let t = line.replace(MONEY, " ").replace(/\d{1,2}[.\-/]\d{1,2}[.\-/]\d{2,4}/g, " ");
  t = t.replace(/\d{4}-\d{2}-\d{2}/g, " ");
  t = t.replace(/\d{1,2}:\d{2}(:\d{2})?/g, " ");
  t = t.replace(/\b(поступление|перевод|оплата|зачисление|списание|платеж|платёж|поступ|от кого|from|incoming|transfer)\b/gi, " ");
  t = norm(t).replace(/\s+/g, " ").trim();
  return t.slice(0, 160);
}

export function parseText(text: string): { ts: number; amount: number; payer: string; raw: string }[] {
  const out: { ts: number; amount: number; payer: string; raw: string }[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let currentTs = Date.now();
  for (const line of lines) {
    let ts = currentTs;
    const iso = line.match(DATE_ISO);
    const dmy = line.match(DATE_DMY);
    if (iso) {
      ts = new Date(`${iso[1]}-${iso[2]}-${iso[3]}T12:00:00`).getTime();
    } else if (dmy) {
      const year = dmy[3].length === 2 ? 2000 + Number(dmy[3]) : Number(dmy[3]);
      ts = new Date(year, Number(dmy[2]) - 1, Number(dmy[1]), 12, 0, 0).getTime();
    } else {
      const time = line.match(/(\d{1,2}):(\d{2})/);
      if (time && dmy) {
        ts = new Date(
          new Date(ts).getFullYear(),
          new Date(ts).getMonth(),
          new Date(ts).getDate(),
          Number(time[1]),
          Number(time[2])
        ).getTime();
      }
    }
    if (!Number.isFinite(ts)) continue;
    const amounts: number[] = [];
    MONEY.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = MONEY.exec(line))) {
      const a = parseAmount(m[1]);
      if (a) amounts.push(a);
    }
    if (!amounts.length) {
      // В табличных выписках (CSV/XLSX) сумма идёт без знака валюты:
      // «03.04.2026;12 345,67;ИВАНОВ ИВАН». Ищем число после даты.
      const dateStr = iso?.[0] || dmy?.[0] || "";
      const rest = dateStr ? line.replace(dateStr, " ") : line;
      if (iso || dmy) {
        const candidates: { raw: string; value: number; hasCents: boolean }[] = [];
        const re = /(?<![\d.,])(\d{1,3}(?:[  ]\d{3})*|\d+)(?:[.,](\d{1,2}))?(?!\d)/g;
        let cm: RegExpExecArray | null;
        while ((cm = re.exec(rest))) {
          const value = parseAmount(cm[1] + (cm[2] ? `,${cm[2]}` : ""));
          if (!value || value < 500) continue;
          candidates.push({ raw: cm[0], value, hasCents: !!cm[2] });
        }
        // Приоритет: сумма с копейками, затем первая подходящая.
        const pick = candidates.find((c) => c.hasCents) || candidates[0];
        if (pick) {
          currentTs = ts;
          out.push({
            ts,
            amount: pick.value,
            payer: extractPayer(line.replace(pick.raw, " ")),
            raw: line.slice(0, 300),
          });
        }
      }
      continue;
    }
    currentTs = ts;
    for (const a of amounts) {
      const payer = extractPayer(line);
      out.push({ ts, amount: a, payer, raw: line.slice(0, 300) });
    }
  }
  return out;
}

export async function parseStatementFile(
  filename: string,
  buffer: Buffer
): Promise<{ ts: number; amount: number; payer: string; raw: string }[]> {
  const name = filename.toLowerCase();
  if (name.endsWith(".pdf")) {
    const r = await pdf(buffer);
    return parseText(r.text);
  }
  if (name.endsWith(".csv") || name.endsWith(".txt")) {
    return parseText(buffer.toString("utf8"));
  }
  if (name.endsWith(".xlsx") || name.endsWith(".xls")) {
    const wb = XLSX.read(buffer, { type: "buffer" });
    const rows: string[] = [];
    for (const sheet of wb.SheetNames) {
      const data = XLSX.utils.sheet_to_csv(wb.Sheets[sheet]);
      rows.push(data);
    }
    return parseText(rows.join("\n"));
  }
  return parseText(buffer.toString("utf8"));
}

export function statementSummary(): { count: number; last?: string } {
  const c = (db.query("SELECT COUNT(*) c FROM statement").get() as { c: number }).c;
  const last = db.query("SELECT ts FROM statement ORDER BY ts DESC LIMIT 1").get() as { ts: number } | null;
  return { count: c, last: last ? fmt(last.ts) : undefined };
}
