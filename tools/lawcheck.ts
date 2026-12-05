/**
 * Проверки целостности базы норм и механизмов проверки ответа.
 * Запуск: DATA_DIR=/tmp/lbdata bun tools/lawcheck.ts
 */
import { loadLawbase, inventedActs, stripInventedActs, unverifiedCitations, duplicateCitations, basisBlock } from "../src/lawbase";
import { detectLanguage } from "../src/i18n";
import { extractTextFromFile } from "../src/media";
import * as XLSX from "xlsx";
import { execSync } from "node:child_process";

const base = loadLawbase();
console.log("== База норм ==");
console.log("норм всего:", base.length);
const acts = new Set(base.map((n) => n.act));
console.log("актов:", acts.size);
console.log("норм с url:", base.filter((n) => n.url).length);
console.log("норм без url:", base.filter((n) => !n.url).length);
const dup = new Map<string, number>();
for (const n of base) {
  const k = `${n.act}|${n.article}|${n.point || ""}`;
  dup.set(k, (dup.get(k) || 0) + 1);
}
console.log("дублей в базе:", [...dup.values()].filter((v) => v > 1).length);
const codes = base.filter((n) => !n.date && !n.num);
console.log("норм без даты/номера (коды):", codes.length);
console.log("акты:", [...acts].map((a) => a.split(" от ")[0]).join(" / "));

console.log("\n== Механизмы проверки ==");
const clean =
  "Трудовой кодекс Российской Федерации от 30.12.2001 № 197-ФЗ, статья 81. Пошаговый план действий: 1. Обратитесь в суд. 2. Подайте иск.";
console.log("inventedActs(чистый текст):", inventedActs(clean).length);
const fake =
  "Обратитесь в суд. Федеральный закон от 28.07.1998 № 149-ФЗ «Об информации». Ещё строка.\nНорма про срок: Федеральный закон от 22.12.2004 № 122-ФЗ.";
console.log("inventedActs(выдумка):", inventedActs(fake));
const stripped = stripInventedActs(fake);
console.log("после stripInventedActs осталось выдумок:", inventedActs(stripped).length, "| строк:", stripped.split("\n").length);
console.log("непроверенных ссылок в чистом тексте:", unverifiedCitations(clean).length);
console.log("дублей в блоке обоснования:", duplicateCitations(clean).length);
console.log("basisBlock:", JSON.stringify(basisBlock(clean).slice(0, 80)));

console.log("\n== Определение языка ==");
const samples: [string, string][] = [
  ["de", "Ich wurde unfair gekündigt. Welche Gesetze gelten und wie gehe ich vor?"],
  ["fr", "Mon employeur refuse de me payer. Que dois-je faire ?"],
  ["be", "Мя звольнілі па неправеднасці. Як мне дзейнічаць?"],
  ["it", "Il mio datore di lavoro non mi paga. Cosa devo fare?"],
  ["pl", "Pracodawca nie wypłacił mi wynagrodzenia. Co mam zrobić?"],
  ["tr", "İşveren ücretimi ödemiyor. Ne yapmalıyım?"],
  ["ru", "Меня уволили по статье за прогул, как оспорить увольнение?"],
];
for (const [want, s] of samples) {
  const d = detectLanguage(s);
  console.log(`${want} -> ${d.lang} (уверенность ${d.confident}) ${d.lang === want ? "OK" : "ОТЛИЧАЕТСЯ"}`);
}

console.log("\n== Приём документов ==");
const wb = XLSX.utils.book_new();
const ws = XLSX.utils.aoa_to_sheet([
  ["Договор", "Сумма"],
  ["Услуги юриста", "6000"],
]);
XLSX.utils.book_append_sheet(wb, ws, "Лист1");
const xlsxBuf = Buffer.from(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
const xlsxText = await extractTextFromFile("test.xlsx", xlsxBuf);
console.log("XLSX извлечено:", JSON.stringify(xlsxText.slice(0, 80)), xlsxText.includes("6000") ? "OK" : "ОШИБКА");

const docxXml =
  '<?xml version="1.0"?><w:document xmlns:w="x"><w:body><w:p><w:r><w:t>Претензия на возврат денег за товар</w:t></w:r></w:p></w:body></w:document>';
const docxBuf = Buffer.from(docxXml, "utf8");
const docxText = await extractTextFromFile("test.docx", docxBuf);
console.log("DOCX извлечено:", JSON.stringify(docxText.slice(0, 80)), docxText.includes("Претензия") ? "OK" : "ОШИБКА");

try {
  const pdfText = await extractTextFromFile(
    "test.pdf",
    Buffer.from(
      "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length 60>>stream\nBT /F1 12 Tf 20 100 Td (Zakon RF 2300-1) Tj ET\nendstream endobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>",
      "latin1",
    ),
  );
  console.log("PDF извлечено:", JSON.stringify(pdfText.slice(0, 80)), pdfText ? "OK" : "ПУСТО (нужен валидный PDF)");
} catch (e) {
  console.log("PDF извлечено: ОШИБКА", String(e).slice(0, 120));
}
