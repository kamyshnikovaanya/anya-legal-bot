import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import pdf from "pdf-parse/lib/pdf-parse.js";
import * as XLSX from "xlsx";

const DATA_DIR = process.env.DATA_DIR || "/data";
mkdirSync(DATA_DIR, { recursive: true });
const db = new Database(`${DATA_DIR}/legal-bot.sqlite`);
db.exec("PRAGMA journal_mode = WAL;");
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

export function findPayment(amount: number, sinceTs: number): StmtRow | null {
  const rows = db
    .query("SELECT * FROM statement WHERE matched=0 AND amount=? AND ts>=? ORDER BY ts DESC LIMIT 1")
    .get(amount, sinceTs) as StmtRow | null;
  return rows ?? null;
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
  return Number.isFinite(v) && v > 0 ? Math.round(v) : null;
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
      const bare = line.match(/(?<!\d)(\d{1,3}(?:[\s ]\d{3}){1,3})(?!\d)/);
      if (bare && (iso || dmy)) {
        const a = parseAmount(bare[1]);
        if (a && a >= 500) {
          currentTs = ts;
          out.push({
            ts,
            amount: a,
            payer: extractPayer(line.replace(bare[0], " ")),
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
