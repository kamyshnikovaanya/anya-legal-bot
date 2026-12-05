import { attachSources, sourcesBlock, unverifiedCitations, duplicateCitations, inventedActs } from "../src/lawbase";
const ans = `Вывод: договор можно расторгнуть.

Правовое обоснование: Гражданский кодекс Российской Федерации (часть первая) от 30.11.1994 № 51-ФЗ, ст. 421, ч. 1 — свобода договора. Трудовой кодекс Российской Федерации от 30.12.2001 № 197-ФЗ, ст. 178, ч. 3 — выходное пособие.

План действий: 1) Направить письмо.`;
const a = attachSources(ans);
console.log(a);
console.log("---- unverified", unverifiedCitations(a).length, "dups", duplicateCitations(a).length, "inv", inventedActs(a));
console.log("---- sources");
console.log(sourcesBlock(a));
